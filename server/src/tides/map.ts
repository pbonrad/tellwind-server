import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getUserBoat } from '../api/queries.ts'
import { currentUser, requireUser } from '../auth/routes.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { haversine } from '../tracks/geo.ts'
import { RateLimiter } from '../rate-limit.ts'
import { correctionFor, lowWaterAt } from '../seascape/datum.ts'
import { tideTurns, type SeaLevelAt, type TideTurn } from '../weather/tide.ts'
import { TIDAL_M, type Box, type Gauge } from './gauges.ts'

/**
 * The tide gauges on the map (0.36.0, owner's decisions 2026-12-25): a symbol per gauge where there is a tide, and a day's curve
 * of one. Heights are above the lowest tide, taken from mean sea level by what the depths along routes are corrected by
 * (`correctionFor`), so that height and depth add up; the gauge's own lowest tide may lie 0.2 m off. The symbols go by the tide
 * alone, the curve has the wind's part too (which costs a forecast per place). Never for navigation.
 */
export interface TideMapSource {
  gauges: {
    within(box: Box): Promise<Gauge[]>
    levels(gauge: string, times: number[]): Promise<number[]>
  }
  /** What the wind adds to the tide at a place (m), null where its forecast doesn't reach. */
  wind?: (lat: number, lon: number, times: number[]) => Promise<(number | null)[]>
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const STEP = 10 * MINUTE
/** The largest area asked for at once (°): more would be too many gauges to see. */
const MAX_LON = 6
const MAX_LAT = 4
const MOST = 60
/** Two entries for one harbour, from two sources. */
const SAME_M = 3_000
const SAME_SPOT_M = 300
/** The next turn is hardly further away, also where there is one tide a day. */
const AHEAD = 26 * HOUR
/** A rise or fall smaller than this (m) between two turns is none: the wind's hours leave small kinks. */
const LEAST = 0.05
/** Days before and after today that can be asked for: predictions are kept for good. */
const DAYS_BACK = 3
const DAYS_AHEAD = 62

const lowestAt = (g: Gauge) => {
  const c = correctionFor(lowWaterAt(g.lat, g.lon), false)
  return c ? c.cm / 100 : g.range / 2
}
const round = (v: number) => Math.round(v * 100) / 100

/** Turns without the small ones: two neighbours nearly alike are left out together. */
export function clearTurns(turns: TideTurn[]): TideTurn[] {
  const out: TideTurn[] = []
  for (const turn of turns) {
    const last = out.at(-1)
    if (last && Math.abs(last.height - turn.height) < LEAST) out.pop()
    else out.push(turn)
  }
  return out
}

/** One entry per harbour. */
function once(gauges: Gauge[]): Gauge[] {
  const out: Gauge[] = []
  for (const g of gauges) if (!out.some((o) => haversine(o, g) < (o.name === g.name ? SAME_M : SAME_SPOT_M))) out.push(g)
  return out
}

export async function gaugesOnMap(source: TideMapSource, box: Box, at: number) {
  const middle = { lat: (box.south + box.north) / 2, lon: (box.west + box.east) / 2 }
  const tidal = (await source.gauges.within(box)).filter((g) => g.range >= TIDAL_M).sort((a, b) => a.id.localeCompare(b.id))
  const shown = once(tidal).sort((a, b) => haversine(a, middle) - haversine(b, middle)).slice(0, MOST)
  const answers = await Promise.allSettled(
    shown.map(async (g) => {
      const [now, soon] = await source.gauges.levels(g.id, [at, at + STEP])
      const full = (now! + lowestAt(g)) / g.range
      return {
        id: g.id,
        name: g.name,
        position: { latitude: g.lat, longitude: g.lon },
        level: round(Math.min(1, Math.max(0, full))),
        trend: soon! >= now! ? ('rising' as const) : ('falling' as const),
      }
    }),
  )
  const gauges = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []))
  const failed = answers.find((a) => a.status === 'rejected')
  if (failed && !gauges.length) throw failed.reason
  return { gauges }
}

/** A gauge's heights every 10 minutes from `from` to `to`, and the high and low waters until the next one after that. */
export async function gaugeCurve(source: TideMapSource, g: Gauge, from: number, to: number) {
  const first = Math.floor(from / STEP) * STEP - HOUR
  const times = Array.from({ length: Math.ceil((to + AHEAD - first) / STEP) + 1 }, (_, i) => first + i * STEP)
  const [tide, wind] = await Promise.all([source.gauges.levels(g.id, times), source.wind?.(g.lat, g.lon, times)])
  const low = lowestAt(g)
  const series: SeaLevelAt[] = times.map((t, i) => ({ t, v: tide[i]! + (wind?.[i] ?? 0) + low }))
  const day = series.filter((p) => p.t >= from - STEP && p.t <= to + STEP)
  return {
    id: g.id,
    name: g.name,
    position: { latitude: g.lat, longitude: g.lon },
    start: new Date(day[0]!.t).toISOString(),
    stepSeconds: STEP / 1000,
    heights: day.map((p) => round(p.v)),
    turns: clearTurns(tideTurns(series)).filter((x) => Date.parse(x.ts) >= from),
    wind: day.some((p) => wind?.[(p.t - first) / STEP] != null),
  }
}

export async function tideMapRoutes(app: FastifyInstance, opts: { pool: Pool; source?: TideMapSource }): Promise<void> {
  const { pool, source } = opts
  const auth = { onRequest: requireUser(pool) }
  // the areas come from memory once asked for, a curve may need a forecast; one doesn't use up the other's
  const areas = new RateLimiter(120)
  const curves = new RateLimiter(60)
  type Query = Record<string, string | undefined>

  const allowed = async (req: FastifyRequest, limiter: RateLimiter) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Boat not found')
    const wait = limiter.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
  }
  const timeOf = (value: string | undefined, name: string) => {
    const t = value ? Date.parse(value) : NaN
    if (!(t > Date.now() - DAYS_BACK * DAY && t < Date.now() + DAYS_AHEAD * DAY)) {
      throw new HttpError(400, 'bad_request', `${name} must be a time from ${DAYS_BACK} days ago to ${DAYS_AHEAD} days ahead`)
    }
    return t
  }
  const answer = async <T>(req: FastifyRequest, make: () => Promise<T>): Promise<T> => {
    try {
      return await make()
    } catch (err) {
      if (err instanceof HttpError) throw err
      req.log.warn({ err: { message: (err as Error).message } }, 'tide gauges failed')
      throw new HttpError(503, 'unavailable', 'The tide is not available', { 'Retry-After': '300' })
    }
  }

  app.get('/api/v1/boats/:boatId/tides', auth, async (req) => {
    await allowed(req, areas)
    const q = req.query as Query
    const side = (v: string | undefined) => (v ? Number(v) : NaN)
    const box: Box = { west: side(q.west), south: side(q.south), east: side(q.east), north: side(q.north) }
    const fits = box.west >= -180 && box.east <= 180 && box.south >= -90 && box.north <= 90 && box.east > box.west && box.north > box.south
    if (!fits || box.east - box.west > MAX_LON || box.north - box.south > MAX_LAT) {
      throw new HttpError(400, 'bad_request', `west, south, east and north must describe an area of at most ${MAX_LON}° × ${MAX_LAT}°`)
    }
    const at = q.at ? timeOf(q.at, 'at') : Date.now()
    if (!source) return { gauges: [] }
    return answer(req, () => gaugesOnMap(source, box, at))
  })

  app.get('/api/v1/boats/:boatId/tides/gauge', auth, async (req) => {
    await allowed(req, curves)
    const q = req.query as Query
    const [latitude, longitude] = [q.lat ? Number(q.lat) : NaN, q.lon ? Number(q.lon) : NaN]
    if (!q.id || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) throw new HttpError(400, 'bad_request', 'id, lat and lon of the gauge required')
    const [from, to] = [timeOf(q.from, 'from'), timeOf(q.to, 'to')]
    // a day, also the one an hour longer
    if (to <= from || to - from > 26 * HOUR) throw new HttpError(400, 'bad_request', 'to must be at most 26 hours after from')
    const gauge = source && (await answer(req, () => source.gauges.within({ west: longitude, east: longitude, south: latitude, north: latitude }))).find((g) => g.id === q.id)
    if (!source || !gauge || gauge.range < TIDAL_M) throw new HttpError(404, 'not_found', 'No such tide gauge')
    return answer(req, () => gaugeCurve(source, gauge, from, to))
  })
}
