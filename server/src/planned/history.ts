import type { Pool } from '../db.ts'
import { listTracksBetween, type TrackDto } from '../api/queries.ts'
import { arrivalRadius } from './progress.ts'

/**
 * A planned route's history (release 0.15, owner's decisions): the finished tracks that sailed it, also those
 * from before the route was added. A track counts when its start lies at one end of the route and its end at
 * the other, either way, within the destination's arrival radius; the course between does not matter (other
 * winds, other courses). Worked out when asked, nothing stored. A passage over several tracks does not count.
 */
export interface RouteSailingDto {
  /** Sailed from the route's end to its start. */
  reverse: boolean
  track: TrackDto
}

/** What a sailing of the route usually takes: the median, so one slow day does not count for much (the web app: "takes about" for one sailing, "usually about" with the range from two on). */
export interface ExpectedDurationDto {
  medianSeconds: number
  minSeconds: number
  maxSeconds: number
  count: number
}

export interface RouteHistoryDto {
  sailings: RouteSailingDto[]
  expected: ExpectedDurationDto | null
}

interface LatLon {
  latitude: number
  longitude: number
}

/** Squared distance on a local flat map: enough to tell which end a track started at. */
const near = (a: LatLon, b: LatLon) => {
  const x = (a.longitude - b.longitude) * Math.cos((a.latitude * Math.PI) / 180)
  const y = a.latitude - b.latitude
  return x * x + y * y
}

export function expectedDuration(seconds: number[]): ExpectedDurationDto | null {
  if (!seconds.length) return null
  const sorted = [...seconds].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return { medianSeconds: Math.round(median), minSeconds: sorted[0]!, maxSeconds: sorted.at(-1)!, count: sorted.length }
}

/**
 * The sailings that count for the usual duration: 0.8 to 2 times the route's length (owner's decision 2026-12-24). A tacked
 * passage is longer and counts; another way between the same ends (5 nm beside a 17 nm route) does not.
 */
export const COMPARABLE: readonly [number, number] = [0.8, 2]

/** undefined: no such route. */
export async function routeHistory(pool: Pool, boatId: string, routeId: string, now = new Date()): Promise<RouteHistoryDto | undefined> {
  if (!/^\d{1,18}$/.test(routeId)) return undefined
  const { rows } = await pool.query<{ distance_m: number; slat: number; slon: number; elat: number; elon: number }>(
    `SELECT distance_m, ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon,
            ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon
       FROM planned_routes WHERE boat_id = $1 AND id = $2`,
    [boatId, routeId],
  )
  const route = rows[0]
  if (!route) return undefined
  const start = { latitude: route.slat, longitude: route.slon }
  const end = { latitude: route.elat, longitude: route.elon }
  const tracks = await listTracksBetween(pool, boatId, start, end, arrivalRadius(route.distance_m), now)
  return {
    sailings: tracks.map((track) => ({ reverse: near(track.start.position, end) < near(track.start.position, start), track })),
    expected: expectedDuration(
      tracks.filter((t) => t.distance >= COMPARABLE[0] * route.distance_m && t.distance <= COMPARABLE[1] * route.distance_m).map((t) => t.durationSeconds),
    ),
  }
}
