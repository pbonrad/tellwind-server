import { randomInt, timingSafeEqual } from 'node:crypto'
import type { Pool } from '../db.ts'
import { hashPassword, MIN_PASSWORD_LENGTH } from './password.ts'
import { USERNAME_PATTERN, type User } from './users.ts'

/**
 * First-run setup: while no account exists, the web app's `/setup` page creates the first one.
 * It needs the setup code, so whoever finds a fresh server before its owner can't claim it: the
 * owner chooses it as `SETUP_CODE` in `.env`, or, without one, the server makes one up and writes
 * it to its log. Once an account exists the code is useless.
 */
export interface SetupCode {
  code: string
  /** `env`: SETUP_CODE (the owner knows it; never logged). `log`: generated, written to the log. */
  from: 'env' | 'log'
}

export const MIN_SETUP_CODE_LENGTH = 8

// no 0/O, 1/I/L: easy to read from a log and type
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** `K7QF-2M9X-WD4R`: 12 characters, about 59 bits. */
export function generateSetupCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)])
  return [0, 4, 8].map((i) => chars.slice(i, i + 4).join('')).join('-')
}

export function setupCodeFor(configured: string | undefined): SetupCode {
  return configured ? { code: configured, from: 'env' } : { code: generateSetupCode(), from: 'log' }
}

/**
 * Does `given` match? A chosen code must match exactly (apart from spaces around it); a generated
 * one also in lower case and without its dashes, as people type what they read.
 */
export function setupCodeMatches(setup: SetupCode, given: string): boolean {
  const norm = (s: string) => (setup.from === 'log' ? s.replace(/[\s-]/g, '').toUpperCase() : s.trim())
  const a = Buffer.from(norm(given))
  const b = Buffer.from(norm(setup.code))
  return a.length === b.length && timingSafeEqual(a, b)
}

/** No account exists yet. */
export async function setupNeeded(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ none: boolean }>('SELECT NOT EXISTS (SELECT 1 FROM users) AS none')
  return rows[0]!.none
}

export class SetupInputError extends Error {}

/**
 * Creates the first account; undefined when one exists already (also when two setups race: the
 * table lock lets only the first through). Boats without an owner become this user's.
 */
export async function createFirstUser(pool: Pool, username: string, password: string): Promise<User | undefined> {
  if (!USERNAME_PATTERN.test(username)) throw new SetupInputError('The username may contain letters, digits and . _ @ - (at most 100).')
  if (password.length < MIN_PASSWORD_LENGTH) throw new SetupInputError(`The password needs at least ${MIN_PASSWORD_LENGTH} characters.`)
  const hash = await hashPassword(password)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE')
    const { rows: any } = await client.query('SELECT 1 FROM users LIMIT 1')
    if (any.length) {
      await client.query('ROLLBACK')
      return undefined
    }
    const { rows } = await client.query<User>(
      'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id::text, username',
      [username, hash],
    )
    const user = rows[0]!
    await client.query('UPDATE boats SET user_id = $1 WHERE user_id IS NULL', [user.id])
    await client.query('COMMIT')
    return user
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
