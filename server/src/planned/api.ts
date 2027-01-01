import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getUserBoat } from '../api/queries.ts'
import { currentUser, requireUser } from '../auth/routes.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import type { Pool } from '../db.ts'
import { FORMATS, routeFileName, routeGpx, routesGpx } from '../export/formats.ts'
import { HttpError } from '../errors.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { aheadOptions } from './ahead.ts'
import { startCourse, stopCourse } from './course.ts'
import { checkImport, ownSpeed, proposeDestinations, removeDestination, setDestination, trySetDestination, wayAhead, type DestinationProblem } from './destination.ts'
import { routeHistory } from './history.ts'
import { routeClock, type Pace } from './pace.ts'
import { clean, MAX_POINTS_PER_ROUTE, parseRoutes, type ParsedRoute } from './parse.ts'
import { correctFeature, wayChange, type WayChange } from '../seamap/corrections.ts'
import { breakwaterCounts, drawnOnTheWay, onTheWay, landLengths, tooLowCounts, WAY_OFF, type OnTheWayDto } from '../seamap/on-the-way.ts'
import type { SeamapTiles } from '../seamap/tiles.ts'
import { LONGEST_LINE_M, tooLong } from '../geo/line.ts'
import type { WaterwayRegisters } from '../registers/register.ts'
import { closedOn, type Blocker } from '../routing/route.ts'
import type { Suggester } from '../routing/suggester.ts'
import type { Depths, DepthSamples } from '../seascape/along.ts'
import { besideOf, depthsAtHighWater, drawnDepths, routeDepths, shallowParts } from '../seascape/routes.ts'
import { haversine } from '../tracks/geo.ts'
import { changeLine, deleteRoute, drawRoute, getRoute, listRoutes, previewRoutes, routeFromTrack, saveRoutes, updateRoute, type PlannedRouteDto, type RouteUpdate } from './routes.ts'
import { openingWindows } from '../registers/hours.ts'
import { sailTo, sailToPlaces } from './sail-to.ts'
import { stopDto, stopsOf } from './stops.ts'
import { currentAt, currentTimes, lockBefore, MOST_OCEAN } from './current.ts'
import { bestWindows, departures, rankDepartures, sailIndexOf } from './departures.ts'
import { AHEAD_MS, alwaysTight, highestWater, mostWaterAt, routeWater, settlesFor, waterAt, type LevelsAt, type WaterChoice } from './water.ts'
import { backInTime, secondsTo, suggestedStops } from './suggested.ts'
import { DEFAULT_PLANNING_SPEED, passage, ROUTE_ALERT, routePoints, type PassageOptions, type RouteForecast, type RouteForecasts } from './weather.ts'
import { PLANNING_SPEED } from '../boats/details.ts'

/** Largest route file: planned routes are small (Navionics: about 70 bytes a point). */
export const ROUTE_MAX_BYTES = 10 * 1024 * 1024

export interface PlannedRouteOptions {
  pool: Pool
  geocoder?: Geocoder
  /** Place names are to be looked up: kicks the worker. */
  onWorkDue: (boatId: string) => void
  /** The destination may look different: refreshes live dashboards and share pages. */
  onChanged: (boatId: string) => void
  /** The forecast along routes; without it the weather along a route is not available (503). */
  routeForecasts?: RouteForecasts
  /** Requests per minute per user for the weather along a route (default 30). */
  routeWeatherPerMinute?: number
  /** Bridges and locks along routes (0.22, `SEAMAP_ENABLED`, default on); off: routes have no `onTheWay` / `tooLow`. */
  seamap?: boolean
  /** The tiles for the check of a line being drawn; without them it is not available (503). */
  seamapTiles?: SeamapTiles
  /** Reads the depths along routes and lines being drawn (0.33, `DEPTHS_ENABLED`, default on); none: no depths. */
  depths?: Depths
  /** How high the water stands (0.36, `TIDES_ENABLED`, needs the depths); none: not known when there is enough. */
  waterLevels?: LevelsAt
  /** Suggests routes (0.33, `ROUTING_ENABLED`, default off). */
  suggester?: Suggester
  /** Official registers of bridges and locks (0.34): there before the first route is suggested. */
  registers?: WaterwayRegisters
  /** How long that check, or a suggestion, may take before it answers `pending` (default 10 s). */
  wayCheckMs?: number
}

/** How long looking up a suggestion's bridges and locks may take (ms); its tiles have mostly been read for it. */
const PASSES_MS = 5000
/** The first time a register takes some seconds; later it is there. */
const REGISTER_MS = 20_000
/** A line being drawn is checked for bridges and locks up to this length (m); once saved, any is. */
const WAY_CHECK_MAX_M = 2_000_000
const WAY_CHECKS_PER_MINUTE = 60
/** Each line is a forecast of its own. */
const LINE_FORECASTS_PER_MINUTE = 15
/** New routes to another destination per user and minute (security review X1, 2027-01-01). */
const SAIL_TO_PER_MINUTE = 15
/** The web app asks again after every new line, up to 40 times a minute; how many searches run and wait is limited by the suggester. */
const SUGGESTIONS_PER_MINUTE = 120
const WATER_PER_MINUTE = 60
/** How long the way from the boat to a new route may be looked at before it is left as it is (ms). */
const CLEAR_MS = 5000

interface Position {
  latitude: number
  longitude: number
}

/** A drawn line of `MAX_POINTS_PER_ROUTE` points as JSON. */
const LINE_BYTES = 3 * 1024 * 1024

/** A departure may lie this far back (the page was left open). */
const DEPART_PAST_MS = 3_600_000

const validateUpdate = apiSpec.compile({ $ref: '#/components/schemas/PlannedRouteUpdate' })
const validateWayCorrection = apiSpec.compile({ $ref: '#/components/schemas/WayCorrection' })
const validateDestination = apiSpec.compile({ $ref: '#/components/schemas/DestinationInput' })
const validateCourseStart = apiSpec.compile({ $ref: '#/components/schemas/CourseStart' })
const validateSailTo = apiSpec.compile({ $ref: '#/components/schemas/SailTo' })
const validateDrawn = apiSpec.compile({ $ref: '#/components/schemas/DrawnRoute' })
const validateWayCheck = apiSpec.compile({ $ref: '#/components/schemas/DrawnLine' })
const validateSuggest = apiSpec.compile({ $ref: '#/components/schemas/RouteSuggestionInput' })
const validateLine = apiSpec.compile({ $ref: '#/components/schemas/RouteLineUpdate' })
const validateFromTrack = apiSpec.compile({ $ref: '#/components/schemas/RouteFromTrack' })

function validBody<T>(validate: ReturnType<typeof apiSpec.compile>, body: unknown): T {
  if (!validate(body)) throw new HttpError(400, 'bad_request', describeErrors(validate.errors))
  return body as T
}

/** A drawn line without repeated points; 422 when none is left. */
function lineOf(coordinates: number[][]): ParsedRoute['coordinates'] {
  const line = clean(coordinates.map(([lon, lat]) => [lon, lat]))
  if (line.length < 2 || line.length > MAX_POINTS_PER_ROUTE) throw new HttpError(422, 'invalid', `coordinates: 2 to ${MAX_POINTS_PER_ROUTE} different positions`)
  if (tooLong(line)) throw new HttpError(422, 'invalid', `coordinates: at most ${LONGEST_LINE_M / 1000} km`)
  return line
}

const asDestination = (problem: DestinationProblem | null) => ({ ok: problem === null, problem })

/** Saves a file's routes and, only when asked to, makes its one route the destination (to its end). */
export async function importRoutes(
  pool: Pool,
  boatId: string,
  routes: ParsedRoute[],
  opts: { geocoder?: Geocoder | undefined; destination: boolean },
) {
  const saved = await saveRoutes(pool, boatId, routes, opts)
  if (!opts.destination) return { saved, destination: null }
  const problem = saved.length === 1 ? ((await trySetDestination(pool, boatId, saved[0]!.route.id, false)) ?? null) : 'several_routes'
  return { saved, destination: asDestination(problem) }
}

/** Planned routes and the destination (owner and crew). */
export async function plannedRoutes(app: FastifyInstance, opts: PlannedRouteOptions): Promise<void> {
  const { pool, geocoder } = opts
  const auth = { onRequest: requireUser(pool) }
  const base = '/api/v1/boats/:boatId/routes'

  const boatFor = async (req: FastifyRequest) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    return boat
  }
  const routeId = (req: FastifyRequest) => (req.params as { routeId: string }).routeId
  const unknown = () => new HttpError(404, 'not_found', 'Unknown route')

  const seamap = opts.seamap ?? true
  type Boat = Awaited<ReturnType<typeof boatFor>>
  // a route with its bridges and locks (0.22), checked against the boat's air height as it is now
  // and its rocks and depths (0.33), against its draft
  const wayOf = async (boat: Boat, id: string): Promise<OnTheWayDto> => ({
    ...(seamap ? await onTheWay(pool, id, boat.details) : WAY_OFF),
    ...(opts.depths ? { depths: await routeDepths(pool, id, boat.details.draft) } : {}),
  })
  const withWay = async (boat: Boat, route: PlannedRouteDto) => (seamap || opts.depths ? { ...route, onTheWay: await wayOf(boat, route.id) } : route)

  app.get(base, auth, async (req) => {
    const boat = await boatFor(req)
    const routes = await listRoutes(pool, boat.id)
    const ids = routes.map((r) => r.id)
    const tooLow = seamap ? await tooLowCounts(pool, ids, boat.details.airHeight) : undefined
    const land = seamap ? await landLengths(pool, ids) : undefined
    const breakwaters = seamap ? await breakwaterCounts(pool, ids) : undefined
    const shallow = opts.depths ? await shallowParts(pool, ids, boat.details.draft) : undefined
    return { routes: routes.map((r) => ({ ...r, ...(tooLow ? { tooLow: tooLow.get(r.id) ?? 0 } : {}), ...(land ? { crossesLand: land.get(r.id) ?? 0 } : {}), ...(breakwaters ? { crossesBreakwaters: breakwaters.get(r.id) ?? 0 } : {}), ...(shallow ? { tooShallow: shallow.get(r.id) ?? 0 } : {}) })) }
  })

  app.get(`${base}/:routeId`, auth, async (req) => {
    const boat = await boatFor(req)
    const route = await getRoute(pool, boat.id, routeId(req))
    if (!route) throw unknown()
    return withWay(boat, route)
  })

  app.get(`${base}/:routeId/sailings`, auth, async (req) => {
    const history = await routeHistory(pool, (await boatFor(req)).id, routeId(req))
    if (!history) throw unknown()
    return history
  })

  // all of them, for another Tellwind or a plotter (2026-12-25): the oldest first, so that an import keeps their order
  app.get(`${base}/export`, auth, async (req, reply) => {
    const routes = await listRoutes(pool, (await boatFor(req)).id, 'full')
    if (!routes.length) throw new HttpError(404, 'not_found', 'No routes to export')
    return reply
      .header('Content-Type', FORMATS.gpx.contentType)
      .header('Content-Disposition', `attachment; filename="tellwind-routes-${new Date().toISOString().slice(0, 10)}.gpx"`)
      .header('Cache-Control', 'no-store')
      .send(routesGpx(routes.reverse(), new Date()))
  })

  // the route for a plotter (2026-12-24)
  app.get(`${base}/:routeId/export`, auth, async (req, reply) => {
    const route = await getRoute(pool, (await boatFor(req)).id, routeId(req))
    if (!route) throw unknown()
    return reply
      .header('Content-Type', FORMATS.gpx.contentType)
      .header('Content-Disposition', `attachment; filename="${routeFileName(route)}"`)
      .header('Cache-Control', 'no-store')
      .send(routeGpx(route, new Date()))
  })

  // the weather along a route (0.16; owner and crew, never share pages): when the boat passes each point at a
  // departure and a speed, and the forecast for that hour there
  const weatherLimit = new RateLimiter(opts.routeWeatherPerMinute ?? 30)
  const unavailable = () => new HttpError(503, 'unavailable', 'Weather is not available', { 'Retry-After': '60' })
  /** The direction, speed (the boat's planning speed by default) and start asked for; 400 for odd ones. */
  const passageChoice = (req: FastifyRequest, boat: { planningSpeed: number | null }) => {
    const q = req.query as { reverse?: string; speed?: string; from?: string }
    const from = q.from === undefined ? 0 : Number(q.from)
    if (!(from >= 0 && from < Infinity)) throw new HttpError(400, 'bad_request', 'from: metres along the route')
    const speed = q.speed === undefined ? (boat.planningSpeed ?? DEFAULT_PLANNING_SPEED) : Number(q.speed)
    if (q.reverse !== undefined && q.reverse !== 'true' && q.reverse !== 'false') throw new HttpError(400, 'bad_request', 'reverse: true or false')
    if (!(speed >= PLANNING_SPEED.min && speed <= PLANNING_SPEED.max)) throw new HttpError(400, 'bad_request', `speed: ${PLANNING_SPEED.min} … ${PLANNING_SPEED.max} m/s`)
    return { speed, reverse: q.reverse === 'true', from }
  }
  /** The route's points and their forecast (cached an hour), counted against the user's limit; 404 / 429 / 503. */
  const routeForecast = async (req: FastifyRequest, boatId: string, id = routeId(req)) => {
    const route = await getRoute(pool, boatId, id)
    if (!route) throw unknown()
    const wait = weatherLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    if (!opts.routeForecasts) throw unavailable()
    const points = routePoints(route.geometry.coordinates, route.distance)
    let forecast
    try {
      forecast = await opts.routeForecasts.forecast(points)
    } catch (err) {
      // the client's errors never contain the URL or a key (openmeteo.ts)
      req.log.warn({ err: { message: (err as Error).message } }, 'route weather failed')
      throw unavailable()
    }
    const end = forecast.series.times.at(-1)
    if (!end) throw unavailable()
    return { points, forecast, end }
  }

  /**
   * When the boat is where, at the choice's speed: the same for the weather, the departures and the water. With the locks and
   * bridges of "On the way" once they are known; `series` null: without the current.
   */
  const clockOf = async (boat: Boat, id: string, points: ReturnType<typeof routePoints>, series: RouteForecast['series'] | null, choice: { speed: number; reverse: boolean; from: number }) => {
    const way = seamap ? await onTheWay(pool, id, boat.details) : WAY_OFF
    const windows = way.status === 'ready' ? await openingWindows(pool, id) : undefined
    const stops = stopsOf(way, points.at(-1)?.along ?? 0, { ...choice, ...(windows ? { windows } : {}) })
    return { way, stops, clock: routeClock(points, series, { ...choice, stops }) }
  }
  /** What the current, locks and bridges do to the passage's time, as `RoutePace`. */
  const paceDto = (p: Pace, depart: Date, way: OnTheWayDto, airHeight: number | null) => {
    const of = (kind: 'lock' | 'bridge') => {
      const stops = p.stops.filter((s) => s.kind === kind)
      return { count: stops.length, seconds: stops.reduce((sum, s) => sum + s.seconds, 0) }
    }
    return {
      current: Math.round(p.current),
      currentKnown: p.known,
      currentRough: p.ocean > MOST_OCEAN,
      locks: of('lock'),
      bridges: of('bridge'),
      stops: p.stops.map((s) => stopDto(s, depart.getTime(), p.at(s.along))),
      way: way.status === 'underway' ? 'pending' : way.status,
      airHeight: airHeight !== null,
    }
  }

  /** The passage and its weather as `RouteWeather`; `from`: where along the route it starts (under way). */
  const routeWeather = (points: ReturnType<typeof routePoints>, forecast: RouteForecast, end: Date, opts: PassageOptions) => {
    const p = passage(points, forecast.series, opts)
    const answer = {
      reverse: opts.reverse,
      from: opts.from ?? 0,
      depart: opts.depart.toISOString(),
      arrive: p.arrive.toISOString(),
      speed: opts.speed,
      distance: p.distance,
      forecastEnd: end.toISOString(),
      settings: ROUTE_ALERT,
      points: p.points,
      timeline: p.timeline,
      harbourTides: p.harbourTides,
      rating: p.rating,
      // the Sail index, as the best departures rank by it (owner's decisions 2026-12-19/20: say why a departure is not
      // suggested); only where the forecast rates the whole passage, as the departures suggest only those
      sailIndex: p.rating.level !== null && p.rating.coveredUntil === null ? sailIndexOf(p) : null,
      source: forecast.source,
      simulated: forecast.source === 'simulated',
    }
    return { answer, pace: p.pace }
  }

  app.get(`${base}/:routeId/weather`, auth, async (req) => {
    const boat = await boatFor(req)
    const q = req.query as { depart?: string }
    const now = Date.now()
    let depart = q.depart === undefined ? new Date(now) : new Date(q.depart)
    const { speed, reverse, from } = passageChoice(req, boat)
    if (Number.isNaN(depart.getTime()) || depart.getTime() < now - DEPART_PAST_MS) throw new HttpError(400, 'bad_request', 'depart: a time from an hour ago on')
    const { points, forecast, end } = await routeForecast(req, boat.id)
    // past the forecast: its own code with the forecast's end, so the page can say how far it reaches (0.18.1,
    // sailor review S1: it said the weather service was not answering)
    if (depart.getTime() > end.getTime()) {
      throw new HttpError(400, 'beyond_forecast', 'depart: within the forecast', {}, { forecastEnd: end.toISOString() })
    }
    // before the forecast's first hour (up to an hour back is allowed): from that hour, so the whole passage is
    // rated (0.18.1, QA review Q2, owner's decision)
    const first = forecast.series.times[0]!
    if (depart.getTime() < first.getTime()) depart = first
    const choice = { speed, reverse, from: Math.min(from, points.at(-1)?.along ?? 0) }
    const { clock, way } = await clockOf(boat, routeId(req), points, forecast.series, choice)
    const { answer, pace } = routeWeather(points, forecast, end, { depart, ...choice, clock })
    return { ...answer, pace: paceDto(pace, depart, way, boat.details.airHeight) }
  })

  // the weather on the way still ahead (0.28; owner and crew, never share pages): from the boat's last fix at its own
  // speed and with the locks and bridges ahead, as the ETA (whose speed has the present current in it, so without the forecast's); the planning speed when that is unknown or below 1 kn. The forecast is the route page's
  app.get('/api/v1/boats/:boatId/destination/weather', auth, async (req) => {
    const boat = await boatFor(req)
    const way = await wayAhead(pool, boat.id)
    if (way === 'no_destination') throw new HttpError(404, 'no_destination', 'The boat has no destination')
    if (way === 'not_underway') throw new HttpError(409, 'not_underway', 'The boat is not under way on its route')
    const { points, forecast, end } = await routeForecast(req, boat.id, way.routeId)
    return {
      ...routeWeather(points, forecast, end, aheadOptions(way, points, forecast.series.times[0]!, boat.planningSpeed)).answer,
      routeId: way.routeId,
      asOf: way.asOf.toISOString(),
      ownSpeed: way.speed !== null,
    }
  })

  // every whole hour of the forecast as a departure, and the best windows (2026-12-19, owner's decisions: Easy and
  // Light first, then the sail, daylight at the arrival, no broken sea, the fewest miles upwind or becalmed; any hour;
  // `daylight`: suggest only those arriving in daylight; `enoughWater` (0.36): only those with enough water on the way,
  // or the next best where none has: `settledFor`; `withCurrent` (0.39): only those with the current, unless that leaves none)
  app.get(`${base}/:routeId/departures`, auth, async (req) => {
    const boat = await boatFor(req)
    const { speed, reverse, from } = passageChoice(req, boat)
    const { daylight, departDaylight, enoughWater, withCurrent } = req.query as { daylight?: string; departDaylight?: string; enoughWater?: string; withCurrent?: string }
    for (const [name, v] of [['daylight', daylight], ['departDaylight', departDaylight], ['enoughWater', enoughWater], ['withCurrent', withCurrent]] as const) {
      if (v !== undefined && v !== 'true' && v !== 'false') throw new HttpError(400, 'bad_request', `${name}: true or false`)
    }
    const { points, forecast, end } = await routeForecast(req, boat.id)
    const now = Date.now()
    const { clock } = await clockOf(boat, routeId(req), points, forecast.series, { speed, reverse, from })
    const water = opts.depths && opts.waterLevels ? await waterOf(req, boat, opts.waterLevels, { speed, reverse, from, depart: null, now, clock }) : null
    const byWater = enoughWater !== 'false' && water?.status === 'ready' && !water.always && !alwaysTight(water)
    const suggest = {
      daylightOnly: daylight !== 'false',
      departDaylight: departDaylight === 'true',
      // where it is too shallow in a lake, or just enough, whenever the boat leaves the filter would leave nothing
      enoughWater: byWater,
      settledFor: byWater ? settlesFor(water) : null,
    }
    const current = currentTimes(clock, now, end.getTime())
    const list = departures(points, forecast.series, { speed, reverse, from, now, clock, ...(current ? { current: (t: number) => currentAt(current, t) } : {}), ...(water ? { water: (t: number) => waterAt(water, t), mostWater: (t: number) => (water.always ? null : mostWaterAt(water, t)) } : {}) })
    // enough water, the light and the current may never come together: then the others count, and the answer says so
    const byCurrent = withCurrent !== 'false' && list.some((d) => d.current)
    const fair = byCurrent ? bestWindows(list, undefined, { ...suggest, withCurrent: true }) : []
    const best = fair.length ? fair : bestWindows(list, undefined, suggest)
    return {
      reverse,
      speed,
      daylightOnly: suggest.daylightOnly,
      departDaylight: suggest.departDaylight,
      enoughWater: suggest.enoughWater,
      settledFor: suggest.settledFor,
      forecastEnd: end.toISOString(),
      // the filters as asked for: the windows may do without the current, the best of a day never
      departures: rankDepartures(list, { ...suggest, withCurrent: byCurrent }),
      best,
      withCurrent: fair.length > 0,
      noneWithCurrent: byCurrent && !fair.length && best.length > 0,
      source: forecast.source,
      simulated: forecast.source === 'simulated',
    }
  })

  // when to leave to have the current with the boat (0.39): over the forecast the weather holds, no further call
  app.get(`${base}/:routeId/current`, auth, async (req) => {
    const boat = await boatFor(req)
    const { speed, reverse, from } = passageChoice(req, boat)
    const { points, forecast, end } = await routeForecast(req, boat.id)
    const choice = { speed, reverse, from: Math.min(from, points.at(-1)?.along ?? 0) }
    const { clock, stops, way } = await clockOf(boat, routeId(req), points, forecast.series, choice)
    const times = currentTimes(clock, Date.now(), end.getTime())
    const lock = times && lockBefore(points, forecast.series, stops, choice)
    const iso = (ms: number) => new Date(ms).toISOString()
    const there = (depart: number) => iso(depart + clock.leave(depart).at(lock!.along) * 1000)
    return {
      reverse,
      speed,
      from: times && iso(times.from),
      longer: times?.longer ?? [],
      lock: lock && { name: way.locks.find((l) => lock.ids.includes(l.id))?.name ?? null },
      windows: (times?.windows ?? []).map((w) => ({ from: iso(w.from), to: iso(w.to), atLock: lock && { from: there(w.from), to: there(w.to) } })),
    }
  })

  /** The highest water of the coming week along a line being drawn or suggested; undefined: no gauges, the estimate counts. */
  const highestOf = (line: number[][], draft: number | null) => {
    const levels = opts.waterLevels
    return levels && draft !== null ? (samples: DepthSamples) => highestWater(samples, line, draft, levels) : undefined
  }
  const waterOf = (req: FastifyRequest, boat: { details: { draft: number | null } }, levels: LevelsAt, choice: WaterChoice) =>
    routeWater(pool, routeId(req), boat.details.draft, levels, choice, (err) => req.log.warn({ err: { message: err.message } }, 'water along a route failed'))

  // when there is enough water along a route (0.36; owner and crew, never share pages), and its marks at one departure
  const waterLimit = new RateLimiter(WATER_PER_MINUTE)
  app.get(`${base}/:routeId/water`, auth, async (req) => {
    const boat = await boatFor(req)
    const choice = passageChoice(req, boat)
    const { depart: asked } = req.query as { depart?: string }
    const now = Date.now()
    const depart = asked === undefined ? null : new Date(asked)
    if (depart && !(depart.getTime() >= now - DEPART_PAST_MS && depart.getTime() <= now + AHEAD_MS)) throw new HttpError(400, 'bad_request', 'depart: a time from an hour ago to a week ahead')
    const route = await getRoute(pool, boat.id, routeId(req))
    if (!route) throw unknown()
    const wait = waterLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    if (!opts.depths || !opts.waterLevels) throw new HttpError(503, 'unavailable', 'Depths or tides are not available', { 'Retry-After': '60' })
    // without the forecast the water is still worth knowing: at the plain speed, and the answer says so
    const points = routePoints(route.geometry.coordinates, route.distance)
    const forecast = await opts.routeForecasts?.forecast(points).catch((err: Error) => void req.log.warn({ err: { message: err.message } }, 'currents for the water along a route failed'))
    const { clock } = await clockOf(boat, route.id, points, forecast?.series ?? null, choice)
    return waterOf(req, boat, opts.waterLevels, { ...choice, depart, now, clock })
  })

  app.patch(`${base}/:routeId`, auth, async (req) => {
    const boat = await boatFor(req)
    const update = validBody<RouteUpdate>(validateUpdate, req.body)
    if (!(await updateRoute(pool, boat.id, routeId(req), update))) throw unknown()
    if (update.startPlace === null || update.endPlace === null) opts.onWorkDue(boat.id)
    opts.onChanged(boat.id)
    const route = await getRoute(pool, boat.id, routeId(req))
    if (!route) throw unknown()
    return withWay(boat, route)
  })

  // a bridge or lock renamed, removed or restored, for the whole boat (owner's decisions 2026-12-18)
  app.patch(`${base}/:routeId/way/:featureId`, auth, async (req) => {
    const boat = await boatFor(req)
    if (!seamap) throw unknown()
    const change = wayChange(validBody<WayChange>(validateWayCorrection, req.body))
    const result = await correctFeature(pool, 'route_features', boat.id, routeId(req), (req.params as { featureId: string }).featureId, change)
    if (result === 'not_found') throw new HttpError(404, 'not_found', 'Unknown bridge or lock')
    if (result === 'not_editable') throw new HttpError(422, 'invalid', 'Only bridges and locks can be changed')
    opts.onChanged(boat.id)
    return wayOf(boat, routeId(req))
  })

  app.delete(`${base}/:routeId`, auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteRoute(pool, boat.id, routeId(req)))) throw unknown()
    req.log.info({ boatId: boat.id, route: routeId(req) }, 'route deleted')
    opts.onChanged(boat.id)
    return reply.code(204).send()
  })

  app.post(`${base}/from-track`, auth, async (req, reply) => {
    const boat = await boatFor(req)
    const saved = await routeFromTrack(pool, boat.id, validBody<{ trackId: string }>(validateFromTrack, req.body).trackId)
    if (!saved) throw new HttpError(404, 'not_found', 'Unknown track')
    opts.onWorkDue(boat.id)
    return reply.code(201).send(saved)
  })

  // drawn on the map, or saved as a new route from an existing one (`copyOf`)
  app.post(`${base}/drawn`, { ...auth, bodyLimit: LINE_BYTES }, async (req, reply) => {
    const boat = await boatFor(req)
    const { coordinates, copyOf, through } = validBody<{ coordinates: number[][]; copyOf?: string; through?: number[][] }>(validateDrawn, req.body)
    const saved = await drawRoute(pool, boat.id, lineOf(coordinates), { geocoder, copyOf, through })
    if (saved.outcome === 'added') {
      req.log.info({ boatId: boat.id, route: saved.route.id }, 'route drawn')
      opts.onWorkDue(boat.id)
      opts.onChanged(boat.id) // the boat's plan waits for new routes
    }
    return reply.code(201).send(saved)
  })

  // what a line passes while it is being drawn (2026-12-24, owner's decision: a low bridge changes where one draws):
  // nothing is stored but the tiles. Stops when the browser asks no longer (the line was changed again)
  const wayLimit = new RateLimiter(WAY_CHECKS_PER_MINUTE)
  app.post(`${base}/drawn/way`, { ...auth, bodyLimit: LINE_BYTES }, async (req, reply): Promise<OnTheWayDto & { stopSeconds?: number }> => {
    const boat = await boatFor(req)
    if (!seamap && !opts.depths) throw new HttpError(404, 'not_found', 'Bridges, locks and depths are switched off')
    const line = lineOf(validBody<{ coordinates: number[][] }>(validateWayCheck, req.body).coordinates)
    const at = ([lon, lat]: number[]) => ({ lat: lat!, lon: lon! })
    const length = line.reduce((sum, p, i) => (i ? sum + haversine(at(line[i - 1]!), at(p)) : 0), 0)
    if (length > WAY_CHECK_MAX_M) throw new HttpError(422, 'too_long', `coordinates: at most ${WAY_CHECK_MAX_M / 1000} km`)
    const wait = wayLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    const notNow = () => new HttpError(503, 'unavailable', 'Bridges and locks could not be looked up', { 'Retry-After': '60' })
    if (seamap && !opts.seamapTiles) throw notNow()
    const stop = new AbortController()
    const end = () => stop.abort()
    const timer = setTimeout(end, opts.wayCheckMs ?? 10_000)
    reply.raw.once('close', end)
    try {
      // depths that cannot be had never hold up the bridges
      const failed = (err: Error) => req.log.warn({ err: { message: err.message } }, 'depths of a drawn line failed')
      const passed = seamap ? drawnOnTheWay(pool, opts.seamapTiles!, boat.id, line, boat.details, stop.signal) : Promise.resolve(WAY_OFF)
      const [way, depths] = await Promise.all([
        passed,
        opts.depths ? drawnDepths(opts.depths, line, boat.details.draft, passed, stop.signal, failed, highestOf(line, boat.details.draft)) : undefined,
      ])
      const stopSeconds = stopsOf(way, length, { reverse: false }).reduce((sum, s) => sum + s.seconds, 0)
      return { ...way, ...(way.status === 'ready' ? { stopSeconds } : {}), ...(depths ? { depths } : {}) }
    } catch (err) {
      req.log.warn({ err: { message: (err as Error).message } }, 'way check of a drawn line failed')
      throw notNow()
    } finally {
      clearTimeout(timer)
    }
  })

  // how demanding a line from the boat is, left now (2027-01-01): beside the destination's own in the comparison, so at the same speed and with the
  // locks and bridges. Nothing is stored
  const lineWeatherLimit = new RateLimiter(LINE_FORECASTS_PER_MINUTE)
  app.post(`${base}/drawn/weather`, { ...auth, bodyLimit: LINE_BYTES }, async (req) => {
    const boat = await boatFor(req)
    const line = lineOf(validBody<{ coordinates: number[][] }>(validateWayCheck, req.body).coordinates)
    const points = routePoints(line)
    const length = points.at(-1)?.along ?? 0
    if (length > WAY_CHECK_MAX_M) throw new HttpError(422, 'too_long', `coordinates: at most ${WAY_CHECK_MAX_M / 1000} km`)
    const wait = lineWeatherLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    if (!opts.routeForecasts) throw unavailable()
    // the line was just looked at, its tiles are there; not in time: without the stops
    const passed = seamap && opts.seamapTiles ? drawnOnTheWay(pool, opts.seamapTiles, boat.id, line, boat.details, AbortSignal.timeout(CLEAR_MS)).catch(() => WAY_OFF) : WAY_OFF
    const [own, way, forecast] = await Promise.all([
      ownSpeed(pool, boat.id),
      passed,
      opts.routeForecasts.forecast(points).catch((err: Error) => {
        req.log.warn({ err: { message: err.message } }, 'weather along a drawn line failed')
        throw unavailable()
      }),
    ])
    const first = forecast.series.times[0]
    if (!first) throw unavailable()
    const speed = Math.min(PLANNING_SPEED.max, own ?? boat.planningSpeed ?? DEFAULT_PLANNING_SPEED)
    const choice = { speed, reverse: false, from: 0 }
    const clock = routeClock(points, null, { ...choice, stops: stopsOf(way, length, choice) })
    const { rating } = passage(points, forecast.series, { depart: new Date(Math.max(Date.now(), first.getTime())), ...choice, clock, rateOnly: true })
    return { rating }
  })

  // a line between two places, by the depths (0.33): an offer for the editor, nothing is stored but the tiles
  const suggestLimit = new RateLimiter(SUGGESTIONS_PER_MINUTE)
  app.post(`${base}/suggest`, auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!opts.suggester) throw new HttpError(404, 'not_found', 'Suggested routes are switched off')
    const { from, to } = validBody<{ from: Position; to: Position }>(validateSuggest, req.body)
    const { draft, airHeight, beam } = boat.details
    const speed = boat.planningSpeed ?? DEFAULT_PLANNING_SPEED
    if (draft === null) throw new HttpError(422, 'no_draft', "The boat's draft is not known")
    if (from.latitude === to.latitude && from.longitude === to.longitude) throw new HttpError(422, 'invalid', 'from and to are the same place')
    const wait = suggestLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    const stop = new AbortController()
    reply.raw.once('close', () => stop.abort())
    await opts.registers?.ready([[from.longitude, from.latitude], [to.longitude, to.latitude]], REGISTER_MS)
    const found = await opts.suggester
      .ask({ from: [from.longitude, from.latitude], to: [to.longitude, to.latitude], draft, airHeight, beam, speed }, opts.wayCheckMs ?? 10_000, stop.signal)
      .catch((err: Error) => {
        req.log.warn({ err: { message: err.message } }, 'suggesting a route failed')
        return 'busy' as const
      })
    if (found === 'busy') throw new HttpError(503, 'unavailable', 'No route could be worked out now', { 'Retry-After': '30' })
    const places = (line: [number, number][]) => line.map((p) => p.map((v) => Number(v.toFixed(6))))
    if ('pending' in found) return { status: 'pending', progress: found.pending && { ...found.pending, line: found.pending.line && places(found.pending.line) }, draft, airHeight, routes: [], blockers: [], detour: null, moved: { start: 0, end: 0 } }
    /** Its bridges and locks as "On the way" counts them (with the boat's corrections), so that both say the same; the search's own when that takes too long. */
    const said = ({ kind, name, clearance, closure }: Blocker) => ({ kind, name, clearance, closure })
    const passes = async (route: (typeof found.routes)[number]) => {
      const { line, passed, samples, length } = route
      // the estimate rather than wait long for the gauges
      const riseAt = await Promise.race([highestOf(line, draft)?.(samples), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), PASSES_MS).unref())])
      const timed = (way: Parameters<typeof suggestedStops>[0]) => {
        const stops = suggestedStops(way, passed, length)
        return { seconds: Math.round(secondsTo(length, speed, stops)), closures: closedOn(route).map(said), inTime: backInTime(route, speed, stops, new Date()) }
      }
      const depths = (beside = [] as Parameters<typeof depthsAtHighWater>[3]) => depthsAtHighWater(samples, line, draft, beside, riseAt)
      if (!passed) return { passes: null, depths: depths(), ...timed(null) }
      const canals = Math.round(passed.canals)
      const own = { canals, locks: passed.locks, bridges: passed.bridges.map(({ name, verdict, clearance }) => ({ name, verdict, clearance })) }
      if (!opts.seamapTiles) return { passes: own, depths: depths(), ...timed(null) }
      const way = await drawnOnTheWay(pool, opts.seamapTiles, boat.id, line, boat.details, AbortSignal.any([stop.signal, AbortSignal.timeout(PASSES_MS)])).catch(() => null)
      if (way?.status !== 'ready') return { passes: own, depths: depths(), ...timed(null) }
      const counted = {
        canals,
        locks: way.locks.filter((l) => !l.open).map(({ name }) => ({ name })),
        bridges: airHeight === null ? [] : way.bridges.filter((b) => b.verdict !== 'fits').map(({ name, verdict, clearance }) => ({ name, verdict, clearance })),
      }
      return { passes: counted, depths: depths(besideOf(way)), ...timed(way) }
    }
    const asked = await Promise.all(found.routes.map(passes))
    const routes = found.routes.map((r, i) => {
      const { inTime, ...more } = asked[i]!
      return { inTime, route: { kind: r.kind, coordinates: places(r.line), distance: r.length, clearOfRocks: r.clearOfRocks, prohibited: r.prohibited, ...more } }
    })
    // back in service by the time the boat gets there: no reason to go round
    if (routes[1]?.route.kind === 'short' && routes[1].inTime) routes.reverse()
    return {
      // looked for through shallow water, but the lines found stay clear of it, or the tide solves it
      status: found.status === 'shallow' && asked.every((a) => !a.depths.tooShallow) ? 'ok' : found.status,
      progress: null,
      draft,
      airHeight,
      blockers: found.blockers.map(said),
      detour: found.detour && { longer: Math.round(found.detour.longer), blockers: found.detour.blockers.map(said) },
      routes: routes.map((r) => r.route),
      moved: { start: Math.round(found.moved[0]), end: Math.round(found.moved[1]) },
    }
  })

  app.put(`${base}/:routeId/line`, { ...auth, bodyLimit: LINE_BYTES }, async (req) => {
    const boat = await boatFor(req)
    const { coordinates, updatedAt, through } = validBody<{ coordinates: number[][]; updatedAt: string; through?: number[][] }>(validateLine, req.body)
    if (!(await changeLine(pool, boat.id, routeId(req), lineOf(coordinates), updatedAt, { geocoder, through }))) throw unknown()
    req.log.info({ boatId: boat.id, route: routeId(req) }, 'route line changed')
    opts.onWorkDue(boat.id)
    opts.onChanged(boat.id)
    const route = await getRoute(pool, boat.id, routeId(req))
    if (!route) throw unknown()
    return withWay(boat, route)
  })

  app.get('/api/v1/boats/:boatId/destinations', auth, async (req) => ({ destinations: await proposeDestinations(pool, (await boatFor(req)).id) }))

  app.put('/api/v1/boats/:boatId/destination', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { routeId: id, reverse } = validBody<{ routeId: string; reverse: boolean }>(validateDestination, req.body)
    await setDestination(pool, boat.id, id, reverse)
    opts.onChanged(boat.id)
    return reply.code(204).send()
  })

  // another destination under way (2027-01-01): the places the boat knows, and the speed an arrival there goes by
  app.get('/api/v1/boats/:boatId/destination/places', auth, async (req) => {
    const boat = await boatFor(req)
    const [places, own] = await Promise.all([sailToPlaces(pool, boat.id), ownSpeed(pool, boat.id)])
    return { places, speed: own ?? boat.planningSpeed ?? DEFAULT_PLANNING_SPEED, ownSpeed: own !== null }
  })

  /** Whether nothing known lies on a short line: no land, rock, lock, bridge, lane or area, and deep enough at the lowest tide. Not known counts as no. */
  const isClear = async (boat: Boat, line: number[][]): Promise<boolean> => {
    const { draft } = boat.details
    if (!seamap || !opts.seamapTiles || !opts.depths || draft === null) return false
    const signal = AbortSignal.timeout(CLEAR_MS)
    try {
      const passed = drawnOnTheWay(pool, opts.seamapTiles, boat.id, line, boat.details, signal)
      const [way, depths] = await Promise.all([passed, drawnDepths(opts.depths, line, draft, passed, signal, () => {})])
      const met = [way.bridges, way.locks, way.land, way.rocks, way.breakwaters, way.areas, way.lanes, depths.stretches]
      return way.status === 'ready' && depths.status === 'ready' && met.every((list) => !list?.length)
    } catch {
      return false
    }
  }

  const sailToLimit = new RateLimiter(SAIL_TO_PER_MINUTE)
  app.post('/api/v1/boats/:boatId/destination', { ...auth, bodyLimit: LINE_BYTES }, async (req, reply) => {
    const boat = await boatFor(req)
    const { coordinates, through, keep } = validBody<{ coordinates: number[][]; through?: number[][]; keep?: boolean }>(validateSailTo, req.body)
    const wait = sailToLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    const id = await sailTo(pool, boat.id, lineOf(coordinates), { geocoder, through, keep, isClear: (line) => isClear(boat, line) })
    req.log.info({ boatId: boat.id, route: id }, 'destination changed to a new route')
    opts.onWorkDue(boat.id)
    opts.onChanged(boat.id)
    return reply.code(201).send({ routeId: id })
  })

  app.delete('/api/v1/boats/:boatId/destination', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (await removeDestination(pool, boat.id)) opts.onChanged(boat.id)
    return reply.code(204).send()
  })

  // the course on the boat's instruments (0.26, owner and crew): carried out by the plugin, which has the last word
  app.post('/api/v1/boats/:boatId/course', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { routeId: id, reverse, replace } = validBody<{ routeId: string; reverse: boolean; replace?: boolean }>(validateCourseStart, req.body)
    await startCourse(pool, boat.id, id, reverse, replace ?? false)
    req.log.info({ boatId: boat.id, route: id }, 'course start asked for')
    opts.onChanged(boat.id)
    return reply.code(202).send()
  })

  app.delete('/api/v1/boats/:boatId/course', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await stopCourse(pool, boat.id)
    req.log.info({ boatId: boat.id }, 'course stop asked for')
    opts.onChanged(boat.id)
    return reply.code(202).send()
  })

  // files: here every request body is read as raw bytes (after the session was checked)
  await app.register(async (files) => {
    const fileAuth = { ...auth, bodyLimit: ROUTE_MAX_BYTES }
    files.removeAllContentTypeParsers()
    files.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: ROUTE_MAX_BYTES }, (_req, body, done) => done(null, body))

    const read = (req: FastifyRequest) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'bad_request', 'the file is the request body')
      return parseRoutes(req.body)
    }

    files.post(`${base}/preview`, fileAuth, async (req) => {
      const boat = await boatFor(req)
      const routes = await previewRoutes(pool, boat.id, read(req), geocoder)
      return { routes, destination: asDestination(await checkImport(pool, boat.id, routes)) }
    })

    files.post(base, fileAuth, async (req, reply) => {
      const boat = await boatFor(req)
      const { saved, destination } = await importRoutes(pool, boat.id, read(req), { geocoder, destination: (req.query as { destination?: string }).destination === 'true' })
      req.log.info({ boatId: boat.id, routes: saved.length }, 'routes imported')
      opts.onWorkDue(boat.id)
      opts.onChanged(boat.id)
      return reply.code(201).send({ routes: saved, destination })
    })
  })
}
