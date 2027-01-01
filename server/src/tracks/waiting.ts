import type { FastifyBaseLogger } from 'fastify'
import { mergeDetails } from '../boats/details.ts'
import type { Pool } from '../db.ts'
import { arrivalRadius } from '../planned/progress.ts'
import { Listed, withRegister } from '../registers/merge.ts'
import { objectsAlong } from '../registers/register.ts'
import { decodeTile, type BridgeDetails } from '../seamap/features.ts'
import { verdictOf } from '../seamap/on-the-way.ts'
import { tilesAlong, type SeamapTiles } from '../seamap/tiles.ts'
import type { LatLon } from './geo.ts'
import { WAIT_MOST, WAIT_NEAR_M, type TrackParams } from './params.ts'
import { getBoatStatus } from './status.ts'
import { recentStop } from './stop.ts'

/** The tiles around a stop must not hold up the other steps for long (they are mostly there already). */
const TILES_TIMEOUT_MS = 10_000

/** Whether a lock, or a bridge that has to open for a boat of this height (m; null: any that opens), lies within `WAIT_NEAR_M`. */
export async function nearLockOrBridge(pool: Pool, tiles: SeamapTiles, at: LatLon, airHeight: number | null, signal?: AbortSignal): Promise<boolean> {
  const point = [at.lon, at.lat]
  const fetched = await tiles.get(tilesAlong([point], WAIT_NEAR_M), new Date(), signal)
  const listed = new Listed(await objectsAlong(pool, [point, point], WAIT_NEAR_M))
  const places = withRegister(fetched.flatMap((t) => (t.data ? decodeTile(t.data, t.x, t.y) : [])), listed).filter((c) => {
    if (c.kind !== 'bridge') return c.kind === 'lock'
    const d = c.details as BridgeDetails
    return d.opens === true && verdictOf(d, airHeight) !== 'fits'
  })
  if (!places.length) return false
  const { rowCount } = await pool.query(
    `SELECT 1 FROM jsonb_array_elements($1::jsonb) AS g
      WHERE ST_DWithin(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326)::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4) LIMIT 1`,
    [JSON.stringify(places.map((c) => c.geometry)), at.lon, at.lat, WAIT_NEAR_M],
  )
  return (rowCount ?? 0) > 0
}

/** Whether the boat lies at the end of the route it follows: it has arrived, whatever is near. */
async function atDestination(pool: Pool, boatId: string, at: LatLon): Promise<boolean> {
  const { rows } = await pool.query<{ length: number; off: number }>(
    `SELECT r.distance_m AS length,
            ST_Distance(CASE WHEN d.reverse THEN r.start_position ELSE r.end_position END, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS off
       FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id WHERE d.boat_id = $1 AND d.ended_at IS NULL`,
    [boatId, at.lon, at.lat],
  )
  return !!rows[0] && rows[0].off <= arrivalRadius(rows[0].length)
}

/**
 * Worker step after the tracks: for boats that have just stopped, looks up once for each stop whether they may be waiting, and keeps
 * their newest track open until they count as moored (detection ends a track at the first fix that lies still). Without tiles
 * (`SEAMAP_ENABLED=false`, or they cannot be fetched) no boat waits: trying again later could turn "arrived" into "left".
 */
export async function checkStops(
  pool: Pool,
  opts: { params: TrackParams; seamap?: SeamapTiles | undefined; now: Date; log: Pick<FastifyBaseLogger, 'warn'>; signal?: AbortSignal },
): Promise<void> {
  const { params, seamap, now, log } = opts
  const { rows: boats } = await pool.query<{ id: string; details: Record<string, unknown> | null; signalk: Record<string, unknown> | null }>(
    `SELECT b.id::text, b.details, b.signalk_details AS signalk FROM boats b
      WHERE b.source = 'signalk'
        AND (EXISTS (SELECT 1 FROM tracks t WHERE t.boat_id = b.id AND NOT t.ended AND NOT t.locked)
          OR EXISTS (SELECT 1 FROM records r WHERE r.boat_id = b.id AND r.ts >= $1))`,
    [new Date(now.getTime() - WAIT_MOST)],
  )
  for (const boat of boats) {
    await followStop(pool, boat.id, params, now)
    const stop = await recentStop(pool, boat.id, params, now)
    if (!stop || stop.waits !== null) continue
    let waits = false
    if (seamap && !stop.home && !(await atDestination(pool, boat.id, stop.position))) {
      const signal = AbortSignal.any([AbortSignal.timeout(TILES_TIMEOUT_MS), ...(opts.signal ? [opts.signal] : [])])
      try {
        waits = await nearLockOrBridge(pool, seamap, stop.position, mergeDetails(boat.details ?? {}, boat.signalk ?? {}).details.airHeight ?? null, signal)
      } catch (err) {
        log.warn({ err: { message: (err as Error).message }, boatId: boat.id }, 'locks and bridges near the boat not looked up')
      }
    }
    await pool.query('UPDATE boats SET stop_from = $2, stop_waits = $3 WHERE id = $1', [boat.id, stop.from, waits])
    if (waits) await followStop(pool, boat.id, params, now)
  }
}

/** The newest track is open while its boat's stop is, and ended once the boat is moored. Not one that was edited. */
async function followStop(pool: Pool, boatId: string, params: TrackParams, now: Date): Promise<void> {
  const stop = await recentStop(pool, boatId, params, now)
  const { moving } = await getBoatStatus(pool, boatId, params, now)
  if (moving === null || (moving && !stop)) return
  await pool.query(
    `UPDATE tracks SET ended = $2
      WHERE id = (SELECT id FROM tracks WHERE boat_id = $1 ORDER BY start_ts DESC LIMIT 1)
        AND NOT locked AND ended <> $2 AND ($2 OR end_ts >= $3)`,
    [boatId, !moving, stop?.from ?? now],
  )
}
