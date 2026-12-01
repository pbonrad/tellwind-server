import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { authenticate, bearerToken, createKey, hashToken, listKeys, revokeKey, upsertBoat } from '../src/keys.ts'
import { RateLimiter } from '../src/rate-limit.ts'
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

  it('creates a key (and the boat), lists it without the secret, revokes it', async () => {
    const created = await cli('key', 'create', BOAT, '--label', 'cerbo', '--name', 'Blue Haven')
    expect(created.code).toBe(0)
    const token = /(tw_[\w-]{43})/.exec(created.out)![1]!
    expect(created.out).toContain('cannot be shown again')

    const boats = await cli('boat', 'list')
    expect(boats.out).toContain(`${BOAT}\tBlue Haven`)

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
    await cli('boat', 'add', BOAT, '--name', 'Blue Haven')
    await cli('boat', 'add', BOAT)
    expect((await cli('boat', 'list')).out).toContain('Blue Haven')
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
})
