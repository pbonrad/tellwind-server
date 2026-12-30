import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getUserBoat } from '../api/queries.ts'
import { currentUser, requireUser } from '../auth/routes.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { TidalAtlas } from './atlas.ts'
import type { TidalConstants } from './constants.ts'
import type { CurrentForecast } from './forecast.ts'
import { SQUARE, type Flow } from './grid.ts'

/**
 * The current arrows on the map (owner's decisions 2026-12-27, after Navionics): where to draw them and how the water flows there over
 * a day, so that the web app turns and fills them for any moment without asking again. Only where Rijkswaterstaat's or BSH's model
 * reaches: by its forecast, for the other hours by the tide alone where there are constants (constants.ts, bight.ts); and by the tide alone where SHOM's atlas reaches (atlas.ts). Never for navigation.
 */
export interface Area {
  west: number
  south: number
  east: number
  north: number
}
export interface Span {
  /** ms */
  from: number
  to: number
}
export interface CurrentMapSource {
  /** Places for arrows, the strongest of every part of a square (`parts` × `parts`); `pending`: more is being fetched. */
  places(area: Area, parts: number): Promise<{ places: { lat: number; lon: number }[]; pending: boolean }>
  /** m/s at each time, null where not known; the hours the forecast covers (null: none, the tide alone). */
  flows(lat: number, lon: number, times: number[]): Promise<{ flows: (Flow | null)[]; forecast: Span | null }>
}

/** The forecast, then the tide alone. */
export function currentMap(forecast: Pick<CurrentForecast, 'at' | 'span' | 'places'>, constants: Pick<TidalConstants, 'at'>, atlas?: Pick<TidalAtlas, 'at' | 'places'>): CurrentMapSource {
  return {
    places: async (area, parts) => {
      const { places, pending } = await forecast.places(area, parts)
      // where the two meet, none of the atlas's right beside one of the forecast's
      const [w, h] = [(SQUARE.lon / parts) * 0.75, (SQUARE.lat / parts) * 0.75]
      const more = (atlas?.places(area, parts) ?? []).filter((a) => !places.some((p) => Math.abs(p.lon - a.lon) < w && Math.abs(p.lat - a.lat) < h))
      return { places: [...places, ...more], pending }
    },
    flows: async (lat, lon, times) => {
      // waits for the day's high waters: a few small answers, then kept; none when they cannot be had
      const byAtlas = async (at: number[]) => {
        const flows = await atlas?.at(lat, lon, at, true).catch(() => null)
        return Array.isArray(flows) ? flows : null
      }
      const [ours, span] = await Promise.all([forecast.at(lat, lon, times, true), forecast.span(lat, lon)])
      if (ours === 'dry' || !ours) return { flows: (await byAtlas(times)) ?? times.map(() => null), forecast: null }
      const open = times.filter((_, i) => !ours[i])
      const known = open.length ? await constants.at(lat, lon, open) : null
      const tide = open.length && !Array.isArray(known) ? await byAtlas(open) : known
      const later = new Map(Array.isArray(tide) ? open.map((t, i) => [t, tide[i]!]) : [])
      return { flows: ours.map((f, i) => f ?? later.get(times[i]!) ?? null), forecast: span }
    },
  }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** From this zoom on: a day's sail on a phone. */
export const ARROWS_MIN_ZOOM = 8
const MOST_PARTS = 16
/** The largest area (°) up to zoom 9.5, half of it a zoom further in and so on. */
const MAX_LON = 6
const MAX_LAT = 4
/** No arrows where the current stays weaker all day (m/s): 0.5 kn. */
export const LEAST = 0.5 * (1852 / 3600)
const MOST = 300
/** Hours before and after the day: the tide's strongest current may lie there. */
const MARGIN = 7 * HOUR
/** As for the tide gauges. */
const DAYS_BACK = 3
const DAYS_AHEAD = 62
/** Places read at once: each may unpack a square. */
const AT_ONCE = 8

const round = (v: number) => Math.round(v * 100) / 100

export async function placeOver(source: CurrentMapSource, lat: number, lon: number, day: Span, step: number) {
  const start = Math.floor((day.from - MARGIN) / step) * step
  const times = Array.from({ length: Math.ceil((day.to + MARGIN - start) / step) + 1 }, (_, i) => start + i * step)
  const { flows, forecast } = await source.flows(lat, lon, times)
  const strongest = Math.max(0, ...flows.map((f, i) => (f && times[i]! >= day.from && times[i]! <= day.to ? Math.hypot(...f) : 0)))
  return {
    start,
    strongest,
    place: {
      position: { latitude: lat, longitude: lon },
      east: flows.map((f) => f && round(f[0])),
      north: flows.map((f) => f && round(f[1])),
      forecast: forecast && { from: new Date(forecast.from).toISOString(), to: new Date(forecast.to).toISOString() },
    },
  }
}

export async function arrowsOnMap(source: CurrentMapSource, area: Area, parts: number, day: Span) {
  const { places, pending } = await source.places(area, parts)
  const all: Awaited<ReturnType<typeof placeOver>>[] = []
  for (let i = 0; i < places.length; i += AT_ONCE) all.push(...(await Promise.all(places.slice(i, i + AT_ONCE).map((p) => placeOver(source, p.lat, p.lon, day, HOUR)))))
  const shown = all.filter((p) => p.strongest >= LEAST).sort((a, b) => b.strongest - a.strongest).slice(0, MOST)
  return { start: new Date(Math.floor((day.from - MARGIN) / HOUR) * HOUR).toISOString(), stepSeconds: HOUR / 1000, pending, places: shown.map((p) => p.place) }
}

export async function currentMapRoutes(app: FastifyInstance, opts: { pool: Pool; source?: CurrentMapSource }): Promise<void> {
  const { pool, source } = opts
  const auth = { onRequest: requireUser(pool) }
  const areas = new RateLimiter(120)
  const days = new RateLimiter(60)
  type Query = Record<string, string | undefined>

  const allowed = async (req: FastifyRequest, limiter: RateLimiter) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Boat not found')
    const wait = limiter.hit(currentUser(req).id)
    if (wait !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(wait) })
  }
  const dayOf = (q: Query): Span => {
    const [from, to] = [q.from, q.to].map((v) => (v ? Date.parse(v) : NaN)) as [number, number]
    const now = Date.now()
    // a day, also the one an hour longer
    if (!(from > now - DAYS_BACK * DAY && to < now + DAYS_AHEAD * DAY && to > from && to - from <= 26 * HOUR)) {
      throw new HttpError(400, 'bad_request', `from and to must be at most 26 hours apart, from ${DAYS_BACK} days ago to ${DAYS_AHEAD} days ahead`)
    }
    return { from, to }
  }
  const side = (v: string | undefined) => (v ? Number(v) : NaN)

  app.get('/api/v1/boats/:boatId/currents', auth, async (req) => {
    await allowed(req, areas)
    const q = req.query as Query
    const area: Area = { west: side(q.west), south: side(q.south), east: side(q.east), north: side(q.north) }
    const fits = area.west >= -180 && area.east <= 180 && area.south >= -90 && area.north <= 90 && area.east > area.west && area.north > area.south
    const zoom = side(q.zoom)
    if (!(zoom >= ARROWS_MIN_ZOOM && zoom <= 24)) throw new HttpError(400, 'bad_request', `zoom must be from ${ARROWS_MIN_ZOOM} to 24`)
    // a part is 50 to 100 px wide: more places than fit, so that another steps in where something is in the way
    const scale = 2 ** Math.max(0, Math.round(zoom - 9))
    const parts = Math.min(MOST_PARTS, 2 * scale)
    const [lon, lat] = [MAX_LON / Math.min(scale, MOST_PARTS), MAX_LAT / Math.min(scale, MOST_PARTS)]
    if (!fits || area.east - area.west > lon + 1e-6 || area.north - area.south > lat + 1e-6) {
      throw new HttpError(400, 'bad_request', `west, south, east and north must describe an area of at most ${lon}° × ${lat}° at this zoom`)
    }
    const day = dayOf(q)
    return arrowsOnMap(source ?? NONE, area, parts, day)
  })

  app.get('/api/v1/boats/:boatId/currents/place', auth, async (req) => {
    await allowed(req, days)
    const q = req.query as Query
    const [lat, lon] = [side(q.lat), side(q.lon)]
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new HttpError(400, 'bad_request', 'lat and lon required')
    const { start, place } = await placeOver(source ?? NONE, lat, lon, dayOf(q), 10 * MINUTE)
    return { start: new Date(start).toISOString(), stepSeconds: 600, place }
  })
}

const NONE: CurrentMapSource = {
  places: async () => ({ places: [], pending: false }),
  flows: async (_lat, _lon, times) => ({ flows: times.map(() => null), forecast: null }),
}
