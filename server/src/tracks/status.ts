import type { Pool } from '../db.ts'
import { movingFlags, type TrackPoint } from './detect.ts'
import { homeOf, mooredMarkOf } from './rebuild.ts'
import { offlineAfter, type TrackParams } from './params.ts'
import { recentStop } from './stop.ts'

export type BoatState = 'sailing' | 'motoring' | 'waiting' | 'moored' | 'offline'

/**
 * What the boat does, also while offline (release 0.17: the dashboard's pill, next to a separate online /
 * offline label): under way while offline, since sailing or motoring can't be told from old data; null
 * without any position while offline.
 */
export type BoatActivity = 'sailing' | 'motoring' | 'waiting' | 'moored' | 'underway'

export interface BoatStatus {
  state: BoatState
  /** Whether the boat uploads (not offline). */
  online: boolean
  activity: BoatActivity | null
  /** Last upload received from the boat (null: never). */
  lastSeenAt: Date | null
  /** Time of the newest snapshot. */
  lastRecordAt: Date | null
  /**
   * Whether the newest positioned snapshot is moving (null: no position), also while offline: an
   * offline boat that stopped is moored (mooring mode), one that went silent under way is not. Online, a boat
   * that has only just stopped, or waits for a lock or bridge, still counts as moving (stop.ts).
   */
  moving: boolean | null
}

/**
 * offline: no upload for longer than `offlineAfter` of the boat's interval (Signal K boats: the largest
 * `interval_seconds` of the newest 3 uploaded records, which skips the plugin's short first record; phones:
 * none, so the fixed OFFLINE_AFTER); otherwise under way when the newest positioned
 * snapshot is moving (same rule as track detection), else moored (also without any position). Under way is motoring when the
 * boat has engine detection and the newest snapshot has its battery above the threshold, else sailing. A boat that has just
 * stopped goes on for a while: as it was, then waiting where a lock or an opening bridge is near (stop.ts).
 */
export async function getBoatStatus(pool: Pool, boatId: string, params: TrackParams, now = new Date()): Promise<BoatStatus> {
  const seen = await pool.query<{ last_seen: Date | null; last_record: Date | null; interval: number | null }>(
    `SELECT (SELECT max(received_at) FROM ingest_batches WHERE boat_id = $1 AND import_id IS NULL) AS last_seen,
            (SELECT ts FROM records WHERE boat_id = $1 AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) AS last_record,
            (SELECT max(interval_seconds) FROM (
               SELECT r.interval_seconds FROM records r JOIN ingest_batches b ON b.id = r.batch_id
                WHERE r.boat_id = $1 AND b.import_id IS NULL ORDER BY r.ts DESC LIMIT 3) newest
              WHERE (SELECT source FROM boats WHERE id = $1) = 'signalk') AS interval`,
    [boatId],
  )
  const lastSeenAt = seen.rows[0]?.last_seen ?? null
  const silentFor = offlineAfter(seen.rows[0]?.interval ?? null)
  const lastRecordAt = seen.rows[0]?.last_record ?? null
  const { rows } = await pool.query<{ ts: Date; lat: number; lon: number; sog: number | null }>(
    `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, sog
       FROM records WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
      ORDER BY ts DESC LIMIT 2`,
    [boatId],
  )
  const points: TrackPoint[] = rows.reverse().map((r) => ({ ts: r.ts.getTime(), lat: r.lat, lon: r.lon, sog: r.sog }))
  // in the home harbour (or where the boat was marked moored), slow berthing is already moored
  const flags = movingFlags(points, params, await homeOf(pool, boatId), await mooredMarkOf(pool, boatId))
  const moving = points.length ? flags[flags.length - 1]! : null
  if (!lastSeenAt || now.getTime() - lastSeenAt.getTime() > silentFor) {
    const activity = moving === null ? null : moving ? 'underway' : 'moored'
    return { state: 'offline', online: false, activity, lastSeenAt, lastRecordAt, moving }
  }
  if (!moving) {
    const stop = moving === null ? null : await recentStop(pool, boatId, params, now)
    if (stop?.settled && stop.waits) return { state: 'waiting', online: true, activity: 'waiting', lastSeenAt, lastRecordAt, moving: true }
    if (!stop || stop.settled) return { state: 'moored', online: true, activity: 'moored', lastSeenAt, lastRecordAt, moving }
  }
  const state = (await engineRunning(pool, boatId)) ? 'motoring' : 'sailing'
  return { state, online: true, activity: state, lastSeenAt, lastRecordAt, moving: true }
}

/** Whether the newest snapshot shows the engine running (false without engine detection or a value). */
async function engineRunning(pool: Pool, boatId: string): Promise<boolean> {
  const { rows } = await pool.query<{ motor: boolean | null }>(
    `SELECT (r.data->('electrical.batteries.' || b.engine_battery || '.voltage')->>'avg')::float8 > b.engine_threshold AS motor
       FROM boats b
       JOIN LATERAL (SELECT data FROM records WHERE boat_id = b.id AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) r ON true
      WHERE b.id = $1 AND b.engine_battery IS NOT NULL`,
    [boatId],
  )
  return rows[0]?.motor === true
}
