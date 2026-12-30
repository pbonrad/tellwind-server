import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from './db.ts'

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
  /** Signal K self id; null until the boat's first upload (boats set up in the web app). */
  signalkId: string | null
  name: string | null
  /** Owner; null = nobody's (reachable through the CLI only). */
  userId: string | null
  createdAt: Date
}

export interface ApiKeyInfo {
  id: string
  boatId: string
  boatSignalkId: string | null
  prefix: string
  label: string | null
  /** signalk = the plugin's key; phone = a tracker app's (label = the phone's name); the others see user-keys.ts. */
  kind: 'signalk' | 'phone' | 'routes' | 'widget' | 'mcp'
  createdAt: Date
  lastUsedAt: Date | null
  revokedAt: Date | null
}

export interface AuthenticatedKey {
  keyId: string
  boatId: string
  /** null until the boat's first upload, which stores it (`bindSignalkId`). */
  boatSignalkId: string | null
  /** How the boat records: a boat set to phones refuses the plugin's uploads. */
  boatSource: 'signalk' | 'phone'
}

const boatColumns = 'id::text, signalk_id AS "signalkId", name, user_id::text AS "userId", created_at AS "createdAt"'

export async function findBoat(pool: Pool, signalkId: string): Promise<Boat | undefined> {
  const { rows } = await pool.query<Boat>(`SELECT ${boatColumns} FROM boats WHERE signalk_id = $1`, [signalkId])
  return rows[0]
}

/** A boat by its number (as in `boat list` and the web app's URLs) or its Signal K id. */
export async function resolveBoat(pool: Pool, ref: string): Promise<Boat | undefined> {
  if (!/^\d{1,18}$/.test(ref)) return findBoat(pool, ref)
  const { rows } = await pool.query<Boat>(`SELECT ${boatColumns} FROM boats WHERE id = $1`, [ref])
  return rows[0]
}

/**
 * Creates the boat, or returns the existing one (updating its name when given). An owner is set
 * only on a boat that has none.
 */
export async function upsertBoat(pool: Pool, signalkId: string, name?: string, userId?: string): Promise<Boat> {
  const { rows } = await pool.query<Boat>(
    `INSERT INTO boats (signalk_id, name, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (signalk_id) DO UPDATE SET name = COALESCE(EXCLUDED.name, boats.name),
                                            user_id = COALESCE(boats.user_id, EXCLUDED.user_id)
     RETURNING ${boatColumns}`,
    [signalkId, name ?? null, userId ?? null],
  )
  return rows[0]!
}

/** A new boat without a Signal K id (its first upload sets it), e.g. from the web app's setup. */
export async function createBoat(pool: Pool, userId: string | null, name: string | null): Promise<Boat> {
  const { rows } = await pool.query<Boat>(
    `INSERT INTO boats (name, user_id) VALUES ($1, $2) RETURNING ${boatColumns}`,
    [name, userId],
  )
  return rows[0]!
}

export async function setBoatOwner(pool: Pool, boatId: string, userId: string | null): Promise<void> {
  await pool.query('UPDATE boats SET user_id = $2 WHERE id = $1', [boatId, userId])
}

export async function listBoats(pool: Pool): Promise<Boat[]> {
  const { rows } = await pool.query<Boat>(`SELECT ${boatColumns} FROM boats ORDER BY id`)
  return rows
}

/**
 * Stores the Signal K id the plugin sent with the boat's first upload. Returns false when the
 * boat already has another one, or another boat has this one.
 */
export async function bindSignalkId(pool: Pool, boatId: string, signalkId: string): Promise<boolean> {
  try {
    await pool.query('UPDATE boats SET signalk_id = $2 WHERE id = $1 AND signalk_id IS NULL', [boatId, signalkId])
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return false // unique: another boat has it
    throw e
  }
  const { rows } = await pool.query<{ signalk_id: string | null }>('SELECT signalk_id FROM boats WHERE id = $1', [boatId])
  return rows[0]?.signalk_id === signalkId
}

/** Creates a key for an existing boat (by its Signal K id). Returns the token: the only time it is ever available. */
export async function createKey(
  pool: Pool,
  boatSignalkId: string,
  label?: string,
): Promise<{ token: string; key: ApiKeyInfo }> {
  const boat = await findBoat(pool, boatSignalkId)
  if (!boat) throw new Error(`unknown boat ${boatSignalkId}`)
  return createKeyFor(pool, boat.id, label)
}

/** Creates a key for a boat by its number. Returns the token: the only time it is ever available. */
export async function createKeyFor(
  pool: Pool | PoolClient,
  boatId: string,
  label?: string,
): Promise<{ token: string; key: ApiKeyInfo }> {
  const token = generateToken()
  const { rows } = await pool.query<ApiKeyInfo>(
    `WITH k AS (
       INSERT INTO api_keys (boat_id, token_hash, prefix, label) VALUES ($1, $2, $3, $4) RETURNING *
     )
     SELECT ${keyColumns} FROM k JOIN boats b ON b.id = k.boat_id`,
    [boatId, hashToken(token), token.slice(0, PREFIX_LENGTH), label ?? null],
  )
  return { token, key: rows[0]! }
}

/**
 * A new key for the boat that replaces every active one (web app: one key per boat). The boat
 * stops uploading until the new key is entered in the plugin.
 */
export async function replaceKey(pool: Pool, boatId: string, label?: string): Promise<{ token: string; key: ApiKeyInfo }> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // the plugin's keys; phones keep theirs
    await client.query(`UPDATE api_keys SET revoked_at = now() WHERE boat_id = $1 AND revoked_at IS NULL AND kind = 'signalk'`, [boatId])
    const created = await createKeyFor(client, boatId, label)
    await client.query('COMMIT')
    return created
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

const keyColumns = `k.id::text, k.boat_id::text AS "boatId", b.signalk_id AS "boatSignalkId", k.prefix, k.label, k.kind,
  k.created_at AS "createdAt", k.last_used_at AS "lastUsedAt", k.revoked_at AS "revokedAt"`

/** Keys of every boat, or of one boat (by number or Signal K id). */
export async function listKeys(pool: Pool, boatRef?: string): Promise<ApiKeyInfo[]> {
  const byId = boatRef !== undefined && /^\d{1,18}$/.test(boatRef)
  const { rows } = await pool.query<ApiKeyInfo>(
    `SELECT ${keyColumns}
       FROM api_keys k JOIN boats b ON b.id = k.boat_id
      WHERE $1::text IS NULL OR ${byId ? 'b.id::text = $1' : 'b.signalk_id = $1'}
      ORDER BY k.id`,
    [boatRef ?? null],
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
    `SELECT k.id::text AS "keyId", b.id::text AS "boatId", b.signalk_id AS "boatSignalkId", b.source AS "boatSource"
       FROM api_keys k JOIN boats b ON b.id = k.boat_id
      WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND k.kind = 'signalk'`,
    [hashToken(token)],
  )
  return rows[0]
}

/** A client's User-Agent as stored: printable characters only, trimmed, at most 200; undefined when empty. */
export function cleanClient(userAgent: string | undefined): string | undefined {
  const clean = (userAgent ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 200)
  return clean || undefined
}

/** Remembers which client uploaded with a key (written only when it changed). */
export async function noteClient(pool: Pool, keyId: string, userAgent: string | undefined): Promise<void> {
  const client = cleanClient(userAgent)
  if (!client) return
  await pool.query('UPDATE api_keys SET client = $2 WHERE id = $1 AND client IS DISTINCT FROM $2', [keyId, client])
}
