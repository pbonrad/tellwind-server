import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { authenticate, bearerToken, createKey, hashToken, listKeys, revokeKey, upsertBoat } from '../src/keys.ts'
import { RateLimiter } from '../src/rate-limit.ts'
import { setPassword } from '../src/auth/users.ts'
import { resetData, testPool } from './helpers/db.ts'

const BOAT = 'urn:mrn:signalk:uuid:11111111-2222-3333-4444-555555555555'
let pool: Pool

beforeAll(async () => {
  pool = await testPool()
})
afterAll(() => pool.end())
beforeEach(() => resetData(pool))

describe('API keys', () => {
  it('stores only a hash and authenticates with the token', async () => {
    await upsertBoat(pool, BOAT, 'Blue Haven')
    const { token, key } = await createKey(pool, BOAT, 'pi')
    expect(token).toMatch(/^tw_[\w-]{43}$/)
    expect(key).toMatchObject({ boatSignalkId: BOAT, label: 'pi', prefix: token.slice(0, 9), revokedAt: null })

    const { rows } = await pool.query('SELECT token_hash FROM api_keys')
    expect(Buffer.compare(rows[0].token_hash, hashToken(token))).toBe(0)
    const dump = JSON.stringify((await pool.query('SELECT * FROM api_keys')).rows)
    expect(dump).not.toContain(token.slice(3))

    expect(await authenticate(pool, token)).toMatchObject({ boatSignalkId: BOAT })
    expect(await authenticate(pool, token + 'x')).toBeUndefined()
  })

  it('refuses keys for unknown boats', async () => {
    await expect(createKey(pool, BOAT)).rejects.toThrow(/unknown boat/)
  })

  it('revokes by id or prefix', async () => {
    await upsertBoat(pool, BOAT)
    const a = await createKey(pool, BOAT)
    const b = await createKey(pool, BOAT)
    expect(await revokeKey(pool, a.key.id)).toBe(true)
    expect(await revokeKey(pool, a.key.id)).toBe(false) // already revoked
    expect(await revokeKey(pool, b.key.prefix)).toBe(true)
    expect(await authenticate(pool, a.token)).toBeUndefined()
    expect(await authenticate(pool, b.token)).toBeUndefined()
    expect((await listKeys(pool, BOAT)).every((k) => k.revokedAt)).toBe(true)
  })

  it('parses bearer headers', () => {
    expect(bearerToken('Bearer tw_abc')).toBe('tw_abc')
    expect(bearerToken('bearer  tw_abc ')).toBe('tw_abc')
    expect(bearerToken('Basic abc')).toBeUndefined()
    expect(bearerToken('Bearer a b')).toBeUndefined()
    expect(bearerToken(undefined)).toBeUndefined()
  })
})

describe('CLI', () => {
  async function cli(...argv: string[]) {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, pool, (l) => out.push(l), (l) => err.push(l))
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  const owner = (username: string) => setPassword(pool, username, 'long enough password')
  const ownerOf = async (signalkId: string) =>
    (await pool.query('SELECT u.username FROM boats b LEFT JOIN users u ON u.id = b.user_id WHERE b.signalk_id = $1', [signalkId])).rows[0]?.username

  it('creates a key (and the boat), lists it without the secret, revokes it', async () => {
    await owner('skipper')
    const created = await cli('key', 'create', BOAT, '--label', 'cerbo', '--name', 'Blue Haven')
    expect(created.code).toBe(0)
    const token = /(tw_[\w-]{43})/.exec(created.out)![1]!
    expect(created.out).toContain('cannot be shown again')

    const boats = await cli('boat', 'list')
    expect(boats.out).toContain(`${BOAT}\tBlue Haven\tskipper`)

    const list = await cli('key', 'list')
    expect(list.out).toContain(token.slice(0, 9))
    expect(list.out).not.toContain(token)

    expect((await cli('key', 'revoke', token.slice(0, 9))).code).toBe(0)
    expect(await authenticate(pool, token)).toBeUndefined()
    const again = await cli('key', 'revoke', token.slice(0, 9))
    expect(again.code).toBe(1)
    expect(again.err).toContain('no active key')
  })

  it('boat add keeps an existing name unless a new one is given', async () => {
    await owner('skipper')
    await cli('boat', 'add', BOAT, '--name', 'Blue Haven')
    await cli('boat', 'add', BOAT)
    expect((await cli('boat', 'list')).out).toContain('Blue Haven')
  })

  it('new boats need an owner: the only user, or --user when there are several', async () => {
    const none = await cli('boat', 'add', BOAT)
    expect(none.code).toBe(1)
    expect(none.err).toContain('--user')
    expect((await cli('key', 'create', BOAT)).code).toBe(1)
    expect(await ownerOf(BOAT)).toBeUndefined() // nothing created

    await owner('skipper')
    expect((await cli('boat', 'add', BOAT)).code).toBe(0)
    expect(await ownerOf(BOAT)).toBe('skipper')

    await owner('crew')
    const other = 'urn:mrn:imo:mmsi:211000009'
    expect((await cli('key', 'create', other)).code).toBe(1)
    expect((await cli('key', 'create', other, '--user', 'crew')).code).toBe(0)
    expect(await ownerOf(other)).toBe('crew')

    expect((await cli('boat', 'owner', other, 'skipper')).out).toContain('now belongs to skipper')
    expect(await ownerOf(other)).toBe('skipper')
  })

  it('a boat without a Signal K id is addressed by its number', async () => {
    await owner('skipper')
    const added = await cli('boat', 'add', '--name', 'Fresh')
    expect(added.out).toMatch(/boat (\d+): \(no Signal K id yet\) \(Fresh\)/)
    const id = /boat (\d+)/.exec(added.out)![1]!
    const key = await cli('key', 'create', id)
    expect(key.code).toBe(0)
    expect((await cli('key', 'list', id)).out).toContain(`boat ${id}`)
    expect((await cli('key', 'create', '999')).err).toContain('unknown boat 999')
  })

  it('prints usage for unknown commands', async () => {
    const res = await cli('nope')
    expect(res.code).toBe(1)
    expect(res.err).toContain('key create')
  })
})

describe('RateLimiter', () => {
  it('allows the limit per window, then reports seconds until reset', () => {
    let now = 0
    const rl = new RateLimiter(2, 60_000, () => now)
    expect(rl.hit('a')).toBeUndefined()
    expect(rl.hit('a')).toBeUndefined()
    expect(rl.hit('b')).toBeUndefined()
    now = 15_000
    expect(rl.hit('a')).toBe(45)
    now = 60_000
    expect(rl.hit('a')).toBeUndefined()
  })

  it('blocked() tells whether the limit is used up, without counting', () => {
    let now = 0
    const rl = new RateLimiter(2, 60_000, () => now)
    expect(rl.blocked('a')).toBeUndefined()
    rl.hit('a')
    expect(rl.blocked('a')).toBeUndefined()
    rl.hit('a')
    expect(rl.blocked('a')).toBe(60)
    expect(rl.blocked('a')).toBe(60) // asking again counts nothing
    now = 60_000
    expect(rl.blocked('a')).toBeUndefined()
  })
})
