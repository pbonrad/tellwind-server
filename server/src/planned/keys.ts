import type { Pool } from '../db.ts'
import { generateToken, hashToken } from '../keys.ts'

/**
 * Routes keys (release 0.15): for sending planned routes from other apps, e.g. an iOS Shortcut that shares a
 * Navionics export with POST /api/v1/route-upload. Each user has at most one per boat (api_keys, kind
 * 'routes'); it works only while its user is the boat's owner or crew and not deactivated, and it can do
 * nothing but add or update routes and set the destination.
 */
export interface RoutesKeyDto {
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  /** The User-Agent of the last upload (e.g. the Shortcuts app's). */
  client: string | null
}

interface KeyRow {
  prefix: string
  created_at: Date
  last_used_at: Date | null
  client: string | null
}
const dto = (r: KeyRow): RoutesKeyDto => ({
  prefix: r.prefix,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  client: r.client,
})

/** The user's active routes key for the boat, if any. */
export async function getRoutesKey(pool: Pool, boatId: string, userId: string): Promise<RoutesKeyDto | null> {
  const { rows } = await pool.query<KeyRow>(
    `SELECT prefix, created_at, last_used_at, client FROM api_keys
      WHERE boat_id = $1 AND user_id = $2 AND kind = 'routes' AND revoked_at IS NULL`,
    [boatId, userId],
  )
  return rows[0] ? dto(rows[0]) : null
}

/** A new routes key for the user on the boat; the old one stops working. The token is returned once, never stored. */
export async function createRoutesKey(pool: Pool, boatId: string, userId: string): Promise<{ token: string; key: RoutesKeyDto }> {
  const token = generateToken()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`UPDATE api_keys SET revoked_at = now() WHERE boat_id = $1 AND user_id = $2 AND kind = 'routes' AND revoked_at IS NULL`, [
      boatId,
      userId,
    ])
    const { rows } = await client.query<KeyRow>(
      `INSERT INTO api_keys (boat_id, token_hash, prefix, label, kind, user_id) VALUES ($1, $2, $3, 'routes', 'routes', $4)
       RETURNING prefix, created_at, last_used_at, client`,
      [boatId, hashToken(token), token.slice(0, 9), userId],
    )
    await client.query('COMMIT')
    return { token, key: dto(rows[0]!) }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/** Ends the user's routes key for the boat; false when there was none. */
export async function removeRoutesKey(pool: Pool, boatId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE api_keys SET revoked_at = now() WHERE boat_id = $1 AND user_id = $2 AND kind = 'routes' AND revoked_at IS NULL`,
    [boatId, userId],
  )
  return (rowCount ?? 0) > 0
}

/** The boat a routes key may send to: an active key whose user is not deactivated and still owner or crew. */
export async function authenticateRoutesKey(pool: Pool, token: string): Promise<{ keyId: string; boatId: string } | undefined> {
  const { rows } = await pool.query<{ keyId: string; boatId: string }>(
    `UPDATE api_keys k SET last_used_at = now()
       FROM boats b, users u
      WHERE b.id = k.boat_id AND u.id = k.user_id
        AND k.token_hash = $1 AND k.kind = 'routes' AND k.revoked_at IS NULL AND u.disabled_at IS NULL
        AND (b.user_id = k.user_id OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = b.id AND c.user_id = k.user_id))
      RETURNING k.id::text AS "keyId", b.id::text AS "boatId"`,
    [hashToken(token)],
  )
  return rows[0]
}
