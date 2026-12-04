import type { Pool } from '../db.ts'
import { generateToken, hashToken } from '../keys.ts'

/**
 * Phones as a boat's data source: each phone has a key of its own (api_keys, kind 'phone') that
 * belongs to a user, the boat's owner or crew. Tracker apps (Traccar Client, OwnTracks) send
 * single positions with it (phones/routes.ts). A boat records either with the Signal K plugin or
 * with phones (`boats.source`).
 */

export const PHONE_APPS = ['traccar', 'owntracks'] as const
export type PhoneApp = (typeof PHONE_APPS)[number]

/** A fix as kept in `api_keys.last_fix`: ms since the epoch and degrees. */
export interface Fix {
  ts: number
  lat: number
  lon: number
}

export interface PhoneDto {
  id: string
  name: string
  app: PhoneApp
  /** Whose phone it is. */
  username: string
  createdAt: string
  lastUsedAt: string | null
  /** The app that last sent from it (User-Agent). */
  client: string | null
  /** The logged-in user's own phone. */
  mine: boolean
}

interface PhoneRow {
  id: string
  label: string
  app: PhoneApp
  username: string
  user_id: string
  created_at: Date
  last_used_at: Date | null
  client: string | null
}

const dto = (r: PhoneRow, viewerId: string): PhoneDto => ({
  id: r.id,
  name: r.label,
  app: r.app,
  username: r.username,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  client: r.client,
  mine: r.user_id === viewerId,
})

const select = `SELECT k.id::text, k.label, k.app, u.username, k.user_id::text, k.created_at, k.last_used_at, k.client
  FROM api_keys k JOIN users u ON u.id = k.user_id`

/** The boat's phones (active keys), oldest first. */
export async function listPhones(pool: Pool, boatId: string, viewerId: string): Promise<PhoneDto[]> {
  const { rows } = await pool.query<PhoneRow>(
    `${select} WHERE k.boat_id = $1 AND k.kind = 'phone' AND k.revoked_at IS NULL ORDER BY k.created_at, k.id`,
    [boatId],
  )
  return rows.map((r) => dto(r, viewerId))
}

/** A new phone for the user on the boat. The token is returned once and never stored. */
export async function createPhone(
  pool: Pool,
  boatId: string,
  userId: string,
  name: string,
  app: PhoneApp,
): Promise<{ token: string; phone: PhoneDto }> {
  const token = generateToken()
  const { rows } = await pool.query<PhoneRow>(
    `WITH k AS (
       INSERT INTO api_keys (boat_id, token_hash, prefix, label, kind, user_id, app)
       VALUES ($1, $2, $3, $4, 'phone', $5, $6) RETURNING *
     )
     SELECT k.id::text, k.label, k.app, u.username, k.user_id::text, k.created_at, k.last_used_at, k.client
       FROM k JOIN users u ON u.id = k.user_id`,
    [boatId, hashToken(token), token.slice(0, 9), name, userId, app],
  )
  return { token, phone: dto(rows[0]!, userId) }
}

/**
 * Removes a phone (its key stops working; its positions stay). Its own user or the boat's owner
 * may: 'forbidden' for anyone else, undefined for a phone the boat doesn't have.
 */
export async function removePhone(
  pool: Pool,
  boatId: string,
  phoneId: string,
  by: { userId: string; owner: boolean },
): Promise<'removed' | 'forbidden' | undefined> {
  if (!/^\d{1,18}$/.test(phoneId)) return undefined
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT user_id::text FROM api_keys WHERE id = $1 AND boat_id = $2 AND kind = 'phone' AND revoked_at IS NULL`,
    [phoneId, boatId],
  )
  const phone = rows[0]
  if (!phone) return undefined
  if (!by.owner && phone.user_id !== by.userId) return 'forbidden'
  await pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [phoneId])
  return 'removed'
}

export interface AuthenticatedPhone {
  keyId: string
  boatId: string
  boatSource: 'signalk' | 'phone'
  lastFix: { received?: Fix; kept?: Fix } | null
}

/**
 * The phone a token belongs to: an active phone key whose user is not deactivated and still the
 * boat's owner or on its crew (so a phone stops working when its user leaves the boat).
 */
export async function authenticatePhone(pool: Pool, token: string): Promise<AuthenticatedPhone | undefined> {
  const { rows } = await pool.query<AuthenticatedPhone>(
    `SELECT k.id::text AS "keyId", b.id::text AS "boatId", b.source AS "boatSource", k.last_fix AS "lastFix"
       FROM api_keys k JOIN boats b ON b.id = k.boat_id JOIN users u ON u.id = k.user_id
      WHERE k.token_hash = $1 AND k.kind = 'phone' AND k.revoked_at IS NULL AND u.disabled_at IS NULL
        AND (b.user_id = k.user_id OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = b.id AND c.user_id = k.user_id))`,
    [hashToken(token)],
  )
  return rows[0]
}

/** Sets which source the boat records with. */
export async function setBoatSource(pool: Pool, boatId: string, source: 'signalk' | 'phone'): Promise<void> {
  await pool.query('UPDATE boats SET source = $2 WHERE id = $1', [boatId, source])
}
