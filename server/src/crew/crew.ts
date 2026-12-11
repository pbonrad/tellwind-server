import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from '../db.ts'
import { hashPassword, MIN_PASSWORD_LENGTH } from '../auth/password.ts'
import { USERNAME_PATTERN, type User } from '../auth/users.ts'

/**
 * Crew: users who see a boat besides its owner. Crew may do everything except the owner's things
 * (boat name, API key, imports, crew and invites). The owner invites people with a link that works
 * once, within INVITE_DAYS.
 */
export const INVITE_DAYS = 7
export type BoatRole = 'owner' | 'crew'

const hash = (token: string) => createHash('sha256').update(token, 'utf8').digest()

export interface InviteDto {
  id: string
  note: string | null
  createdAt: string
  expiresAt: string
}

interface InviteRow {
  id: string
  note: string | null
  created_at: Date
  expires_at: Date
}

const inviteDto = (r: InviteRow): InviteDto => ({
  id: r.id,
  note: r.note,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
})

/** A new invite; the token is returned once and only its hash stored. */
export async function createInvite(pool: Pool, boatId: string, createdBy: string, note: string | null): Promise<{ token: string; invite: InviteDto }> {
  const token = randomBytes(32).toString('base64url')
  await pool.query('DELETE FROM invites WHERE expires_at < now()')
  const { rows } = await pool.query<InviteRow>(
    `INSERT INTO invites (boat_id, token_hash, note, created_by, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
     RETURNING id::text, note, created_at, expires_at`,
    [boatId, hash(token), note, createdBy, INVITE_DAYS],
  )
  return { token, invite: inviteDto(rows[0]!) }
}

/** The boat's invites still open (not used, not expired), newest first. */
export async function listInvites(pool: Pool, boatId: string): Promise<InviteDto[]> {
  const { rows } = await pool.query<InviteRow>(
    `SELECT id::text, note, created_at, expires_at FROM invites
      WHERE boat_id = $1 AND expires_at > now() ORDER BY created_at DESC, id DESC`,
    [boatId],
  )
  return rows.map(inviteDto)
}

export async function deleteInvite(pool: Pool, boatId: string, inviteId: string): Promise<boolean> {
  if (!/^\d{1,18}$/.test(inviteId)) return false
  const { rowCount } = await pool.query('DELETE FROM invites WHERE id = $1 AND boat_id = $2', [inviteId, boatId])
  return (rowCount ?? 0) > 0
}

export interface InviteInfo {
  boatId: string
  boatName: string | null
  owner: string | null
  expiresAt: string
}

/** What an invite link leads to; undefined when unknown, used, withdrawn or expired. */
export async function inviteInfo(pool: Pool, token: string): Promise<InviteInfo | undefined> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return undefined
  const { rows } = await pool.query<{ boat_id: string; name: string | null; owner: string | null; expires_at: Date }>(
    `SELECT i.boat_id::text, b.name, u.username AS owner, i.expires_at
       FROM invites i JOIN boats b ON b.id = i.boat_id LEFT JOIN users u ON u.id = b.user_id
      WHERE i.token_hash = $1 AND i.expires_at > now()`,
    [hash(token)],
  )
  const r = rows[0]
  return r && { boatId: r.boat_id, boatName: r.name, owner: r.owner, expiresAt: r.expires_at.toISOString() }
}

export class InviteError extends Error {
  readonly code: 'gone' | 'taken' | 'aboard' | 'invalid'
  constructor(code: InviteError['code'], message: string) {
    super(message)
    this.code = code
  }
}

async function inTransaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export type Joiner = { newUser: { username: string; password: string } } | { user: User }

/**
 * Accepts an invite: a new account, or the logged-in one, joins the boat's crew. The invite is
 * used up in the same transaction (locked, so two people can't both use it).
 */
export async function acceptInvite(pool: Pool, token: string, who: Joiner): Promise<{ user: User; boatId: string; created: boolean }> {
  if ('newUser' in who) {
    const { username, password } = who.newUser
    if (!USERNAME_PATTERN.test(username)) throw new InviteError('invalid', 'The username may contain letters, digits and . _ @ - (at most 100).')
    if (password.length < MIN_PASSWORD_LENGTH) throw new InviteError('invalid', `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  const passwordHash = 'newUser' in who ? await hashPassword(who.newUser.password) : undefined
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new InviteError('gone', 'Unknown or expired invite')
  return inTransaction(pool, async (c) => {
    const { rows: inv } = await c.query<{ id: string; boat_id: string; owner: string | null }>(
      `SELECT i.id::text, i.boat_id::text, b.user_id::text AS owner FROM invites i JOIN boats b ON b.id = i.boat_id
        WHERE i.token_hash = $1 AND i.expires_at > now() FOR UPDATE OF i`,
      [hash(token)],
    )
    const invite = inv[0]
    if (!invite) throw new InviteError('gone', 'Unknown or expired invite')
    let user: User
    let created = false
    if ('newUser' in who) {
      const { rows } = await c.query<User>(
        `INSERT INTO users (username, password_hash) VALUES ($1, $2) ON CONFLICT (username) DO NOTHING
         RETURNING id::text, username`,
        [who.newUser.username, passwordHash],
      )
      if (!rows[0]) throw new InviteError('taken', 'This username is taken')
      user = rows[0]
      created = true
    } else {
      user = who.user
      const { rows } = await c.query('SELECT 1 FROM boat_crew WHERE boat_id = $1 AND user_id = $2', [invite.boat_id, user.id])
      if (invite.owner === user.id || rows.length) throw new InviteError('aboard', 'You are on this boat already')
    }
    await c.query('INSERT INTO boat_crew (boat_id, user_id) VALUES ($1, $2)', [invite.boat_id, user.id])
    await c.query('DELETE FROM invites WHERE id = $1', [invite.id])
    return { user, boatId: invite.boat_id, created }
  })
}

export interface CrewMemberDto {
  userId: string
  username: string
  addedAt: string
  /** Last time one of their sessions was used (to the hour), null without one. */
  lastSeenAt: string | null
  active: boolean
  /**
   * The account belongs to this boat alone (owns no boat, crew nowhere else): the owner may
   * deactivate or delete it. Otherwise the owner can only take it off this boat.
   */
  manageable: boolean
  /** Share links they made on this boat: deactivating or removing them deletes these. */
  shareLinks: number
}

const manageableSql = `NOT EXISTS (SELECT 1 FROM boats o WHERE o.user_id = c.user_id)
  AND NOT EXISTS (SELECT 1 FROM boat_crew x WHERE x.user_id = c.user_id AND x.boat_id <> c.boat_id)`

export async function listCrew(pool: Pool, boatId: string): Promise<{ owner: string | null; members: CrewMemberDto[] }> {
  const { rows: owner } = await pool.query<{ username: string | null }>(
    'SELECT u.username FROM boats b LEFT JOIN users u ON u.id = b.user_id WHERE b.id = $1',
    [boatId],
  )
  const { rows } = await pool.query<{ user_id: string; username: string; added_at: Date; last_seen: Date | null; disabled_at: Date | null; manageable: boolean; share_links: number }>(
    `SELECT c.user_id::text, u.username, c.added_at, u.disabled_at,
            (SELECT max(s.last_used_at) FROM sessions s WHERE s.user_id = c.user_id) AS last_seen,
            (SELECT count(*)::int FROM share_links l WHERE l.boat_id = c.boat_id AND l.created_by = c.user_id) AS share_links,
            ${manageableSql} AS manageable
       FROM boat_crew c JOIN users u ON u.id = c.user_id
      WHERE c.boat_id = $1 ORDER BY lower(u.username)`,
    [boatId],
  )
  return {
    owner: owner[0]?.username ?? null,
    members: rows.map((r) => ({
      userId: r.user_id,
      username: r.username,
      addedAt: r.added_at.toISOString(),
      lastSeenAt: r.last_seen ? r.last_seen.toISOString() : null,
      active: r.disabled_at === null,
      manageable: r.manageable,
      shareLinks: r.share_links,
    })),
  }
}

async function member(pool: Pool | PoolClient, boatId: string, userId: string): Promise<{ manageable: boolean } | undefined> {
  if (!/^\d{1,18}$/.test(userId)) return undefined
  const { rows } = await pool.query<{ manageable: boolean }>(
    `SELECT ${manageableSql} AS manageable FROM boat_crew c WHERE c.boat_id = $1 AND c.user_id = $2`,
    [boatId, userId],
  )
  return rows[0]
}

export class CrewError extends Error {}

/**
 * The share links a member made on this boat, deleted when they are deactivated or leave the crew (owner's
 * decision, security review X3): they could otherwise keep following the boat through them. Links made
 * before 0.15.2 have no creator and stay. Visitors' notifications go with the links (cascade).
 */
async function deleteLinksBy(c: PoolClient, boatId: string, userId: string): Promise<void> {
  await c.query('DELETE FROM share_links WHERE boat_id = $1 AND created_by = $2', [boatId, userId])
}

/**
 * Deactivates (all sessions end, logging in is refused) or reactivates a crew member's account.
 * Only for accounts that belong to this boat alone. False when not on the crew.
 */
export async function setCrewActive(pool: Pool, boatId: string, userId: string, active: boolean): Promise<boolean> {
  return inTransaction(pool, async (c) => {
    const m = await member(c, boatId, userId)
    if (!m) return false
    if (!m.manageable) throw new CrewError('This account also has other boats: it can only be taken off this one')
    await c.query('UPDATE users SET disabled_at = CASE WHEN $2 THEN NULL ELSE coalesce(disabled_at, now()) END WHERE id = $1', [userId, active])
    if (!active) {
      await c.query('DELETE FROM sessions WHERE user_id = $1', [userId])
      await deleteLinksBy(c, boatId, userId)
    }
    return true
  })
}

/**
 * Takes a member off the crew. An account that belonged to this boat alone is deleted with it
 * (it could see nothing anymore); others keep their account and other boats.
 */
export async function removeCrew(pool: Pool, boatId: string, userId: string): Promise<'account' | 'crew' | undefined> {
  return inTransaction(pool, async (c) => {
    const m = await member(c, boatId, userId)
    if (!m) return undefined
    await deleteLinksBy(c, boatId, userId)
    if (m.manageable) {
      await c.query('DELETE FROM users WHERE id = $1', [userId])
      return 'account'
    }
    await c.query('DELETE FROM boat_crew WHERE boat_id = $1 AND user_id = $2', [boatId, userId])
    return 'crew'
  })
}
