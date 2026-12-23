import type { Pool } from './db.ts'
import { withTrackLock } from './tracks/lock.ts'
import { clearMooredMark } from './tracks/rebuild.ts'

/**
 * Everything recorded or derived for a boat, children first (share links before trips and tracks,
 * records before their upload batches, batches before their imports). The boat row and its API
 * keys are not in this list: they are kept unless asked for.
 */
export const BOAT_DATA = [
  { table: 'share_links', label: 'share links' },
  { table: 'trip_legs', label: 'legs of planned trips' },
  { table: 'trips', label: 'trips' },
  { table: 'boat_destinations', label: 'destinations' },
  { table: 'planned_routes', label: 'planned routes' },
  { table: 'route_deletions', label: 'deleted routes to be deleted on board' },
  { table: 'boat_course', label: 'course on board' },
  { table: 'track_request_points', label: 'positions found in Signal K' },
  { table: 'track_requests', label: 'searches for tracks in Signal K' },
  { table: 'way_corrections', label: 'bridge and lock corrections' },
  { table: 'weather_observations', label: 'weather observations' },
  { table: 'harbour_sea_levels', label: 'tide at track harbours' },
  { table: 'hidden_ranges', label: 'hidden ranges (deleted tracks)' },
  { table: 'records', label: 'snapshots' },
  { table: 'tracks', label: 'tracks' },
  { table: 'ingest_batches', label: 'uploads' },
  { table: 'imports', label: 'imports' },
  { table: 'boat_alerts', label: 'notification state' },
] as const

export type BoatDataCounts = Array<{ table: string; label: string; count: number }>

/** How much data a boat has, per kind (for a dry run). */
export async function countBoatData(pool: Pool, boatId: string): Promise<BoatDataCounts> {
  const counts: BoatDataCounts = []
  for (const { table, label } of BOAT_DATA) {
    const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE boat_id = $1`, [boatId])
    counts.push({ table, label, count: rows[0]!.n })
  }
  return counts
}

/**
 * Deletes all data of a boat in one transaction and keeps the boat row, so its id (URLs, open
 * dashboards) stays valid. API keys stay too (the plugin keeps uploading) unless `keys` is set.
 * Returns what was deleted.
 */
export async function clearBoatData(pool: Pool, boatId: string, opts: { keys?: boolean } = {}): Promise<BoatDataCounts> {
  // the track lock: never in the middle of a worker rebuild or a user edit of this boat
  return withTrackLock(pool, boatId, async (client) => {
    const deleted: BoatDataCounts = []
    const tables = [...BOAT_DATA, ...(opts.keys ? [{ table: 'api_keys', label: 'API keys' } as const] : [])]
    for (const { table, label } of tables) {
      const { rowCount } = await client.query(`DELETE FROM ${table} WHERE boat_id = $1`, [boatId])
      deleted.push({ table, label, count: rowCount ?? 0 })
    }
    // phones derive speed from their last fix: start afresh
    await client.query('UPDATE api_keys SET last_fix = NULL WHERE boat_id = $1', [boatId])
    // a "moored" mark belongs to data that is gone
    await clearMooredMark(client, boatId)
    return deleted
  })
}
