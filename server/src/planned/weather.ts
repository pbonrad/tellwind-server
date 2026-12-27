import { createHash } from 'node:crypto'
import { haversine } from '../tracks/geo.ts'
import { KNOT } from '../tracks/params.ts'
import type { ForecastHour, ForecastSeries, WeatherService, WeatherSource } from '../weather/provider.ts'
import { isTidal, tideTurns, type TideTurn } from '../weather/tide.ts'
import { GUST_KN, rate, type RatingDto } from '../weather/rating.ts'
import type { WeatherAlertSettings } from '../weather/warnings.ts'
import { closedAt, plainClock, type Clock, type Pace } from './pace.ts'

/**
 * The weather along a planned route (release 0.16, owner's decisions): from a departure and a speed, when the
 * boat passes each point of the route and the forecast for that hour there; hours before departure and after
 * arrival as well (at the start / the end), so leaving earlier or later can be judged. Owner and crew only,
 * never share pages; for planning, not for navigation. Nothing stored.
 */

const NM = 1852
const HOUR = 3_600_000
const RAD = Math.PI / 180

/** Points along a route at most (one Open-Meteo request each for forecast and marine data). */
export const ROUTE_POINTS = 50
/** Points no closer than this (m): the models are no finer. */
export const MIN_SPACING = NM
/** Hours shown before departure (owner's wish: 1; the forecast starts at the current hour, so more would be empty
 * for a departure now). The web app's charts keep the window even where
 * the forecast has not begun (`ROUTE_BEFORE_HOURS` / `ROUTE_AFTER_HOURS` in planned/RouteWeatherCharts.tsx). */
export const MARGIN_HOURS = 1
/** Hours shown after arrival. */
export const AFTER_HOURS = 6
/** Hours of forecast fetched (as the weather card's forecast). */
export const SERIES_HOURS = 7 * 24
/** The planning speed while the owner has set none (m/s). */
export const DEFAULT_PLANNING_SPEED = 5 * KNOT

/**
 * The alert settings a route uses (0.18, owner's decision): gusts from GUST_KN and thunder, whatever the boat's
 * moored warning settings say (those are for the boat in harbour).
 */
export const ROUTE_ALERT: WeatherAlertSettings = { gustKn: GUST_KN, thunder: true }

export interface RoutePoint {
  lat: number
  lon: number
  /** From the route's start along it (m), scaled to the stored length. */
  along: number
  /** The route's direction there, start to end (rad, true). */
  bearing: number
}

const bearingOf = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const [φ1, φ2, Δλ] = [a.lat * RAD, b.lat * RAD, (b.lon - a.lon) * RAD]
  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  return (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)
}

/**
 * The longitude a fraction `f` of the way from `a` to `b`, the short way round: across the 180° meridian
 * (179.5 → −179.5) through 180, not round the world (0.18.1, QA review). In −180 … 180.
 */
export function lonBetween(a: number, b: number, f: number): number {
  // only where it crosses: exact otherwise (a modulo would move 10.15 to 10.149999…)
  const delta = b - a > 180 ? b - a - 360 : b - a < -180 ? b - a + 360 : b - a
  const lon = a + f * delta
  return lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon
}

/**
 * Points evenly along a route ([lon, lat] from start to end): at most ROUTE_POINTS, no closer than
 * MIN_SPACING, the first at the start and the last at the end. `length`: the route's stored length, so the
 * distances agree with the ones shown elsewhere.
 */
export function routePoints(line: number[][], length?: number): RoutePoint[] {
  const pts = line.map(([lon, lat]) => ({ lat: lat!, lon: lon! }))
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + haversine(pts[i - 1]!, pts[i]!))
  const total = cum.at(-1)!
  const scale = length && total ? length / total : 1
  const n = total > 0 ? Math.min(ROUTE_POINTS, Math.max(2, Math.floor(total / MIN_SPACING) + 1)) : 1
  const out: RoutePoint[] = []
  let seg = 1
  for (let k = 0; k < n; k++) {
    const d = n === 1 ? 0 : (total * k) / (n - 1)
    while (seg < pts.length - 1 && cum[seg]! < d) seg++
    const [a, b] = [pts[Math.max(0, seg - 1)]!, pts[Math.min(seg, pts.length - 1)]!]
    const span = cum[seg]! - cum[Math.max(0, seg - 1)]!
    const f = span > 0 ? Math.min(1, Math.max(0, (d - cum[seg - 1]!) / span)) : 0
    out.push({ lat: a.lat + f * (b.lat - a.lat), lon: lonBetween(a.lon, b.lon, f), along: d * scale, bearing: bearingOf(a, b) })
  }
  return out
}

/** What a row and a chart sample carry: the forecast hour's values (Signal K units). */
export interface RouteWeatherValuesDto {
  /** The forecast hour these values are for: the nearer one where they lie between two (0.18.1). */
  ts: string
  temperature: number | null
  /** Air temperature as it feels, wind and humidity included (K; 0.18). */
  feelsLike: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  /** Probability of precipitation, 0..1. */
  precipitation: number | null
  /** Rain and snow (water) in the hour (mm). */
  rain1h: number | null
  conditionId: number | null
  description: string | null
  icon: string | null
  /** m (0.18) */
  visibility: number | null
  waveHeight: number | null
  waveDirection: number | null
  wavePeriod: number | null
  /** Peak period (s; 0.18): with the height, how steep the waves are. */
  wavePeakPeriod: number | null
  /** The water's flow: speed (m/s) and where it flows to (rad). */
  currentDrift: number | null
  currentSet: number | null
  /** The current is Open-Meteo's, where the better forecast at this place has ended. */
  currentRough?: boolean
  /** Sea level above mean sea level (m), tides included (0.18); null on land. */
  seaLevel: number | null
}

/**
 * High and low water at a harbour of the passage (0.18): the turn last before and the first after the time the
 * boat leaves or arrives, within TIDE_WINDOW_HOURS either side; null where the sea level there moves less than
 * TIDAL_RANGE (no tide to speak of) or is unknown.
 */
export interface HarbourTideDto {
  before: TideTurn | null
  after: TideTurn | null
}

/** Hours either side of the departure or arrival searched for high and low water (a little over a tide). */
export const TIDE_WINDOW_HOURS = 13

export interface RouteWeatherPointDto {
  /** From the departure along the route (m). */
  along: number
  position: { latitude: number; longitude: number }
  /** When the boat passes the point. */
  ts: string
  /** rad: the direction sailed there (0.17: the wind's angle to the course). */
  direction: number
  /** Null beyond the forecast. */
  weather: RouteWeatherValuesDto | null
  /** The rating's level there (1 easy … 5 dangerous; 0.18), the route line's colour; null beyond the forecast. */
  level: number | null
}

export interface RouteWeatherSampleDto {
  /** A full hour, the departure or arrival, or a point's passing time (0.18.1). */
  ts: string
  phase: 'before' | 'passage' | 'after'
  along: number
  /** Where the boat is expected: the start before departure, the end after arrival. */
  position: { latitude: number; longitude: number }
  /** The direction it sails there (rad). */
  direction: number
  weather: RouteWeatherValuesDto | null
}

export interface PassageOptions {
  depart: Date
  /** m/s */
  speed: number
  /** Sailed from the route's end to its start. */
  reverse: boolean
  /**
   * Where along the route (m, in the direction sailed) the boat sets out: 0 = the start; under way where the boat
   * is now (0.28, the dashboard's weather ahead). The first point is then that place, not the next forecast point.
   */
  from?: number
  /**
   * When the boat is where, with the current, locks and bridges (planned/pace.ts), made for the same points, speed, direction
   * and `from`; without one the speed all the way.
   */
  clock?: Clock
  /**
   * Only the arrival, the points and the rating (best departures, 2026-12-19): no timeline, no harbour tides, for
   * rating every hour of the forecast at once.
   */
  rateOnly?: boolean
}

export interface Passage {
  arrive: Date
  /** m, from `from` to the end. */
  distance: number
  points: RouteWeatherPointDto[]
  timeline: RouteWeatherSampleDto[]
  /** At the start (where the boat sets out) around the departure, at the end around the arrival. */
  harbourTides: { departure: HarbourTideDto | null; arrival: HarbourTideDto | null }
  /** How demanding the passage is and its alerts (0.18), over the passing times at the points. */
  rating: RatingDto
  /** The clock it went by. */
  pace: Pace
}

function valuesDto(h: ForecastHour): RouteWeatherValuesDto {
  return {
    ts: h.observedAt.toISOString(),
    temperature: h.temperature,
    feelsLike: h.feelsLike,
    windSpeed: h.windSpeed,
    windDirection: h.windDirection,
    windGust: h.windGust,
    precipitation: h.precipitation,
    rain1h: h.rain1h,
    conditionId: h.conditionId,
    description: h.description,
    icon: h.icon,
    visibility: h.visibility,
    waveHeight: h.waves?.height ?? null,
    waveDirection: h.waves?.direction ?? null,
    wavePeriod: h.waves?.period ?? null,
    wavePeakPeriod: h.waves?.peakPeriod ?? null,
    currentDrift: h.waterCurrent?.drift ?? null,
    currentSet: h.waterCurrent?.set ?? null,
    ...(h.waterCurrent?.rough ? { currentRough: true } : {}),
    seaLevel: h.seaLevel,
  }
}

const ANGLES = new Set<keyof RouteWeatherValuesDto>(['windDirection', 'waveDirection', 'currentSet'])
const LINEAR: Array<keyof RouteWeatherValuesDto> = [
  'temperature', 'feelsLike', 'windSpeed', 'windGust', 'precipitation', 'rain1h', 'visibility',
  'waveHeight', 'wavePeriod', 'wavePeakPeriod', 'currentDrift', 'seaLevel',
]

/**
 * The weather a fraction `f` of the way from one forecast hour (or, at one time, route point) to the next (0.18.1, owner's decision: the charts
 * moved in steps where the nearest hour changed between two points). Amounts linearly, directions the short way
 * round; the sky (condition, description, icon) and `ts` are the nearer hour's. Where one hour lacks a value, the
 * nearer hour's. With `around`, the hours before `a` and after `b` (null: none), the amounts follow a curve through the
 * hours instead of a straight line (2026-12-26, owner's decision: the charts had a corner at every full hour); it stays
 * between the two hours' values, so no peak is invented. Pure.
 */
export function between(
  a: RouteWeatherValuesDto,
  b: RouteWeatherValuesDto,
  f: number,
  around?: [RouteWeatherValuesDto | null, RouteWeatherValuesDto | null],
): RouteWeatherValuesDto {
  const near = f < 0.5 ? a : b
  const out: RouteWeatherValuesDto = { ...near }
  for (const k of [...LINEAR, ...ANGLES]) {
    const [x, y] = [a[k] as number | null, b[k] as number | null]
    if (x === null || y === null) continue
    let v: number
    if (ANGLES.has(k)) {
      const d = ((((y - x) % TAU) + 3 * Math.PI) % TAU) - Math.PI
      v = (((x + f * d) % TAU) + TAU) % TAU
    } else if (around) v = curve((around[0]?.[k] ?? null) as number | null, x, y, (around[1]?.[k] ?? null) as number | null, f)
    else v = x + f * (y - x)
    ;(out as unknown as Record<string, number>)[k] = v
  }
  return out
}
const TAU = 2 * Math.PI

/**
 * Between `x` and `y`, a fraction `f` of the way, on a monotone cubic through evenly spaced values (Fritsch–Carlson, as
 * the web app's charts draw); `before` and `after` are the values next to them, null: none.
 */
function curve(before: number | null, x: number, y: number, after: number | null, f: number): number {
  const d = y - x
  // the slope at a value: flat at a high or a low, else the harmonic mean of the slopes either side
  const slope = (other: number | null) => (other === null ? d : other * d <= 0 ? 0 : (2 * other * d) / (other + d))
  const [m0, m1] = [slope(before === null ? null : x - before), slope(after === null ? null : after - y)]
  const [f2, f3] = [f * f, f * f * f]
  const v = x + d * (3 * f2 - 2 * f3) + m0 * (f3 - 2 * f2 + f) + m1 * (f3 - f2)
  return Math.min(Math.max(x, y), Math.max(Math.min(x, y), v)) // rounding never past the hours' values
}

/** High and low water around `at` (ms) in a point's hours; see HarbourTideDto. Pure. */
export function harbourTide(times: Date[], hours: Array<Pick<ForecastHour, 'seaLevel'> | null> | undefined, at: number): HarbourTideDto | null {
  if (!hours) return null
  const span = TIDE_WINDOW_HOURS * HOUR
  const series = times.flatMap((t, k) => {
    const v = hours[k]?.seaLevel
    return v != null && Math.abs(t.getTime() - at) <= span ? [{ t: t.getTime(), v }] : []
  })
  if (!isTidal(series)) return null
  const turns = tideTurns(series)
  return { before: turns.findLast((x) => Date.parse(x.ts) <= at) ?? null, after: turns.find((x) => Date.parse(x.ts) > at) ?? null }
}

/** The index of the series hour nearest `at`; -1 outside the series (more than half an hour off its ends). */
function hourIndex(times: Date[], at: number): number {
  if (!times.length) return -1
  const i = Math.round((at - times[0]!.getTime()) / HOUR)
  return i >= 0 && i < times.length ? i : -1
}

/**
 * When the boat passes each point and the forecast there then (between two hours); and hourly samples from
 * MARGIN_HOURS before departure to AFTER_HOURS after arrival (within the forecast) at the expected position.
 * Pure. `series.points` in the order of `points` (start to end, as `routePoints` gives them).
 */
export function passage(points: RoutePoint[], series: ForecastSeries, opts: PassageOptions): Passage {
  const length = points.at(-1)?.along ?? 0
  const from = Math.min(Math.max(0, opts.from ?? 0), length)
  // in the direction sailed: distance from the departure, and the direction sailed
  const sailed = points
    .map((p, i) => ({
      p,
      i,
      along: (opts.reverse ? length - p.along : p.along) - from,
      direction: opts.reverse ? (p.bearing + Math.PI) % (2 * Math.PI) : p.bearing,
    }))
    .filter((x) => x.along >= -1e-6)
    .sort((a, b) => a.along - b.along)
  // under way: the boat between two forecast points, with the nearer one's forecast
  const next = sailed[0]
  if (from > 0 && next && next.along > 1) {
    const behind = points.length && (opts.reverse ? points.find((p) => p.along > length - from) : points.findLast((p) => p.along < from))
    if (behind) {
      const back = (opts.reverse ? length - behind.along : behind.along) - from // < 0
      const f = -back / (next.along - back)
      const p = { ...next.p, lat: behind.lat + f * (next.p.lat - behind.lat), lon: lonBetween(behind.lon, next.p.lon, f) }
      sailed.unshift({ p, i: f < 0.5 ? points.indexOf(behind) : next.i, along: 0, direction: next.direction })
    }
  }
  const depart = opts.depart.getTime()
  const distance = length - from
  const pace = (opts.clock ?? plainClock(distance, opts.speed)).leave(depart)
  const arrive = depart + pace.seconds * 1000
  // the weather at point i at a time: between the two forecast hours around it (0.18.1), the nearest hour at the
  // forecast's edges (half an hour either side) or where the other is missing
  const weatherAt = (i: number, at: number): RouteWeatherValuesDto | null => {
    const k = hourIndex(series.times, at)
    if (k < 0) return null
    const hours = series.points[i]
    const near = hours?.[k]
    if (!near) return null
    const lo = Math.floor((at - series.times[0]!.getTime()) / HOUR)
    const [a, b] = [hours[lo], hours[lo + 1]]
    if (lo < 0 || !a || !b) return valuesDto(near)
    const [before, after] = [hours[lo - 1], hours[lo + 2]]
    return between(valuesDto(a), valuesDto(b), (at - series.times[lo]!.getTime()) / HOUR, [before ? valuesDto(before) : null, after ? valuesDto(after) : null])
  }

  const passing = sailed.map(({ p, i, along, direction }) => {
    const ts = depart + pace.at(along) * 1000
    const weather = weatherAt(i, ts)
    return {
      along: Math.max(0, along),
      position: { latitude: p.lat, longitude: p.lon },
      ts: new Date(ts).toISOString(),
      direction,
      weather,
    }
  })
  const end = passing.at(-1)
  const { rating, levels } = rate(
    passing.map((x) => ({ ts: x.ts, along: x.along, course: x.direction, weather: x.weather })),
    // closed on the way (0.37): it doesn't arrive then, so nothing about the light there
    closedAt(pace) ? undefined : end && { ts: new Date(arrive).toISOString(), along: distance, ...end.position },
    pace.against && {
      from: new Date(depart + pace.at(pace.against.from) * 1000).toISOString(),
      to: new Date(depart + pace.at(pace.against.to) * 1000).toISOString(),
      fromAlong: pace.against.from,
      toAlong: pace.against.to,
    },
  )
  const rows: RouteWeatherPointDto[] = passing.map((x, k) => ({ ...x, level: levels[k] ?? null }))

  // hourly samples (and the departure and arrival): the position by distance sailed, the weather between the
  // two points around it (2026-12-26, owner's decision: the nearest point's made the charts jump at the full hours)
  const timeline: RouteWeatherSampleDto[] = []
  if (opts.rateOnly) return { arrive: new Date(arrive), distance, points: rows, timeline, harbourTides: { departure: null, arrival: null }, rating, pace }
  const first = series.times[0]?.getTime()
  const last = series.times.at(-1)?.getTime()
  if (first !== undefined && last !== undefined && sailed.length) {
    // under way (`from`) there are no hours before: the boat was elsewhere then
    const startHour = Math.max(first, from > 0 ? Math.ceil(depart / HOUR) * HOUR : Math.floor((depart - MARGIN_HOURS * HOUR) / HOUR) * HOUR)
    const endHour = Math.min(last, Math.ceil((arrive + AFTER_HOURS * HOUR) / HOUR) * HOUR)
    // full hours, and the departure and arrival themselves (0.17, owner's wish: the charts' lines, the wind angle's
    // too, reach exactly to them), each within the forecast
    const times: number[] = []
    for (let t = startHour; t <= endHour; t += HOUR) times.push(t)
    for (const t of [depart, arrive]) if (t >= first && t <= last && !times.includes(t)) times.push(t)
    // and under way each point's passing time, with that point's weather (0.18.1, owner's report: the charts' hours
    // fell either side of a short stretch, the narrows' 2.2 kn current, that the tiles and the alerts showed)
    for (const x of passing) {
      const t = Date.parse(x.ts)
      if (x.weather && t > depart && t < arrive - 1 && t >= first && t <= last && !times.includes(t)) times.push(t)
    }
    // and where it waits at a lock or bridge the time it gets there and goes on
    for (const s of pace.stops) {
      const there = depart + pace.at(s.along) * 1000
      for (const t of [there, there + (s.wait + s.seconds) * 1000]) if (t > depart && t < arrive - 1 && t >= first && t <= last && !times.some((x) => Math.abs(x - t) < 1000)) times.push(t)
    }
    times.sort((x, y) => x - y)
    for (const t of times) {
      const phase = t < depart ? 'before' : t > arrive ? 'after' : 'passage'
      const along = phase === 'before' ? 0 : phase === 'after' ? distance : pace.alongAt((t - depart) / 1000)
      // the stretch between two points the boat is on (a passing time's own point exactly)
      let j = sailed.findIndex((x) => x.along >= along - 0.01) // the ISO time drops a fraction of a ms
      if (j < 0) j = sailed.length - 1
      const b = sailed[j]!
      const a = sailed[Math.max(0, j - 1)]!
      const f = b.along > a.along ? Math.min(1, Math.max(0, (along - a.along) / (b.along - a.along))) : 0
      // a passing time's own point exactly (the ISO time drops a fraction of a ms)
      const share = b.along - along < 0.05 ? 1 : f
      const [wa, wb] = [weatherAt(a.i, t), weatherAt(b.i, t)]
      const weather = share === 1 ? wb : share === 0 ? wa : wa && wb ? between(wa, wb, share) : share < 0.5 ? wa : wb
      timeline.push({
        ts: new Date(t).toISOString(),
        phase,
        along,
        position: { latitude: a.p.lat + f * (b.p.lat - a.p.lat), longitude: a.p.lon + f * (b.p.lon - a.p.lon) },
        direction: (j === 0 ? sailed[Math.min(1, sailed.length - 1)]! : b).direction,
        weather,
        })
    }
  }
  const setOut = sailed[0]
  const landfall = sailed.at(-1)
  const harbourTides = {
    departure: setOut ? harbourTide(series.times, series.points[setOut.i], depart) : null,
    arrival: landfall ? harbourTide(series.times, series.points[landfall.i], arrive) : null,
  }
  return { arrive: new Date(arrive), distance, points: rows, timeline, harbourTides, rating, pace }
}

/** The forecast for a route's points, kept for an hour (Open-Meteo's models change hourly). */
export const ROUTE_FORECAST_TTL = HOUR
const MAX_ENTRIES = 100

export interface RouteForecast {
  points: RoutePoint[]
  series: ForecastSeries
  source: WeatherSource
}

/**
 * Forecasts along routes by their points, cached per hour; both directions and every departure and speed use
 * the same answer, so a look with other choices costs no call. Requests for the same points while one is under
 * way share it. Failures are not cached.
 */
export class RouteForecasts {
  readonly #service: Pick<WeatherService, 'series' | 'source'>
  readonly #now: () => number
  readonly #cache = new Map<string, { at: number; value: Promise<RouteForecast> }>()

  constructor(service: Pick<WeatherService, 'series' | 'source'>, now: () => number = Date.now) {
    this.#service = service
    this.#now = now
  }

  /** Better currents have arrived (currents/): worked out anew when asked again. */
  forget(): void {
    this.#cache.clear()
  }

  forecast(points: RoutePoint[]): Promise<RouteForecast> {
    const k = createHash('sha256')
      .update(points.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';'))
      .digest('base64url')
    const now = this.#now()
    const hit = this.#cache.get(k)
    // a new full hour = the next forecast hour; the old answer would start an hour back
    if (hit && now - hit.at < ROUTE_FORECAST_TTL && Math.floor(hit.at / HOUR) === Math.floor(now / HOUR)) return hit.value
    const value = this.#service.series(points, SERIES_HOURS).then((series) => ({ points, series, source: this.#service.source }))
    this.#cache.delete(k)
    this.#cache.set(k, { at: now, value })
    value.catch(() => {
      if (this.#cache.get(k)?.value === value) this.#cache.delete(k)
    })
    while (this.#cache.size > MAX_ENTRIES) this.#cache.delete(this.#cache.keys().next().value!)
    return value
  }
}
