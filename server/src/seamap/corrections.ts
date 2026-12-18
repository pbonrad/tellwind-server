import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'

/**
 * Corrections to the bridges and locks on the way (owner's decisions 2026-12-18): the owner or crew rename one or remove
 * it (wrong, or listed twice), for the whole boat: every route and track that passes it, also those saved later. The
 * worker replaces `route_features` / `track_features` whenever a line changes, so a correction lives in
 * `way_corrections` and is matched when the rows are read (`correctionJoin`, used by on-the-way.ts):
 * - a bridge with an OpenStreetMap id: the same id
 * - else the same kind within `BRIDGE_SAME_M` / `LOCK_SAME_M` of its point, the nearest correction first; a lock's
 *   point is a point inside its chamber (`details.anchor`, features.ts), the same for every line through it
 */

/** Unnamed bridges: the point is the bridge's nearest to the line, a few metres apart from one line to another. */
export const BRIDGE_SAME_M = 30
/**
 * A chamber's point lies in the tile's piece of it (a chamber cut by a tile edge may give another piece's). Below
 * `SAME_LOCK_M` (250 m, features.ts): a lock listed twice is two entries further apart, so removing one keeps the other.
 */
export const LOCK_SAME_M = 100

export type FeatureTable = 'route_features' | 'track_features'
export const FEATURE_OWNER = {
  route_features: { column: 'route_id', table: 'planned_routes' },
  track_features: { column: 'track_id', table: 'tracks' },
} as const

/** Where feature `f` is for matching: a lock's chamber point, anything else its stored point. */
const MATCH_POINT = `CASE WHEN f.kind = 'lock' AND jsonb_typeof(f.details->'anchor') = 'array'
  THEN ST_SetSRID(ST_MakePoint((f.details->'anchor'->>0)::float8, (f.details->'anchor'->>1)::float8), 4326)::geography
  ELSE f.position END`

/** The matching correction (`c.name`, `c.hidden`) of feature `f` of boat `boatId` (an SQL expression). */
export const correctionJoin = (boatId: string) => `
  LEFT JOIN LATERAL (
    SELECT wc.id, wc.name, wc.hidden FROM way_corrections wc
     WHERE wc.boat_id = ${boatId} AND wc.kind = f.kind
       AND CASE WHEN f.osm_id IS NOT NULL AND f.kind = 'bridge' THEN wc.osm_id = f.osm_id
                ELSE wc.osm_id IS NULL AND ST_DWithin(wc.position, ${MATCH_POINT}, CASE f.kind WHEN 'lock' THEN ${LOCK_SAME_M} ELSE ${BRIDGE_SAME_M} END) END
     ORDER BY ST_Distance(wc.position, ${MATCH_POINT}), wc.id
     LIMIT 1
  ) c ON true`

export interface WayChange {
  /** A new name; null: the mapped one again; undefined: unchanged. */
  name?: string | null
  /** Removed (true) or restored (false); undefined: unchanged. */
  hidden?: boolean
}

/** A validated body (contract WayCorrection) with its name trimmed; a blank name is a bad request. */
export function wayChange(body: WayChange): WayChange {
  if (typeof body.name !== 'string') return body
  const name = body.name.trim()
  if (!name) throw new HttpError(400, 'bad_request', 'name: must not be blank')
  return { ...body, name }
}

/**
 * Renames, removes or restores one bridge or lock of a route or track of the boat, for the whole boat. `not_found`: no
 * such feature on that route or track of this boat; `not_editable`: a harbour or a border.
 */
export async function correctFeature(
  pool: Pool,
  table: FeatureTable,
  boatId: string,
  ownerId: string,
  featureId: string,
  change: WayChange,
): Promise<'ok' | 'not_found' | 'not_editable'> {
  if (!/^\d{1,18}$/.test(featureId) || !/^\d{1,18}$/.test(ownerId)) return 'not_found'
  const owner = FEATURE_OWNER[table]
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // one correction per bridge or lock: two people editing at once must not each add one
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tellwind.way_corrections'), $1::int)", [boatId])
    const { rows } = await client.query<{ kind: string; osm_id: string | null; correction: string | null; name: string | null; hidden: boolean | null }>(
      `SELECT f.kind, f.osm_id::text, c.id::text AS correction, c.name, c.hidden
         FROM ${table} f JOIN ${owner.table} o ON o.id = f.${owner.column}
         ${correctionJoin('o.boat_id')}
        WHERE f.id = $1 AND f.${owner.column} = $2 AND o.boat_id = $3`,
      [featureId, ownerId, boatId],
    )
    const feature = rows[0]
    if (!feature) {
      await client.query('ROLLBACK')
      return 'not_found'
    }
    if (feature.kind !== 'bridge' && feature.kind !== 'lock') {
      await client.query('ROLLBACK')
      return 'not_editable'
    }
    const name = change.name === undefined ? feature.name : change.name
    const hidden = change.hidden ?? feature.hidden ?? false
    if (feature.correction) {
      if (name === null && !hidden) await client.query('DELETE FROM way_corrections WHERE id = $1', [feature.correction])
      else await client.query('UPDATE way_corrections SET name = $2, hidden = $3, updated_at = now() WHERE id = $1', [feature.correction, name, hidden])
    } else if (name !== null || hidden) {
      // a bridge with an OpenStreetMap id is matched by it, anything else by where it is
      await client.query(
        `INSERT INTO way_corrections (boat_id, kind, osm_id, position, name, hidden)
         SELECT $1, f.kind, CASE WHEN f.kind = 'bridge' THEN f.osm_id END, ${MATCH_POINT}, $3, $4 FROM ${table} f WHERE f.id = $2`,
        [boatId, featureId, name, hidden],
      )
    }
    await client.query('COMMIT')
    return 'ok'
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
