import type { Pool } from '../db.ts'
import { atHome, movingFlags, type TrackPoint } from './detect.ts'
import type { LatLon } from './geo.ts'
import { SETTLE, WAIT_MOST, type TrackParams } from './params.ts'
import { homeOf, mooredMarkOf } from './rebuild.ts'

/**
 * A short stop is not an arrival (owner's decisions 2027-01-01, for records of one minute under way): a boat that stops is moored
 * only after `SETTLE`, and where it may be waiting for a lock or an opening bridge (waiting.ts) after `WAIT_MOST`, the gap at
 * which detection splits a track. Until then it counts as under way, so nothing is announced, and its track goes on.
 */
export interface Stop {
  /** The last fix under way. */
  from: Date
  /** Where it lies now. */
  position: LatLon
  /** For `SETTLE` or longer. */
  settled: boolean
  /** In the home harbour: it has arrived, whatever is near. */
  home: boolean
  /** Near a lock or an opening bridge; null: not looked up yet. */
  waits: boolean | null
}

/**
 * The stop a boat has just made; null under way, moored for longer, marked as moored, or for phones (they report in their own
 * rhythm). Counted up to `now`, not to the newest record: a boat whose instruments are switched off on arrival has arrived too.
 */
export async function recentStop(pool: Pool, boatId: string, params: TrackParams, now: Date): Promise<Stop | null> {
  const { rows } = await pool.query<{ ts: Date; lat: number; lon: number; sog: number | null; stop_from: Date | null; stop_waits: boolean | null }>(
    `SELECT r.ts, ST_Y(r.position::geometry) AS lat, ST_X(r.position::geometry) AS lon, r.sog, b.stop_from, b.stop_waits
       FROM boats b JOIN records r ON r.boat_id = b.id
      WHERE b.id = $1 AND b.source = 'signalk' AND r.ts >= $2
        AND r.position IS NOT NULL AND NOT r.position_outlier AND NOT is_hidden(r.boat_id, r.ts)
      ORDER BY r.ts`,
    // the fix before the first one that counts tells whether that one moved
    [boatId, new Date(now.getTime() - WAIT_MOST - params.maxGap)],
  )
  const points: TrackPoint[] = rows.map((r) => ({ ts: r.ts.getTime(), lat: r.lat, lon: r.lon, sog: r.sog }))
  const newest = points[points.length - 1]
  if (!newest) return null
  const [home, mark] = [await homeOf(pool, boatId), await mooredMarkOf(pool, boatId)]
  if (mark && newest.ts >= mark.from && atHome(newest, mark.position)) return null
  const last = movingFlags(points, params, home, mark).lastIndexOf(true)
  if (last < 0 || last === points.length - 1) return null
  const from = points[last]!.ts
  const since = Math.max(now.getTime(), newest.ts) - from // the boat's clock may be ahead
  if (since > WAIT_MOST) return null
  const { stop_from: known, stop_waits: waits } = rows[0]!
  return { from: new Date(from), position: newest, settled: since >= SETTLE, home: atHome(newest, home), waits: known?.getTime() === from ? waits : null }
}
