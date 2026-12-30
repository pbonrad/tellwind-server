import type { Pool } from './db.ts'
import { generateToken, hashToken } from './keys.ts'

/**
 * Keys a user makes for something of their own that talks to one boat, each user at most one per boat and kind:
 * - `routes` (release 0.15): an iOS Shortcut sending planned routes with POST /api/v1/route-upload; it can add or
 *   update routes and set the destination, nothing else.
 * - `widget`: the status widget and the watch Shortcut, reading GET /api/v1/boat-status, nothing else.
 * - `mcp`: an AI assistant asking through POST /api/v1/mcp; it reads the status and the tracks, nothing else.
 * A key works only for its own kind, and only while its user is the boat's owner or crew and not deactivated.
 */
export type UserKeyKind = 'routes' | 'widget' | 'mcp'

export interface UserKeyDto {
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  /** The User-Agent of the last request (e.g. the Shortcuts app's). */
  client: string | null
}

interface KeyRow {
  prefix: string
  created_at: Date
  last_used_at: Date | null
  client: string | null
}
const dto = (r: KeyRow): UserKeyDto => ({
  prefix: r.prefix,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  client: r.client,
})

/** The user's active key of this kind for the boat, if any. */
export async function getUserKey(pool: Pool, kind: UserKeyKind, boatId: string, userId: string): Promise<UserKeyDto | null> {
  const { rows } = await pool.query<KeyRow>(
    `SELECT prefix, created_at, last_used_at, client FROM api_keys
      WHERE boat_id = $1 AND user_id = $2 AND kind = $3 AND revoked_at IS NULL`,
    [boatId, userId, kind],
  )
  return rows[0] ? dto(rows[0]) : null
}

/** A new key for the user on the boat; the old one stops working. The token is returned once, never stored. */
export async function createUserKey(pool: Pool, kind: UserKeyKind, boatId: string, userId: string): Promise<{ token: string; key: UserKeyDto }> {
  const token = generateToken()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`UPDATE api_keys SET revoked_at = now() WHERE boat_id = $1 AND user_id = $2 AND kind = $3 AND revoked_at IS NULL`, [
      boatId,
      userId,
      kind,
    ])
    const { rows } = await client.query<KeyRow>(
      `INSERT INTO api_keys (boat_id, token_hash, prefix, label, kind, user_id) VALUES ($1, $2, $3, $5, $5, $4)
       RETURNING prefix, created_at, last_used_at, client`,
      [boatId, hashToken(token), token.slice(0, 9), userId, kind],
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

/** Ends the user's key for the boat; false when there was none. */
export async function removeUserKey(pool: Pool, kind: UserKeyKind, boatId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE api_keys SET revoked_at = now() WHERE boat_id = $1 AND user_id = $2 AND kind = $3 AND revoked_at IS NULL`,
    [boatId, userId, kind],
  )
  return (rowCount ?? 0) > 0
}

/** The boat a key is for: an active key whose user is not deactivated and still owner or crew. */
export async function authenticateUserKey(pool: Pool, kind: UserKeyKind, token: string): Promise<{ keyId: string; boatId: string } | undefined> {
  const { rows } = await pool.query<{ keyId: string; boatId: string }>(
    `UPDATE api_keys k SET last_used_at = now()
       FROM boats b, users u
      WHERE b.id = k.boat_id AND u.id = k.user_id
        AND k.token_hash = $1 AND k.kind = $2 AND k.revoked_at IS NULL AND u.disabled_at IS NULL
        AND (b.user_id = k.user_id OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = b.id AND c.user_id = k.user_id))
      RETURNING k.id::text AS "keyId", b.id::text AS "boatId"`,
    [hashToken(token), kind],
  )
  return rows[0]
}
