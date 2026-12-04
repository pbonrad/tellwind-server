import type { Pool } from '../db.ts'
import { dummyPasswordHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from './password.ts'

export interface User {
  id: string
  username: string
}

export const USERNAME_PATTERN = /^[A-Za-z0-9._@-]{1,100}$/

/** Creates the user or replaces its password. Ends all of the user's sessions. */
export async function setPassword(pool: Pool, username: string, password: string): Promise<{ created: boolean }> {
  if (!USERNAME_PATTERN.test(username)) throw new Error('username may contain letters, digits and . _ @ - (max 100)')
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`password must have at least ${MIN_PASSWORD_LENGTH} characters`)
  const hash = await hashPassword(password)
  const { rows } = await pool.query<{ id: string; created: boolean }>(
    `INSERT INTO users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()
     RETURNING id::text, (xmax = 0) AS created`,
    [username, hash],
  )
  await pool.query('DELETE FROM sessions WHERE user_id = $1', [rows[0]!.id])
  return { created: rows[0]!.created }
}

export async function listUsers(pool: Pool): Promise<Array<User & { createdAt: Date; disabled: boolean }>> {
  const { rows } = await pool.query<User & { createdAt: Date; disabled: boolean }>(
    'SELECT id::text, username, created_at AS "createdAt", disabled_at IS NOT NULL AS disabled FROM users ORDER BY id',
  )
  return rows
}

export async function deleteUser(pool: Pool, username: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM users WHERE username = $1', [username])
  return (rowCount ?? 0) > 0
}

export class PasswordRuleError extends Error {}

/**
 * The user changes their own password: only with the current one. Ends all of the user's
 * sessions (the caller opens a new one for the device it came from). False when the current
 * password is wrong.
 */
export async function changePassword(pool: Pool, userId: string, current: string, next: string): Promise<boolean> {
  const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [userId])
  const row = rows[0]
  if (!row || !(await verifyPassword(current, row.password_hash))) return false
  if (next.length < MIN_PASSWORD_LENGTH) throw new PasswordRuleError(`The new password needs at least ${MIN_PASSWORD_LENGTH} characters.`)
  const hash = await hashPassword(next)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [userId, hash])
    await client.query('DELETE FROM sessions WHERE user_id = $1', [userId])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  return true
}

/**
 * Checks username and password. Takes about the same time whether or not the user exists.
 * `disabled`: the password is right, but the account is deactivated.
 */
export async function checkLogin(pool: Pool, username: string, password: string): Promise<(User & { disabled: boolean }) | undefined> {
  const { rows } = await pool.query<User & { password_hash: string; disabled: boolean }>(
    'SELECT id::text, username, password_hash, disabled_at IS NOT NULL AS disabled FROM users WHERE username = $1',
    [username],
  )
  const row = rows[0]
  const ok = await verifyPassword(password, row?.password_hash ?? (await dummyPasswordHash()))
  return row && ok ? { id: row.id, username: row.username, disabled: row.disabled } : undefined
}

/**
 * The owner for a boat created outside the web app (CLI, simulator): the named user, else the
 * only user. Undefined when there is no user or several and none was named.
 */
export async function ownerFor(pool: Pool, username?: string): Promise<User | undefined> {
  if (username !== undefined) {
    const { rows } = await pool.query<User>('SELECT id::text, username FROM users WHERE username = $1', [username])
    if (!rows[0]) throw new Error(`no user ${username}`)
    return rows[0]
  }
  const { rows } = await pool.query<User>('SELECT id::text, username FROM users ORDER BY id LIMIT 2')
  return rows.length === 1 ? rows[0] : undefined
}
