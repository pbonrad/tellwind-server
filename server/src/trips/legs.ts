import { finishedBefore } from '../api/queries.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { directed, ROUTE_COLUMNS, type RouteRow } from '../planned/line.ts'
import { arrivalRadius, locate, NEAR_ROUTE } from '../planned/progress.ts'
import { stopsOf } from '../planned/stops.ts'
import { onTheWay, type BoatSize } from '../seamap/on-the-way.ts'
import { haversine } from '../tracks/geo.ts'
import type { Place } from '../tracks/geocode.ts'

/**
 * A trip's legs (owner's decisions 2026-12-23): planned routes in the order to be sailed, each in one direction, without
 * days. What was sailed is worked out from the trip's tracks each time, so merged, deleted and late tracks are always right.
 */
export interface LegInput {
  routeId: string
  reverse: boolean
}

/** sailed: tracks of the trip went from its start to its end; underway: the boat is sailing it now; next: the first one after those sailed; skipped: not sailed, but a later one was or is being, or the trip is over. */
export type LegState = 'sailed' | 'skipped' | 'underway' | 'next' | 'open'

interface Position {
  latitude: number
  longitude: number
}

export interface LegEnd {
  place: Place | null
  position: Position
  home: boolean
}

export interface TripLegDto extends LegInput {
  from: LegEnd
  to: LegEnd
  distance: number
  /** The time its locks and opening bridges take (s, planned/stops.ts); 0 while not known, and where nobody asked (`legsOf`). */
  stopSeconds: number
  /** In the direction sailed. */
  geometry: { type: 'LineString'; coordinates: number[][] }
  /** It starts elsewhere than the leg before ended. */
  gap: boolean
  state: LegState
  /** The tracks that sailed it, oldest first, and when they left. */
  trackIds: string[]
  sailedAt: string | null
}

/** A trip's plan in the trip list. */
export interface TripPlanDto {
  legs: number
  sailed: number
  distance: number
  sailedDistance: number
  startPlace: Place | null
  endPlace: Place | null
  routeIds: string[]
  geometry: { type: 'MultiLineString'; coordinates: number[][][] }
}

/** What a share link shows of the plan, where it allows it: neither the routes nor the boat's tracks behind the legs. */
export type SharedLegDto = Omit<TripLegDto, 'routeId' | 'reverse' | 'stopSeconds' | 'trackIds' | 'sailedAt'>

export interface LegTrack {
  id: string
  start: Position
  end: Position
  startTs: Date
  distance: number
}

type LegLine = Pick<TripLegDto, 'from' | 'to' | 'distance'>

const metres = (a: Position, b: Position) => haversine({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude })

/**
 * Which tracks (oldest first) sailed which leg: one, or several in a row (locks, a night at anchor), from its start to
 * its end. In the legs' order, so that as many legs as possible count, then with as few tracks as possible; a track
 * counts for one leg. Per leg the tracks' indexes, null when not sailed.
 */
export function matchLegs(legs: LegLine[], tracks: LegTrack[]): Array<{ first: number; last: number } | null> {
  const runs = legs.map((leg) => {
    const radius = arrivalRadius(leg.distance)
    const leaves = tracks.map((t) => metres(t.start, leg.from.position) <= radius)
    // a round trip starts where it ends: changing the berth there does not sail it
    const least = metres(leg.from.position, leg.to.position) <= 2 * radius ? leg.distance / 2 : 0
    const out: Array<{ first: number; last: number }> = []
    tracks.forEach((t, last) => {
      if (metres(t.end, leg.to.position) > radius) return
      let sailed = 0
      for (let first = last; first >= 0; first--) {
        sailed += tracks[first]!.distance
        // the last time it left: what came before (out and back again) is not part of the leg
        if (leaves[first] && sailed >= least) return void out.push({ first, last })
      }
    })
    return out
  })
  // best[k][t]: the best score of legs k… with tracks t…
  const LEG = 1e6
  const best = Array.from({ length: legs.length + 1 }, () => new Float64Array(tracks.length + 1))
  const pick = legs.map(() => new Array<{ first: number; last: number } | null>(tracks.length + 1).fill(null))
  for (let k = legs.length - 1; k >= 0; k--) {
    for (let t = tracks.length; t >= 0; t--) {
      let score = best[k + 1]![t]!
      let taken: { first: number; last: number } | null = null
      for (const run of runs[k]!) {
        if (run.first < t) continue
        const s = LEG - (run.last - run.first) + best[k + 1]![run.last + 1]!
        // as good: the earlier leg, and its earliest run
        if (s > score || (s === score && !taken)) [score, taken] = [s, run]
      }
      best[k]![t] = score
      pick[k]![t] = taken
    }
  }
  let t = 0
  return legs.map((_, k) => {
    const run = pick[k]![t]!
    if (run) t = run.last + 1
    return run
  })
}

/**
 * The leg the boat is sailing (owner's wish 2026-12-23), by index, or -1. `tracks`: the trip's tracks since the last leg
 * sailed (`after`, -1 for none), oldest first, the one under way last. One of them must have left from the leg's start,
 * as for a leg to count as sailed, and the boat must be near its line. A destination decides: only a leg that ends there,
 * also a later one than the next. Without one it is the next leg.
 */
export function legUnderway(legs: Array<LegLine & Pick<TripLegDto, 'geometry'>>, after: number, tracks: Array<Pick<LegTrack, 'start' | 'end'>>, bound: Position | null): number {
  const boat = tracks.at(-1)?.end
  if (!boat) return -1
  return legs.findIndex((leg, i) => {
    if (i <= after || (!bound && i > after + 1)) return false
    const radius = arrivalRadius(leg.distance)
    return (
      (!bound || metres(bound, leg.to.position) <= radius) &&
      tracks.some((t) => metres(t.start, leg.from.position) <= radius) &&
      locate(leg.geometry.coordinates, { lat: boat.latitude, lon: boat.longitude }, 0).offset <= NEAR_ROUTE
    )
  })
}

/** Where the boat is bound for: its open destination. */
async function boundFor(pool: Pool, boatId: string): Promise<Position | null> {
  const { rows } = await pool.query<{ lat: number; lon: number }>(
    `SELECT ST_Y(p) AS lat, ST_X(p) AS lon FROM (
       SELECT (CASE WHEN d.reverse THEN r.start_position ELSE r.end_position END)::geometry AS p
         FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id WHERE d.boat_id = $1 AND d.ended_at IS NULL) x`,
    [boatId],
  )
  return rows[0] ? { latitude: rows[0].lat, longitude: rows[0].lon } : null
}

/**
 * The legs of these trips of one boat, by trip id; trips without legs are missing. `boat`: with the time their locks and
 * bridges take for it (the trip's own page only; no current, as a leg has no departure: owner's decision 2026-12-27).
 */
export async function legsOf(
  pool: Pool,
  boatId: string,
  trips: Array<{ id: string; start_ts: Date; end_ts: Date }>,
  now = new Date(),
  boat?: BoatSize,
): Promise<Map<string, TripLegDto[]>> {
  const out = new Map<string, TripLegDto[]>()
  if (!trips.length) return out
  const { rows } = await pool.query<RouteRow & { trip_id: string; reverse: boolean }>(
    `SELECT ${ROUTE_COLUMNS}, l.trip_id::text, l.reverse
       FROM trip_legs l JOIN planned_routes r ON r.id = l.route_id JOIN boats b ON b.id = l.boat_id
      WHERE l.boat_id = $1 AND l.trip_id = ANY($2::bigint[]) ORDER BY l.trip_id, l.position`,
    [boatId, trips.map((t) => t.id)],
  )
  const planned = new Map<string, typeof rows>()
  for (const r of rows) planned.set(r.trip_id, [...(planned.get(r.trip_id) ?? []), r])
  const stopSeconds = new Map<string, number>()
  if (boat) {
    for (const r of new Map(rows.map((x) => [x.id, x])).values()) {
      stopSeconds.set(r.id, stopsOf(await onTheWay(pool, r.id, boat), r.distance_m, { reverse: false }).reduce((sum, s) => sum + s.seconds, 0))
    }
  }
  for (const trip of trips) {
    const own = planned.get(trip.id)
    if (!own) continue
    const legs = own.map((r) => {
      const { line, from, to } = directed(r, r.reverse)
      return { routeId: r.id, reverse: r.reverse, from, to, distance: r.distance_m, stopSeconds: stopSeconds.get(r.id) ?? 0, geometry: { type: 'LineString' as const, coordinates: line } }
    })
    const all = trip.start_ts > now ? [] : await tripTracks(pool, boatId, trip.start_ts, trip.end_ts, now)
    const tracks = all.filter((t) => t.finished)
    const matched = matchLegs(legs, tracks)
    const lastSailed = matched.findLastIndex((m) => m !== null)
    const over = trip.end_ts < now
    const sailing = !over && all.at(-1)?.finished === false
    const underway = sailing ? legUnderway(legs, lastSailed, all.slice((matched[lastSailed]?.last ?? -1) + 1), await boundFor(pool, boatId)) : -1
    out.set(
      trip.id,
      legs.map((leg, i) => {
        const run = matched[i]
        const before = legs[i - 1]
        return {
          ...leg,
          gap: !!before && metres(before.to.position, leg.from.position) > Math.max(arrivalRadius(before.distance), arrivalRadius(leg.distance)),
          state: run ? 'sailed' : i === underway ? 'underway' : over || i < Math.max(lastSailed, underway) ? 'skipped' : underway >= 0 ? 'open' : i === lastSailed + 1 ? 'next' : 'open',
          trackIds: run ? tracks.slice(run.first, run.last + 1).map((t) => t.id) : [],
          sailedAt: run ? tracks[run.first]!.startTs.toISOString() : null,
        }
      }),
    )
  }
  return out
}

/** The trip's tracks, as light as matching needs them; only the last one can be unfinished. */
async function tripTracks(pool: Pool, boatId: string, from: Date, to: Date, now: Date): Promise<Array<LegTrack & { finished: boolean }>> {
  const { rows } = await pool.query<{ finished: boolean; id: string; start_ts: Date; distance_m: number; slat: number; slon: number; elat: number; elon: number }>(
    `SELECT (ended OR end_ts < $4) AS finished, id::text, start_ts, distance_m, ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon,
            ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon
       FROM tracks WHERE boat_id = $1 AND start_ts >= $2 AND end_ts <= $3 ORDER BY start_ts`,
    [boatId, from, to, finishedBefore(now)],
  )
  return rows.map((r) => ({
    finished: r.finished,
    id: r.id,
    start: { latitude: r.slat, longitude: r.slon },
    end: { latitude: r.elat, longitude: r.elon },
    startTs: r.start_ts,
    distance: r.distance_m,
  }))
}

export function planOf(legs: TripLegDto[] | undefined): TripPlanDto | null {
  if (!legs?.length) return null
  const sailed = legs.filter((l) => l.state === 'sailed')
  const sum = (list: TripLegDto[]) => list.reduce((s, l) => s + l.distance, 0)
  return {
    legs: legs.length,
    sailed: sailed.length,
    distance: sum(legs),
    sailedDistance: sum(sailed),
    startPlace: legs[0]!.from.place,
    endPlace: legs.at(-1)!.to.place,
    routeIds: [...new Set(legs.map((l) => l.routeId))],
    geometry: { type: 'MultiLineString', coordinates: legs.map((l) => l.geometry.coordinates) },
  }
}

export const sharedLeg = ({ from, to, distance, geometry, gap, state }: TripLegDto): SharedLegDto => ({ from, to, distance, geometry, gap, state })

/** Replaces a trip's legs. Returns false if the boat has no such trip; 422 for a route it does not have. */
export async function setLegs(pool: Pool, boatId: string, tripId: string, legs: LegInput[]): Promise<boolean> {
  if (!/^\d{1,18}$/.test(tripId)) return false
  const unknown = () => new HttpError(422, 'invalid', 'Unknown route')
  if (legs.some((l) => !/^\d{1,18}$/.test(l.routeId))) throw unknown()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // the lock: two saves at once don't mix their lists
    const trip = await client.query('SELECT 1 FROM trips WHERE boat_id = $1 AND id = $2 FOR UPDATE', [boatId, tripId])
    if (!trip.rowCount) {
      await client.query('ROLLBACK')
      return false
    }
    await client.query('DELETE FROM trip_legs WHERE trip_id = $1', [tripId])
    const { rowCount } = await client.query(
      `INSERT INTO trip_legs (boat_id, trip_id, position, route_id, reverse)
       SELECT $1, $2, l.n, r.id, l.reverse
         FROM unnest($3::bigint[], $4::boolean[]) WITH ORDINALITY AS l(route_id, reverse, n)
         JOIN planned_routes r ON r.id = l.route_id AND r.boat_id = $1`,
      [boatId, tripId, legs.map((l) => l.routeId), legs.map((l) => l.reverse)],
    )
    if (rowCount !== legs.length) throw unknown()
    // one made under way would go by itself, and the leg with it
    await client.query('UPDATE planned_routes SET temporary = false WHERE boat_id = $1 AND id = ANY($2::bigint[]) AND temporary', [boatId, legs.map((l) => l.routeId)])
    await client.query('UPDATE trips SET updated_at = now() WHERE id = $1', [tripId])
    await client.query('COMMIT')
    return true
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/** How long before a trip starts its next leg is suggested and its weather shown: as far as the forecast reaches. */
export const SUGGEST_BEFORE_MS = 7 * 86_400_000

/** The next leg, or the one being sailed, of every trip that is on or about to start, the one starting first first. */
export async function nextLegs(pool: Pool, boatId: string, now = new Date()): Promise<Array<LegInput & { title: string }>> {
  const { rows } = await pool.query<{ id: string; title: string; start_ts: Date; end_ts: Date }>(
    `SELECT id::text, title, start_ts, end_ts FROM trips t
      WHERE boat_id = $1 AND start_ts <= $2 AND end_ts >= $3 AND EXISTS (SELECT 1 FROM trip_legs l WHERE l.trip_id = t.id) ORDER BY start_ts, id`,
    [boatId, new Date(now.getTime() + SUGGEST_BEFORE_MS), now],
  )
  const legs = await legsOf(pool, boatId, rows, now)
  return rows.flatMap((trip) => {
    const next = legs.get(trip.id)?.find((l) => l.state === 'next' || l.state === 'underway')
    return next ? [{ routeId: next.routeId, reverse: next.reverse, title: trip.title }] : []
  })
}
