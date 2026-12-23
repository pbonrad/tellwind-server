import { correctFeature, wayChange, type WayChange } from '../seamap/corrections.ts'
import { trackOnTheWay } from '../seamap/on-the-way.ts'
import { Readable } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HOME_RADIUS } from '../tracks/params.ts'
import { placeAt, type Geocoder } from '../tracks/geocode.ts'
import { clearMoored, markMoored } from '../tracks/moored.ts'
import { weatherAt, withObservedTrend, type WeatherNow } from '../weather/now.ts'
import { weatherWarnings, type WarningKind } from '../weather/warnings.ts'
import { getWeatherAlert } from '../notify/weather-alerts.ts'
import { WIND_HOURS, WIND_MAX_HOURS, type WindFields } from '../weather/wind.ts'
import { RateLimiter } from '../rate-limit.ts'
import { cleanChange, mergeDetails, updateDetails } from '../boats/details.ts'
import { getPolar } from '../stats/polar.ts'
import { currentUser, requireUser, sessionStillValid } from '../auth/routes.ts'
import { createBoat, replaceKey } from '../keys.ts'
import { createPhone, listPhones, removePhone, setBoatSource, type PhoneApp } from '../phones/phones.ts'
import type { Pool } from '../db.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import { getStats } from '../stats/stats.ts'
import { HttpError } from '../errors.ts'
import { deleteTrack, mergeTracks, splitTrack, trimTrack, updateTrack, type TrackUpdate } from '../tracks/edit.ts'
import { createShare, deleteShare, listShares, listSharesWithSubjects, shareDto, updateShare } from '../shares/shares.ts'
import { setLegs, type LegInput } from '../trips/legs.ts'
import { createTrip, deleteTrip, getTrip, listTrips, updateTrip, type TripInput } from '../trips/trips.ts'
import { loadExport } from '../export/data.ts'
import { exportChunks, exportFileName, FORMATS, type Format } from '../export/formats.ts'
import type { Feed, LiveHub } from '../live/hub.ts'
import { streamFeed } from './sse.ts'
import {
  getApiKey,
  getBoat,
  getDashboard,
  getLatest,
  getUserBoat,
  listBatteries,
  listReceived,
  setEngineSetting,
  type EngineSetting,
  getTrack,
  trackNeighbours,
  getTrackRecords,
  listBoats,
  listTrackMonths,
  listTracks,
  searchTracks,
  listWeather,
  withStatus,
  type UserBoatDto,
} from './queries.ts'
import { createInvite, CrewError, deleteInvite, listCrew, listInvites, removeCrew, setCrewActive } from '../crew/crew.ts'
import { getSeries, parsePaths } from './series.ts'
import { trackWeather, type TrackTides } from '../tracks/weather.ts'

export interface ApiOptions {
  /** Background work is due for this boat (e.g. a place name to look up again): kicks the worker. */
  onWorkDue?: (boatId: string) => void
  pool: Pool
  hub: LiveHub
  /** Looks up the home harbour's name. */
  geocoder?: Geocoder
  /** Weather and forecast at the boat's position, on demand (moored and under way). */
  weatherNow?: WeatherNow
  /** Wind for the map overlay. */
  wind?: WindFields
  /** Wind field requests per minute per user. */
  windPerMinute?: number
  /** Weather at a picked point: requests a minute per user (default 30). */
  weatherAtPerMinute?: number
  /** High and low water at a track's harbours (0.20). */
  trackTides?: TrackTides
  /** Keep-alive comment interval of event streams; also how often their session is re-checked. */
  pingMs?: number
  /** What a track passed (0.23, `SEAMAP_ENABLED`, default on); off: tracks have no `onTheWay`. */
  seamap?: boolean
}

type Query = Record<string, string | undefined>

/** The owner's dashboard of a boat, as a live feed. */
export function dashboardFeed(pool: Pool, boatId: string, geocoder?: Geocoder): Feed {
  return {
    key: 'dashboard',
    load: async () => {
      const boat = await getBoat(pool, boatId)
      return boat ? ({ ...(await getDashboard(pool, boat, { geocoder })) } as Record<string, unknown>) : undefined
    },
    sections: ['status', 'latest', 'weather', 'track', 'trackWeather', 'motoring', 'mooring', 'destination', 'course'],
    initialEvent: 'dashboard',
  }
}

/** Base URL of this server as the client sees it (for share links). */
export const baseUrl = (req: FastifyRequest) => `${req.protocol}://${req.host}`

const validateTrackUpdate = apiSpec.compile({ $ref: '#/components/schemas/TrackUpdate' })
const validateWayCorrection = apiSpec.compile({ $ref: '#/components/schemas/WayCorrection' })
const validateMerge = apiSpec.compile({ $ref: '#/components/schemas/MergeRequest' })
const validateTrim = apiSpec.compile({ $ref: '#/components/schemas/TrimRequest' })
const validateSplit = apiSpec.compile({ $ref: '#/components/schemas/SplitRequest' })
const validateTripInput = apiSpec.compile({ $ref: '#/components/schemas/TripInput' })
const validateTripLegs = apiSpec.compile({ $ref: '#/components/schemas/TripLegsInput' })
const validateTripUpdate = apiSpec.compile({ $ref: '#/components/schemas/TripUpdate' })
const validateShareCreate = apiSpec.compile({ $ref: '#/components/schemas/ShareCreate' })
const validateShareUpdate = apiSpec.compile({ $ref: '#/components/schemas/ShareUpdate' })
const validateBoatInput = apiSpec.compile({ $ref: '#/components/schemas/BoatInput' })
const validateInviteCreate = apiSpec.compile({ $ref: '#/components/schemas/InviteCreate' })
const validateCrewUpdate = apiSpec.compile({ $ref: '#/components/schemas/CrewUpdate' })
const validateSource = apiSpec.compile({ $ref: '#/components/schemas/SourceInput' })
const validateEngine = apiSpec.compile({ $ref: '#/components/schemas/EngineSetting' })
const validatePhone = apiSpec.compile({ $ref: '#/components/schemas/PhoneInput' })
const validateHome = apiSpec.compile({ $ref: '#/components/schemas/HomeInput' })

/** Users own one boat for now (several may follow); crew on other boats doesn't count. */
export const MAX_BOATS_PER_USER = 1

function boatName(body: unknown): string {
  const name = validBody<{ name: string }>(validateBoatInput, body).name.trim()
  if (!name) throw new HttpError(400, 'bad_request', 'name must not be empty')
  return name
}

function validBody<T>(validate: ReturnType<typeof apiSpec.compile>, body: unknown): T {
  if (!validate(body)) throw new HttpError(400, 'bad_request', describeErrors(validate.errors))
  return body as T
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function parseRange(q: Query): { from: Date; to: Date } {
  const parse = (name: 'from' | 'to') => {
    const v = q[name]
    if (!v || !ISO.test(v) || Number.isNaN(Date.parse(v))) {
      throw new HttpError(400, 'bad_request', `${name}: ISO 8601 date-time required`)
    }
    return new Date(v)
  }
  const from = parse('from')
  const to = parse('to')
  if (!(from < to)) throw new HttpError(400, 'bad_request', 'from must be before to')
  return { from, to }
}

function validTimeZone(tz: string | undefined): string {
  try {
    if (tz) {
      new Intl.DateTimeFormat('en', { timeZone: tz })
      return tz
    }
  } catch {}
  throw new HttpError(400, 'bad_request', 'tz: IANA time zone required, e.g. Europe/Berlin')
}

/**
 * Read API for the web app (contract/api.yaml). A user sees only their own boats (`boats.user_id`),
 * checked in one place: `boatFor` (and its twin in import-routes.ts).
 */
export async function apiRoutes(app: FastifyInstance, opts: ApiOptions): Promise<void> {
  const { pool, hub } = opts
  // onRequest: the session is checked before any body is read
  const auth = { onRequest: requireUser(pool) }

  /** The boat named in the URL, if the user may see it. */
  async function trackDetail(req: FastifyRequest, boatId: string, trackId: string) {
    const track = await getTrack(pool, boatId, trackId)
    if (!track) return undefined
    const [shares, neighbours, way] = await Promise.all([
      listShares(pool, boatId, { trackId }),
      trackNeighbours(pool, boatId, track.start.ts),
      opts.seamap === false ? undefined : trackOnTheWay(pool, boatId, trackId),
    ])
    return { ...track, shares: shares.map((r) => shareDto(r, baseUrl(req))), ...neighbours, ...(way ? { onTheWay: way } : {}) }
  }

  async function tripDetail(req: FastifyRequest, boatId: string, tripId: string) {
    const trip = await getTrip(pool, boatId, tripId)
    if (!trip) return undefined
    const shares = (await listShares(pool, boatId, { tripId })).map((r) => shareDto(r, baseUrl(req)))
    return { ...trip, shares }
  }

  /** The boat named in the URL, if the user owns it or is on its crew (else 404, like an unknown boat). */
  async function boatFor(req: FastifyRequest): Promise<UserBoatDto> {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    return boat
  }

  /** Like boatFor, for the owner's things (name, API key, crew): crew gets 403. */
  async function ownBoatFor(req: FastifyRequest): Promise<UserBoatDto> {
    const boat = await boatFor(req)
    if (boat.role !== 'owner') throw new HttpError(403, 'forbidden', "Only the boat's owner can do that")
    return boat
  }

  const mergeDetailsEmpty = () => {
    const { details, fromSignalK } = mergeDetails({}, {})
    return { details, detailsFromSignalK: fromSignalK }
  }
  const plainBoat = (b: UserBoatDto) => ({ id: b.id, name: b.name, signalkId: b.signalkId })

  app.get('/api/v1/boats', auth, async (req) => ({ boats: await listBoats(pool, currentUser(req).id) }))

  app.post('/api/v1/boats', auth, async (req, reply) => {
    const name = boatName(req.body)
    const user = currentUser(req)
    if ((await listBoats(pool, user.id)).filter((b) => b.role === 'owner').length >= MAX_BOATS_PER_USER) {
      throw new HttpError(409, 'conflict', 'You already have a boat')
    }
    const boat = await createBoat(pool, user.id, name)
    req.log.info({ boatNumber: boat.id, user: user.username }, 'boat created')
    return reply
      .code(201)
      .send(await withStatus(pool, { id: boat.id, name: boat.name, signalkId: boat.signalkId, source: 'signalk' as const, role: 'owner' as const, owner: user.username, engine: null, ...mergeDetailsEmpty(), signalkDetails: null, home: null, planningSpeed: null, averageSpeed: null }))
  })

  app.get('/api/v1/boats/:boatId', auth, async (req) => boatFor(req))

  app.patch('/api/v1/boats/:boatId', auth, async (req) => {
    const boat = await ownBoatFor(req)
    const name = boatName(req.body)
    await pool.query('UPDATE boats SET name = $2 WHERE id = $1', [boat.id, name])
    hub.notify(boat.id)
    return { ...boat, name }
  })

  // boat details (owner): only the given fields change; null or '' clears one (Signal K's value shows again)
  app.patch('/api/v1/boats/:boatId/details', auth, async (req) => {
    const boat = await ownBoatFor(req)
    let change
    try {
      change = cleanChange(req.body)
    } catch (err) {
      throw new HttpError(400, 'bad_request', (err as Error).message)
    }
    // with a position, the home harbour's name is its place's: remove it first to type another
    if (change.homePort !== undefined && boat.home && boat.details.homePort !== null && change.homePort !== boat.details.homePort) {
      throw new HttpError(409, 'conflict', 'The home harbour has a position: remove it first to change its name')
    }
    await updateDetails(pool, boat.id, change)
    hub.notify(boat.id) // share pages show some of them
    return (await getUserBoat(pool, boat.id, currentUser(req).id))!
  })

  // home harbour (owner): the boat's newest position, the one the dashboard shows; also while offline
  // (owner's decision in 0.13.1: it lies at its berth with the plugin off; the web app asks first then)
  app.put('/api/v1/boats/:boatId/home', auth, async (req) => {
    const boat = await ownBoatFor(req)
    // a point picked on the map (0.15.1), else the boat's newest position (Settings)
    const point = req.body == null ? null : validBody<{ latitude: number; longitude: number }>(validateHome, req.body)
    const before = await pool.query<{ had: boolean }>('SELECT home_position IS NOT NULL AS had FROM boats WHERE id = $1', [boat.id])
    const { rowCount } = point
      ? await pool.query(`UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography, home_set_at = now() WHERE id = $1`, [
          boat.id,
          point.longitude,
          point.latitude,
        ])
      : await pool.query(
          `UPDATE boats b SET home_position = r.position, home_set_at = now()
             FROM (SELECT position FROM records
                    WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
                    ORDER BY ts DESC LIMIT 1) r
            WHERE b.id = $1`,
          [boat.id],
        )
    if (!rowCount) throw new HttpError(409, 'conflict', 'The boat has reported no position yet')
    // its name from geocoding (else the tracks' names there); a typed name stays when nothing is found
    const { rows } = await pool.query<{ lat: number; lon: number }>(
      'SELECT ST_Y(home_position::geometry) AS lat, ST_X(home_position::geometry) AS lon FROM boats WHERE id = $1',
      [boat.id],
    )
    const place = await placeAt(pool, opts.geocoder, boat.id, rows[0]!.lat, rows[0]!.lon, HOME_RADIUS)
    // moved: the old harbour's name would name the wrong place (a typed name stays only the first time)
    if (place || before.rows[0]?.had) await updateDetails(pool, boat.id, { homePort: place?.name ?? null })
    req.log.info({ boatNumber: boat.id, named: place !== null, picked: point !== null }, 'home harbour set')
    hub.notify(boat.id)
    return (await getUserBoat(pool, boat.id, currentUser(req).id))!
  })

  app.delete('/api/v1/boats/:boatId/home', auth, async (req) => {
    const boat = await ownBoatFor(req)
    // name and position go together: the name can be typed again afterwards
    await pool.query(`UPDATE boats SET home_position = NULL, home_set_at = NULL, details = details - 'homePort' WHERE id = $1`, [boat.id])
    hub.notify(boat.id)
    return (await getUserBoat(pool, boat.id, currentUser(req).id))!
  })

  // the weather at the boat's newest position now, with the forecast; not stored (mooring mode)
  app.get('/api/v1/boats/:boatId/weather/now', auth, async (req) => {
    const boat = await boatFor(req)
    const position = (await getLatest(pool, boat.id))?.position
    if (!position) throw new HttpError(404, 'not_found', 'The boat has reported no position')
    const w = await withObservedTrend(pool, boat.id, await weatherAt(opts.weatherNow, position, req.log))
    // owner and crew only (never on share pages): what the notifications warn about, by the owner's thresholds
    const { rows } = await pool.query<{ kinds: WarningKind[] | null }>(
      `SELECT (SELECT array_agg(k) FROM jsonb_array_elements_text(weather->'kinds') k) AS kinds FROM boat_alerts WHERE boat_id = $1`,
      [boat.id],
    )
    return { ...w, warnings: weatherWarnings(w.forecast, await getWeatherAlert(pool, boat.id), new Date(), rows[0]?.kinds ?? []) }
  })

  // the weather at a point picked on the map (owner and crew; dashboard and route page, never share pages): as
  // /weather/now and from the same cache, but without the boat's warnings and its observed pressure trend
  const pointLimit = new RateLimiter(opts.weatherAtPerMinute ?? 30)
  app.get('/api/v1/boats/:boatId/weather/at', auth, async (req) => {
    await boatFor(req)
    const q = req.query as Query
    const latitude = Number(q.lat)
    const longitude = Number(q.lon)
    if (!q.lat || !q.lon || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) {
      throw new HttpError(400, 'bad_request', 'lat (−90…90) and lon (−180…180) required')
    }
    const wait = pointLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    // the cache answers for its 0.01° place; the answer names the point asked about
    return { ...(await weatherAt(opts.weatherNow, { latitude, longitude }, req.log)), position: { latitude, longitude } }
  })

  // wind over the visible map for the overlay (owner and crew), hourly for 2 days (a route's page: up to 7, 0.21);
  // never on share pages
  const windLimit = new RateLimiter(opts.windPerMinute ?? 30)
  app.get('/api/v1/boats/:boatId/weather/wind', auth, async (req, reply) => {
    await boatFor(req)
    const wait = windLimit.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
    const q = req.query as Query
    const bbox = { west: Number(q.west), south: Number(q.south), east: Number(q.east), north: Number(q.north) }
    const hours = q.hours === undefined ? WIND_HOURS : Number(q.hours)
    if (!Number.isInteger(hours) || hours < 1 || hours > WIND_MAX_HOURS) throw new HttpError(400, 'bad_request', `hours must be a whole number from 1 to ${WIND_MAX_HOURS}`)
    const unavailable = () => new HttpError(503, 'unavailable', 'Wind is not available', { 'Retry-After': '60' })
    if (!opts.wind) throw unavailable()
    let field
    try {
      field = await opts.wind.field(bbox, hours)
    } catch (err) {
      req.log.warn({ err: { message: (err as Error).message } }, 'wind field failed')
      throw unavailable()
    }
    if (!field) throw new HttpError(400, 'bad_request', 'west, south, east and north must describe an area')
    void reply.header('Cache-Control', 'private, max-age=600')
    return field
  })

  // "Mark as moored" / "Under way again" (owner and crew): mooring mode when detection missed the stop
  app.post('/api/v1/boats/:boatId/moored', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await markMoored(pool, boat.id)
    req.log.info({ boatNumber: boat.id }, 'marked moored')
    hub.notify(boat.id)
    return reply.code(204).send()
  })

  app.delete('/api/v1/boats/:boatId/moored', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await clearMoored(pool, boat.id)
    hub.notify(boat.id)
    return reply.code(204).send()
  })

  app.get('/api/v1/boats/:boatId/api-key', auth, async (req) => getApiKey(pool, (await ownBoatFor(req)).id))

  app.post('/api/v1/boats/:boatId/api-key', auth, async (req, reply) => {
    const boat = await ownBoatFor(req)
    const { token, key } = await replaceKey(pool, boat.id, 'web')
    // the prefix only: the token itself is never logged
    req.log.info({ boatNumber: boat.id, prefix: key.prefix }, 'api key replaced')
    return reply.code(201).send({
      token,
      apiKey: { prefix: key.prefix, createdAt: key.createdAt.toISOString(), lastUsedAt: null, client: null },
    })
  })

  // Phones (tracker apps): the owner chooses the source; owner and crew connect their own phones.
  app.put('/api/v1/boats/:boatId/source', auth, async (req) => {
    const boat = await ownBoatFor(req)
    const { source } = validBody<{ source: 'signalk' | 'phone' }>(validateSource, req.body)
    await setBoatSource(pool, boat.id, source)
    req.log.info({ boatNumber: boat.id, source }, 'boat source set')
    hub.notify(boat.id)
    return { ...boat, source }
  })

  // engine detection (owner): which battery's voltage shows the engine running
  app.put('/api/v1/boats/:boatId/engine', auth, async (req) => {
    const boat = await ownBoatFor(req)
    const engine = validBody<EngineSetting>(validateEngine, req.body)
    await setEngineSetting(pool, boat.id, { battery: engine.battery, threshold: Math.round(engine.threshold * 100) / 100 })
    req.log.info({ boatNumber: boat.id, battery: engine.battery, threshold: engine.threshold }, 'engine detection set')
    hub.notify(boat.id)
    return getUserBoat(pool, boat.id, currentUser(req).id)
  })

  app.delete('/api/v1/boats/:boatId/engine', auth, async (req) => {
    const boat = await ownBoatFor(req)
    await setEngineSetting(pool, boat.id, null)
    req.log.info({ boatNumber: boat.id }, 'engine detection off')
    hub.notify(boat.id)
    return getUserBoat(pool, boat.id, currentUser(req).id)
  })

  app.get('/api/v1/boats/:boatId/batteries', auth, async (req) => ({
    batteries: await listBatteries(pool, (await boatFor(req)).id),
  }))

  // "What the boat sends" (Settings, owner and crew)
  app.get('/api/v1/boats/:boatId/received', auth, async (req) => listReceived(pool, (await boatFor(req)).id))

  app.get('/api/v1/boats/:boatId/phones', auth, async (req) => ({
    phones: await listPhones(pool, (await boatFor(req)).id, currentUser(req).id),
  }))

  app.post('/api/v1/boats/:boatId/phones', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (boat.source !== 'phone') throw new HttpError(409, 'conflict', 'This boat records with the Signal K plugin')
    const input = validBody<{ name: string; app: PhoneApp }>(validatePhone, req.body)
    const name = input.name.trim()
    if (!name) throw new HttpError(400, 'bad_request', 'name must not be empty')
    const user = currentUser(req)
    const { token, phone } = await createPhone(pool, boat.id, user.id, name, input.app)
    // never the token
    req.log.info({ boatNumber: boat.id, phone: phone.id, app: phone.app, user: user.username }, 'phone added')
    return reply.code(201).send({ token, phone })
  })

  app.delete('/api/v1/boats/:boatId/phones/:phoneId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { phoneId } = req.params as { phoneId: string }
    const user = currentUser(req)
    const result = await removePhone(pool, boat.id, phoneId, { userId: user.id, owner: boat.role === 'owner' })
    if (!result) throw new HttpError(404, 'not_found', 'Unknown phone')
    if (result === 'forbidden') throw new HttpError(403, 'forbidden', "Only the phone's user or the boat's owner can do that")
    req.log.info({ boatNumber: boat.id, phone: phoneId, user: user.username }, 'phone removed')
    return reply.code(204).send()
  })

  app.get('/api/v1/boats/:boatId/dashboard', auth, async (req) => getDashboard(pool, plainBoat(await boatFor(req)), { geocoder: opts.geocoder }))

  // Crew and invites: the owner's.
  app.get('/api/v1/boats/:boatId/crew', auth, async (req) => {
    const boat = await ownBoatFor(req)
    const [crew, invites] = await Promise.all([listCrew(pool, boat.id), listInvites(pool, boat.id)])
    return { ...crew, invites }
  })

  app.patch('/api/v1/boats/:boatId/crew/:userId', auth, async (req, reply) => {
    const boat = await ownBoatFor(req)
    const { active } = validBody<{ active: boolean }>(validateCrewUpdate, req.body)
    const userId = (req.params as { userId: string }).userId
    try {
      if (!(await setCrewActive(pool, boat.id, userId, active))) throw new HttpError(404, 'not_found', 'Not on the crew')
    } catch (err) {
      if (err instanceof CrewError) throw new HttpError(409, 'conflict', err.message)
      throw err
    }
    req.log.info({ boatNumber: boat.id, userId, active }, active ? 'crew member reactivated' : 'crew member deactivated')
    if (!active) hub.notify(boat.id) // their share links are gone: pages open on them end
    return reply.code(204).send()
  })

  app.delete('/api/v1/boats/:boatId/crew/:userId', auth, async (req, reply) => {
    const boat = await ownBoatFor(req)
    const userId = (req.params as { userId: string }).userId
    const removed = await removeCrew(pool, boat.id, userId)
    if (!removed) throw new HttpError(404, 'not_found', 'Not on the crew')
    req.log.info({ boatNumber: boat.id, userId, removed }, removed === 'account' ? 'crew member deleted' : 'crew member taken off the boat')
    hub.notify(boat.id) // their share links are gone: pages open on them end
    return reply.code(204).send()
  })

  app.post('/api/v1/boats/:boatId/invites', auth, async (req, reply) => {
    const boat = await ownBoatFor(req)
    const body = validBody<{ note?: string }>(validateInviteCreate, req.body ?? {})
    const note = body.note?.trim() || null
    const { token, invite } = await createInvite(pool, boat.id, currentUser(req).id, note)
    // the token is never logged
    req.log.info({ boatNumber: boat.id, inviteId: invite.id }, 'invite created')
    return reply.code(201).send({ ...invite, url: `${baseUrl(req)}/invite/${token}` })
  })

  app.delete('/api/v1/boats/:boatId/invites/:inviteId', auth, async (req, reply) => {
    const boat = await ownBoatFor(req)
    if (!(await deleteInvite(pool, boat.id, (req.params as { inviteId: string }).inviteId))) {
      throw new HttpError(404, 'not_found', 'Unknown invite')
    }
    return reply.code(204).send()
  })

  app.get('/api/v1/boats/:boatId/tracks', auth, async (req) => {
    const boat = await boatFor(req)
    const { from, to } = parseRange(req.query as Query)
    return { tracks: await listTracks(pool, boat.id, from, to) }
  })

  // tracks by place name: the search on the Tracks page
  app.get('/api/v1/boats/:boatId/tracks/search', auth, async (req) => {
    const boat = await boatFor(req)
    const q = String((req.query as Query).q ?? '').trim()
    if (q.length < 2 || q.length > 100) throw new HttpError(400, 'bad_request', 'q: 2 to 100 characters')
    return { tracks: await searchTracks(pool, boat.id, q) }
  })

  app.get('/api/v1/boats/:boatId/tracks/months', auth, async (req) => {
    const boat = await boatFor(req)
    const tz = validTimeZone((req.query as Query).tz)
    try {
      return { months: await listTrackMonths(pool, boat.id, tz) }
    } catch (err) {
      // a zone the browser knows but the database does not
      if ((err as { code?: string }).code === '22023') throw new HttpError(400, 'bad_request', `tz: unknown time zone ${tz}`)
      throw err
    }
  })

  // statistics of a year (by local start time) or all years; the polar diagram (all data) on its own
  const statsParams = (req: FastifyRequest) => {
    const q = req.query as Query
    const tz = validTimeZone(q.tz)
    let year: number | null = null
    if (q.year !== undefined) {
      if (!/^\d{4}$/.test(q.year)) throw new HttpError(400, 'bad_request', 'year: a year like 2026')
      year = Number(q.year)
    }
    return { tz, year }
  }
  const unknownZone = (tz: string) => (err: unknown) => {
    if ((err as { code?: string }).code === '22023') throw new HttpError(400, 'bad_request', `tz: unknown time zone ${tz}`)
    throw err
  }
  app.get('/api/v1/boats/:boatId/stats', auth, async (req) => {
    const boat = await boatFor(req)
    const { tz, year } = statsParams(req)
    return getStats(pool, boat.id, tz, year).catch(unknownZone(tz))
  })
  app.get('/api/v1/boats/:boatId/stats/polar', auth, async (req) => getPolar(pool, (await boatFor(req)).id))

  app.get('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req) => {
    const boat = await boatFor(req)
    const track = await trackDetail(req, boat.id, (req.params as { trackId: string }).trackId)
    if (!track) throw new HttpError(404, 'not_found', 'Unknown track')
    return track
  })

  // The track's weather like a route's (0.20): level, alerts, topics; the boat's own wind where it measured one.
  app.get('/api/v1/boats/:boatId/tracks/:trackId/weather', auth, async (req) => {
    const boat = await boatFor(req)
    const track = await getTrack(pool, boat.id, (req.params as { trackId: string }).trackId)
    if (!track) throw new HttpError(404, 'not_found', 'Unknown track')
    return trackWeather(pool, boat.id, track, opts.trackTides)
  })

  // Every snapshot of the track, for the replay.
  app.get('/api/v1/boats/:boatId/tracks/:trackId/records', auth, async (req) => {
    const boat = await boatFor(req)
    const records = await getTrackRecords(pool, boat.id, (req.params as { trackId: string }).trackId)
    if (!records) throw new HttpError(404, 'not_found', 'Unknown track')
    return { records }
  })

  // Track editing. Changes go to open dashboards right away.
  app.patch('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    const update = validBody<TrackUpdate>(validateTrackUpdate, req.body)
    if (!(await updateTrack(pool, boat.id, trackId, update))) throw new HttpError(404, 'not_found', 'Unknown track')
    hub.notify(boat.id)
    // back to automatic: look the name up now, not at the worker's next round
    if (update.startPlace === null || update.endPlace === null) opts.onWorkDue?.(boat.id)
    return (await trackDetail(req, boat.id, trackId))!
  })

  // a bridge or lock the track passed, renamed, removed or restored for the whole boat (owner's decisions 2026-12-18)
  app.patch('/api/v1/boats/:boatId/tracks/:trackId/way/:featureId', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackId, featureId } = req.params as { trackId: string; featureId: string }
    if (opts.seamap === false) throw new HttpError(404, 'not_found', 'Unknown bridge or lock')
    const change = wayChange(validBody<WayChange>(validateWayCorrection, req.body))
    const result = await correctFeature(pool, 'track_features', boat.id, trackId, featureId, change)
    if (result === 'not_found') throw new HttpError(404, 'not_found', 'Unknown bridge or lock')
    if (result === 'not_editable') throw new HttpError(422, 'invalid', 'Only bridges and locks can be changed')
    return (await trackOnTheWay(pool, boat.id, trackId))!
  })

  app.delete('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    if (!(await deleteTrack(pool, boat.id, trackId))) throw new HttpError(404, 'not_found', 'Unknown track')
    req.log.info({ boatId: boat.id, trackId }, 'track deleted')
    hub.notify(boat.id)
    return reply.code(204).send()
  })

  app.post('/api/v1/boats/:boatId/tracks/merge', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackIds } = validBody<{ trackIds: string[] }>(validateMerge, req.body)
    const id = await mergeTracks(pool, boat.id, trackIds)
    req.log.info({ boatId: boat.id, trackIds, into: id }, 'tracks merged')
    hub.notify(boat.id)
    return (await trackDetail(req, boat.id, id))!
  })

  app.post('/api/v1/boats/:boatId/tracks/:trackId/trim', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    const body = validBody<{ start?: string; end?: string }>(validateTrim, req.body)
    await trimTrack(pool, boat.id, trackId, {
      ...(body.start ? { start: new Date(body.start) } : {}),
      ...(body.end ? { end: new Date(body.end) } : {}),
    })
    req.log.info({ boatId: boat.id, trackId }, 'track trimmed')
    hub.notify(boat.id)
    return (await trackDetail(req, boat.id, trackId))!
  })

  app.post('/api/v1/boats/:boatId/tracks/:trackId/split', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    const { at } = validBody<{ at: string }>(validateSplit, req.body)
    const trackIds = await splitTrack(pool, boat.id, trackId, new Date(at))
    req.log.info({ boatId: boat.id, trackId, into: trackIds }, 'track split')
    hub.notify(boat.id)
    return { trackIds }
  })

  // Trips: a time window grouping the tracks lying in it.
  app.get('/api/v1/boats/:boatId/trips', auth, async (req) => ({ trips: await listTrips(pool, (await boatFor(req)).id) }))

  app.post('/api/v1/boats/:boatId/trips', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const input = validBody<TripInput>(validateTripInput, req.body)
    const id = await createTrip(pool, boat.id, input)
    return reply.code(201).send(await tripDetail(req, boat.id, id))
  })

  app.get('/api/v1/boats/:boatId/trips/:tripId', auth, async (req) => {
    const boat = await boatFor(req)
    const trip = await tripDetail(req, boat.id, (req.params as { tripId: string }).tripId)
    if (!trip) throw new HttpError(404, 'not_found', 'Unknown trip')
    return trip
  })

  app.patch('/api/v1/boats/:boatId/trips/:tripId', auth, async (req) => {
    const boat = await boatFor(req)
    const { tripId } = req.params as { tripId: string }
    const input = validBody<Partial<TripInput>>(validateTripUpdate, req.body)
    if (!(await updateTrip(pool, boat.id, tripId, input))) throw new HttpError(404, 'not_found', 'Unknown trip')
    hub.notify(boat.id) // shared pages of this trip may change (window, title)
    return (await tripDetail(req, boat.id, tripId))!
  })

  // the planned routes the trip is made of, as one list in order (owner's decisions 2026-12-23)
  app.put('/api/v1/boats/:boatId/trips/:tripId/legs', auth, async (req) => {
    const boat = await boatFor(req)
    const { tripId } = req.params as { tripId: string }
    if (!(await setLegs(pool, boat.id, tripId, validBody<{ legs: LegInput[] }>(validateTripLegs, req.body).legs))) {
      throw new HttpError(404, 'not_found', 'Unknown trip')
    }
    hub.notify(boat.id) // shared pages may show them
    return (await tripDetail(req, boat.id, tripId))!
  })

  app.delete('/api/v1/boats/:boatId/trips/:tripId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteTrip(pool, boat.id, (req.params as { tripId: string }).tripId))) {
      throw new HttpError(404, 'not_found', 'Unknown trip')
    }
    hub.notify(boat.id) // ends shared pages of the trip
    return reply.code(204).send()
  })

  // Share links.
  const shareInput = (body: unknown) => {
    const { expiresAt, trackDetails, showPlan } = validBody<{ expiresAt?: string | null; trackDetails?: boolean; showPlan?: boolean }>(validateShareCreate, body ?? {})
    return { expiresAt: expiresAt ? new Date(expiresAt) : null, trackDetails: trackDetails ?? true, showPlan: showPlan ?? false }
  }

  app.post('/api/v1/boats/:boatId/trips/:tripId/shares', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const input = shareInput(req.body)
    const target = { tripId: (req.params as { tripId: string }).tripId }
    const row = await createShare(pool, boat.id, target, input.expiresAt, input.trackDetails, new Date(), currentUser(req).id, input.showPlan)
    return reply.code(201).send(shareDto(row, baseUrl(req)))
  })

  app.post('/api/v1/boats/:boatId/tracks/:trackId/shares', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const input = shareInput(req.body)
    const target = { trackId: (req.params as { trackId: string }).trackId }
    const row = await createShare(pool, boat.id, target, input.expiresAt, input.trackDetails, new Date(), currentUser(req).id)
    return reply.code(201).send(shareDto(row, baseUrl(req)))
  })

  app.get('/api/v1/boats/:boatId/shares', auth, async (req) => {
    const boat = await boatFor(req)
    return { shares: await listSharesWithSubjects(pool, boat.id, baseUrl(req)) }
  })

  app.patch('/api/v1/boats/:boatId/shares/:shareId', auth, async (req) => {
    const boat = await boatFor(req)
    const body = validBody<{ expiresAt?: string | null; trackDetails?: boolean; showPlan?: boolean }>(validateShareUpdate, req.body ?? {})
    const row = await updateShare(pool, boat.id, (req.params as { shareId: string }).shareId, {
      expiresAt: body.expiresAt === undefined ? undefined : body.expiresAt ? new Date(body.expiresAt) : null,
      trackDetails: body.trackDetails,
      showPlan: body.showPlan,
    })
    if (!row) throw new HttpError(404, 'not_found', 'Unknown share link')
    hub.notify(boat.id) // open pages show the new expiry and what visitors may see
    return shareDto(row, baseUrl(req))
  })

  app.delete('/api/v1/boats/:boatId/shares/:shareId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteShare(pool, boat.id, (req.params as { shareId: string }).shareId))) {
      throw new HttpError(404, 'not_found', 'Unknown share link')
    }
    hub.notify(boat.id) // ends pages open on the link
    return reply.code(204).send()
  })

  // Export: a file download of tracks (or a trip's tracks).
  app.get('/api/v1/boats/:boatId/export', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const q = req.query as Query
    const format = q.format as Format
    if (!format || !Object.hasOwn(FORMATS, format)) throw new HttpError(400, 'bad_request', 'format: gpx, csv, txt or json')
    if (q.all !== undefined && q.all !== 'true') throw new HttpError(400, 'bad_request', 'all: true')
    const chosen = [q.tracks, q.trip, q.all].filter((v) => v !== undefined).length
    if (chosen !== 1) throw new HttpError(400, 'bad_request', 'either tracks, trip or all')
    const tz = q.tz === undefined ? 'UTC' : validTimeZone(q.tz)
    const selection = q.all !== undefined ? { all: true as const } : q.trip !== undefined ? { tripId: q.trip } : { trackIds: q.tracks!.split(',') }
    const data = await loadExport(pool, boat, selection)
    // one track at a time: a whole boat's export never sits in memory at once
    return reply
      .header('Content-Type', FORMATS[format].contentType)
      .header('Content-Disposition', `attachment; filename="${exportFileName(data, format)}"`)
      .header('Cache-Control', 'no-store')
      .send(Readable.from(exportChunks(data, format, tz)))
  })

  app.get('/api/v1/boats/:boatId/records', auth, async (req) => {
    const boat = await boatFor(req)
    const q = req.query as Query
    const { from, to } = parseRange(q)
    const paths = parsePaths(q.paths)
    const maxPoints = q.maxPoints === undefined ? 500 : Number(q.maxPoints)
    if (!Number.isInteger(maxPoints) || maxPoints < 10 || maxPoints > 5000) {
      throw new HttpError(400, 'bad_request', 'maxPoints: integer 10–5000')
    }
    return getSeries(pool, boat.id, from, to, paths, maxPoints)
  })

  app.get('/api/v1/boats/:boatId/weather', auth, async (req) => {
    const boat = await boatFor(req)
    const { from, to } = parseRange(req.query as Query)
    return { observations: await listWeather(pool, boat.id, from, to) }
  })

  // Live dashboard: Server-Sent Events.
  app.get('/api/v1/boats/:boatId/events', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await streamFeed(req, reply, {
      hub,
      boatId: boat.id,
      feed: dashboardFeed(pool, boat.id, opts.geocoder),
      pingMs: opts.pingMs ?? 25_000,
      // ends when the session ends (logout, deactivated) or the user was taken off the boat
      stillValid: async () => (await sessionStillValid(pool, req)) && (await getUserBoat(pool, boat.id, currentUser(req).id)) !== undefined,
    })
  })
}
