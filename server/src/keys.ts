import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from './db.ts'

/**
 * API keys: `tw_` + 43 base64url characters (32 random bytes). Only SHA-256(token) is stored;
 * a slow hash is unnecessary because the token has 256 bits of entropy.
 */
export const TOKEN_PREFIX = 'tw_'
const PREFIX_LENGTH = TOKEN_PREFIX.length + 6

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url')
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

/** Extracts the token from an `Authorization: Bearer <token>` header (scheme case-insensitive). */
export function bearerToken(header: string | undefined): string | undefined {
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '')
  return m?.[1]
}

export interface Boat {
  id: string
  signalkId: string
  name: string | null
  createdAt: Date
}

export interface ApiKeyInfo {
  id: string
  boatSignalkId: string
  prefix: string
  label: string | null
  createdAt: Date
  lastUsedAt: Date | null
  revokedAt: Date | null
}

export interface AuthenticatedKey {
  keyId: string
  boatId: string
  boatSignalkId: string
}

const boatColumns = 'id::text, signalk_id AS "signalkId", name, created_at AS "createdAt"'

export async function findBoat(pool: Pool, signalkId: string): Promise<Boat | undefined> {
  const { rows } = await pool.query<Boat>(`SELECT ${boatColumns} FROM boats WHERE signalk_id = $1`, [signalkId])
  return rows[0]
}

/** Creates the boat, or returns the existing one (updating its name when given). */
export async function upsertBoat(pool: Pool, signalkId: string, name?: string): Promise<Boat> {
  const { rows } = await pool.query<Boat>(
    `INSERT INTO boats (signalk_id, name) VALUES ($1, $2)
     ON CONFLICT (signalk_id) DO UPDATE SET name = COALESCE(EXCLUDED.name, boats.name)
     RETURNING ${boatColumns}`,
    [signalkId, name ?? null],
  )
  return rows[0]!
}

export async function listBoats(pool: Pool): Promise<Boat[]> {
  const { rows } = await pool.query<Boat>(`SELECT ${boatColumns} FROM boats ORDER BY id`)
  return rows
}

/** Creates a key for an existing boat. Returns the token: the only time it is ever available. */
export async function createKey(
  pool: Pool,
  boatSignalkId: string,
  label?: string,
): Promise<{ token: string; key: ApiKeyInfo }> {
  const boat = await findBoat(pool, boatSignalkId)
  if (!boat) throw new Error(`unknown boat ${boatSignalkId}`)
  const token = generateToken()
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO api_keys (boat_id, token_hash, prefix, label) VALUES ($1, $2, $3, $4) RETURNING id::text',
    [boat.id, hashToken(token), token.slice(0, PREFIX_LENGTH), label ?? null],
  )
  const key = (await listKeys(pool)).find((k) => k.id === rows[0]!.id)!
  return { token, key }
}

export async function listKeys(pool: Pool, boatSignalkId?: string): Promise<ApiKeyInfo[]> {
  const { rows } = await pool.query<ApiKeyInfo>(
    `SELECT k.id::text, b.signalk_id AS "boatSignalkId", k.prefix, k.label, k.created_at AS "createdAt",
            k.last_used_at AS "lastUsedAt", k.revoked_at AS "revokedAt"
       FROM api_keys k JOIN boats b ON b.id = k.boat_id
      WHERE $1::text IS NULL OR b.signalk_id = $1
      ORDER BY k.id`,
    [boatSignalkId ?? null],
  )
  return rows
}

/** Revokes an active key by numeric id or by prefix (`tw_abc123`). Returns true if one was revoked. */
export async function revokeKey(pool: Pool, idOrPrefix: string): Promise<boolean> {
  const where = /^\d+$/.test(idOrPrefix) ? 'id = $1::bigint' : 'prefix = $1'
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id::text FROM api_keys WHERE revoked_at IS NULL AND ${where}`,
    [idOrPrefix],
  )
  if (rows.length > 1) throw new Error(`prefix ${idOrPrefix} matches ${rows.length} active keys; revoke by id`)
  if (rows.length === 0) return false
  await pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [rows[0]!.id])
  return true
}

/** Looks up an active key by its token. */
export async function authenticate(pool: Pool, token: string): Promise<AuthenticatedKey | undefined> {
  const { rows } = await pool.query<AuthenticatedKey>(
    `SELECT k.id::text AS "keyId", b.id::text AS "boatId", b.signalk_id AS "boatSignalkId"
       FROM api_keys k JOIN boats b ON b.id = k.boat_id
      WHERE k.token_hash = $1 AND k.revoked_at IS NULL`,
    [hashToken(token)],
  )
  return rows[0]
}
