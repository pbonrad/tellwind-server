import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from '../db.ts'
import type { User } from './users.ts'

export const SESSION_COOKIE = 'tellwind_session'
export const SESSION_TTL_MS = 30 * 24 * 3600_000
// Sliding expiry is refreshed at most this often per session (saves a write per request).
const REFRESH_AFTER_MS = 3600_000

const hash = (token: string) => createHash('sha256').update(token, 'utf8').digest()

export async function createSession(pool: Pool, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  await pool.query('DELETE FROM sessions WHERE expires_at < now()')
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    hash(token),
    userId,
    new Date(Date.now() + SESSION_TTL_MS),
  ])
  return token
}

/** The session's user, or undefined if the token is unknown or expired. Extends the session. */
export async function sessionUser(pool: Pool, token: string): Promise<User | undefined> {
  const { rows } = await pool.query<User & { last_used_at: Date }>(
    `SELECT u.id::text, u.username, s.last_used_at FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`,
    [hash(token)],
  )
  const row = rows[0]
  if (!row) return undefined
  if (Date.now() - row.last_used_at.getTime() > REFRESH_AFTER_MS) {
    await pool.query('UPDATE sessions SET last_used_at = now(), expires_at = $2 WHERE token_hash = $1', [
      hash(token),
      new Date(Date.now() + SESSION_TTL_MS),
    ])
  }
  return { id: row.id, username: row.username }
}

export async function deleteSession(pool: Pool, token: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hash(token)])
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim())
      } catch {
        return undefined // malformed: no session, not a server error
      }
    }
  }
  return undefined
}

export function sessionCookie(token: string, secure: boolean): string {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_TTL_MS / 1000}`]
  if (secure) attrs.push('Secure')
  return attrs.join('; ')
}

export function clearedSessionCookie(secure: boolean): string {
  return [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', ...(secure ? ['Secure'] : [])].join('; ')
}
