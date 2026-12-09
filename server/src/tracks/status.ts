import type { Pool } from '../db.ts'
import { movingFlags, type TrackPoint } from './detect.ts'
import { homeOf, mooredMarkOf } from './rebuild.ts'
import { OFFLINE_AFTER, type TrackParams } from './params.ts'

export type BoatState = 'sailing' | 'motoring' | 'moored' | 'offline'

export interface BoatStatus {
  state: BoatState
  /** Last upload received from the boat (null: never). */
  lastSeenAt: Date | null
  /** Time of the newest snapshot. */
  lastRecordAt: Date | null
  /**
   * Whether the newest positioned snapshot is moving (null: no position), also while offline: an
   * offline boat that stopped is moored (mooring mode), one that went silent under way is not.
   */
  moving: boolean | null
}

/**
 * offline: no upload for more than OFFLINE_AFTER; otherwise under way when the newest positioned
 * snapshot is moving (same rule as track detection), else moored (also without any position). Under way is motoring when the
 * boat has engine detection and the newest snapshot has its battery above the threshold, else sailing.
 */
export async function getBoatStatus(pool: Pool, boatId: string, params: TrackParams, now = new Date()): Promise<BoatStatus> {
  const seen = await pool.query<{ last_seen: Date | null; last_record: Date | null }>(
    `SELECT (SELECT max(received_at) FROM ingest_batches WHERE boat_id = $1 AND import_id IS NULL) AS last_seen,
            (SELECT ts FROM records WHERE boat_id = $1 AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) AS last_record`,
    [boatId],
  )
  const lastSeenAt = seen.rows[0]?.last_seen ?? null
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
  if (!lastSeenAt || now.getTime() - lastSeenAt.getTime() > OFFLINE_AFTER) {
    return { state: 'offline', lastSeenAt, lastRecordAt, moving }
  }
  if (!moving) return { state: 'moored', lastSeenAt, lastRecordAt, moving }
  return { state: (await engineRunning(pool, boatId)) ? 'motoring' : 'sailing', lastSeenAt, lastRecordAt, moving }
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
