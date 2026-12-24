import { DEFAULT_UNITS } from '../src/auth/units.ts'
import { VERSION } from '../src/version.ts'
import { Writable } from 'node:stream'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../src/auth/password.ts'
import { setPassword } from '../src/auth/users.ts'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { call, login, PASSWORD, USER } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { specExample } from './helpers/spec.ts'

let pool: Pool
let url: string
let close: () => Promise<void>

beforeAll(async () => {
  pool = await testPool()
  const server = await startServer(pool)
  url = server.url
  close = () => server.app.close()
})
afterAll(async () => {
  await close()
  await pool.end()
})
beforeEach(() => resetData(pool))

describe('passwords', () => {
  it('hashes with scrypt and a random salt', async () => {
    const a = await hashPassword('secret password')
    const b = await hashPassword('secret password')
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$[\w-]+\$[\w-]+$/)
    expect(a).not.toBe(b)
    expect(await verifyPassword('secret password', a)).toBe(true)
    expect(await verifyPassword('secret passwort', a)).toBe(false)
    expect(await verifyPassword('x', 'garbage')).toBe(false)
  })
})

describe('user CLI', () => {
  async function cli(argv: string[], secret = PASSWORD) {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, pool, (l) => out.push(l), (l) => err.push(l), async () => secret)
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  it('creates a user, changes the password (logging out its sessions), lists and deletes', async () => {
    expect((await cli(['user', 'set-password', USER])).out).toBe(`user ${USER} created`)
    const cookie = await login(url, pool)
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(200)

    const changed = await cli(['user', 'set-password', USER], 'another long password')
    expect(changed.out).toContain('sessions were logged out')
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(401)

    expect((await cli(['user', 'list'])).out).toContain(USER)
    expect((await cli(['user', 'delete', USER])).code).toBe(0)
    expect((await cli(['user', 'delete', USER])).code).toBe(1)
  })

  it('rejects short passwords and odd usernames', async () => {
    await expect(cli(['user', 'set-password', USER], 'short')).rejects.toThrow(/at least 10/)
    await expect(cli(['user', 'set-password', 'two words'])).rejects.toThrow(/username/)
  })

  it('stores only the hash', async () => {
    await cli(['user', 'set-password', USER])
    const { rows } = await pool.query('SELECT password_hash FROM users')
    expect(rows[0].password_hash).not.toContain(PASSWORD)
    expect(rows[0].password_hash.startsWith('scrypt$')).toBe(true)
  })
})

describe('session API', () => {
  it('logs in with an HttpOnly SameSite cookie, reports the user, logs out', async () => {
    await setPassword(pool, USER, PASSWORD)
    const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ user: { username: USER, units: DEFAULT_UNITS }, version: VERSION, suggestRoutes: false })
    const setCookie = res.headers.get('set-cookie')!
    expect(setCookie).toMatch(/^tellwind_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/)
    const cookie = setCookie.split(';')[0]!

    expect((await call(url, '/api/v1/session', { cookie })).body).toEqual({ user: { username: USER, units: DEFAULT_UNITS }, version: VERSION, suggestRoutes: false })

    const out = await call(url, '/api/v1/session', { method: 'DELETE', cookie })
    expect(out.status).toBe(204)
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0')
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(401)
  })

  it('a malformed session cookie is no session (401), not a server error', async () => {
    expect((await call(url, '/api/v1/session', { cookie: 'tellwind_session=%E0%A4%A' })).status).toBe(401)
  })

  it('stores only a hash of the session token', async () => {
    const cookie = await login(url, pool)
    const token = cookie.split('=')[1]!
    const { rows } = await pool.query('SELECT encode(token_hash, $1) AS h FROM sessions', ['hex'])
    expect(rows).toHaveLength(1)
    expect(rows[0].h).not.toContain(Buffer.from(token, 'base64url').toString('hex'))
  })

  it('answers wrong password and unknown user the same way', async () => {
    await setPassword(pool, USER, PASSWORD)
    const wrong = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: 'nope nope nope' } })
    const unknown = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'ghost', password: PASSWORD } })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(wrong.body).toEqual(unknown.body)
    expect(wrong.headers.get('set-cookie')).toBeNull()
  })

  it('400 for malformed login requests', async () => {
    expect((await call(url, '/api/v1/session', { method: 'POST', body: { username: USER } })).status).toBe(400)
    expect((await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: 'x', extra: 1 } })).status).toBe(400)
    const text = await call(url, '/api/v1/session', {
      method: 'POST',
      body: 'username=a&password=b',
      headers: { 'content-type': 'text/plain' },
    })
    expect(text.status).toBe(400)
  })

  it('changes the password: needs the current one, ends other sessions, keeps this device logged in', async () => {
    const cookie = await login(url, pool)
    // a second device (e.g. the phone); login() would reset the password and end the first session
    const phone = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
    const other = phone.headers.get('set-cookie')!.split(';')[0]!
    expect((await call(url, '/api/v1/session', { cookie: other })).status).toBe(200)
    const NEW = 'a brand new password'
    const res = await call(url, '/api/v1/session/password', {
      method: 'POST',
      cookie,
      body: { currentPassword: PASSWORD, newPassword: NEW },
    })
    expect(res.status).toBe(204)
    const fresh = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await call(url, '/api/v1/session', { cookie: fresh })).status).toBe(200)
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(401)
    expect((await call(url, '/api/v1/session', { cookie: other })).status).toBe(401)
    const oldLogin = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
    expect(oldLogin.status).toBe(401)
    const newLogin = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: NEW } })
    expect(newLogin.status).toBe(200)
  })

  it('password change: wrong current password 403, short new one 400, no session 401; nothing changes', async () => {
    const cookie = await login(url, pool)
    const change = (body: unknown, c: string | undefined = cookie) =>
      call(url, '/api/v1/session/password', { method: 'POST', ...(c ? { cookie: c } : {}), body })
    expect((await change({ currentPassword: 'not it at all', newPassword: 'a brand new password' })).status).toBe(403)
    expect((await change({ currentPassword: PASSWORD, newPassword: 'short' })).status).toBe(400)
    expect((await change({ currentPassword: PASSWORD })).status).toBe(400)
    expect((await change({ currentPassword: PASSWORD, newPassword: 'a brand new password' }, '')).status).toBe(401)
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(200)
    const again = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
    expect(again.status).toBe(200)
  })

  it('rejects expired sessions', async () => {
    const cookie = await login(url, pool)
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second'")
    expect((await call(url, '/api/v1/session', { cookie })).status).toBe(401)
  })

  it('limits failed login attempts per IP; successful ones do not count', async () => {
    const server = await startServer(pool, {}, false, undefined, { loginAttemptsPer5Min: 3 })
    try {
      await setPassword(pool, USER, PASSWORD)
      const good = () => call(server.url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
      for (let i = 0; i < 5; i++) expect((await good()).status).toBe(200)
      for (let i = 0; i < 3; i++) {
        expect((await call(server.url, '/api/v1/session', { method: 'POST', body: { username: 'a', password: 'b' } })).status).toBe(401)
      }
      const limited = await call(server.url, '/api/v1/session', { method: 'POST', body: { username: 'a', password: 'b' } })
      expect(limited.status).toBe(429)
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
      expect((await good()).status).toBe(429) // used up: the right password waits too
    } finally {
      await server.app.close()
    }
  })

  it('counts failed logins sent at the same time: only the limit gets a password check', async () => {
    const server = await startServer(pool, {}, false, undefined, { loginAttemptsPer5Min: 3 })
    try {
      await setPassword(pool, USER, PASSWORD)
      const wrong = () => call(server.url, '/api/v1/session', { method: 'POST', body: { username: USER, password: 'not-the-password' } })
      const results = await Promise.all(Array.from({ length: 8 }, wrong))
      expect(results.map((r) => r.status).sort()).toEqual([401, 401, 401, 429, 429, 429, 429, 429])
    } finally {
      await server.app.close()
    }
  })

  it('counts a wrong current password at the same time as other attempts', async () => {
    const server = await startServer(pool, {}, false, undefined, { loginAttemptsPer5Min: 3 })
    try {
      const cookie = await login(server.url, pool)
      const change = () =>
        call(server.url, '/api/v1/session/password', {
          method: 'POST',
          cookie,
          body: { currentPassword: 'not-the-password', newPassword: 'a-new-long-password' },
        })
      const results = await Promise.all(Array.from({ length: 6 }, change))
      expect(results.map((r) => r.status).sort()).toEqual([403, 403, 403, 429, 429, 429])
    } finally {
      await server.app.close()
    }
  })

  it('TRUST_PROXY=1: the client is the address the proxy added, not one the client wrote', async () => {
    const server = await startServer(pool, { trustProxy: 1 }, false, undefined, { loginAttemptsPer5Min: 3 })
    try {
      // a client writing a new X-Forwarded-For each time; the proxy appends the real address
      const attempt = (i: number) =>
        call(server.url, '/api/v1/session', {
          method: 'POST',
          body: { username: 'a', password: 'b' },
          headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.7` },
        })
      for (let i = 0; i < 3; i++) expect((await attempt(i)).status).toBe(401)
      expect((await attempt(99)).status).toBe(429)
    } finally {
      await server.app.close()
    }
  })

  it('sets Secure when served over HTTPS behind a proxy', async () => {
    const server = await startServer(pool, { trustProxy: true })
    try {
      await setPassword(pool, USER, PASSWORD)
      const res = await call(server.url, '/api/v1/session', {
        method: 'POST',
        body: { username: USER, password: PASSWORD },
        headers: { 'x-forwarded-proto': 'https' },
      })
      expect(res.headers.get('set-cookie')).toMatch(/; Secure$/)
    } finally {
      await server.app.close()
    }
  })
})

describe('protection', () => {
  it.each([
    '/api/v1/session',
    '/api/v1/boats',
    '/api/v1/boats/{boatId}',
    '/api/v1/boats/{boatId}/dashboard',
    '/api/v1/boats/{boatId}/events',
    '/api/v1/boats/{boatId}/tracks/months',
  ])('GET %s needs a session', async (template) => {
    const res = await call(url, template, { params: { boatId: '1' } })
    expect(res.status).toBe(401)
    expect(res.body).toMatchObject({ error: 'unauthorized' })
  })

  it('rejects cross-origin state changes, allows same-origin ones', async () => {
    await setPassword(pool, USER, PASSWORD)
    const body = { username: USER, password: PASSWORD }
    const evil = await call(url, '/api/v1/session', { method: 'POST', body, headers: { origin: 'https://evil.example' } })
    expect(evil.status).toBe(403)
    const host = new URL(url).host
    const same = await call(url, '/api/v1/session', { method: 'POST', body, headers: { origin: `http://${host}` } })
    expect(same.status).toBe(200)
  })

  it('the plugin ingest endpoint is exempt from the origin check', async () => {
    await upsertBoat(pool, specExample().boatId)
    const { token } = await createKey(pool, specExample().boatId)
    const res = await postIngest(url, specExample(), { token, encoding: 'identity' })
    expect(res.status).toBe(200)
  })

  it('never logs passwords or session cookies', async () => {
    let logs = ''
    const sink = new Writable({
      write(chunk, _e, cb) {
        logs += chunk.toString()
        cb()
      },
    })
    const server = await startServer(pool, {}, sink)
    try {
      const cookie = await login(server.url, pool)
      await call(server.url, '/api/v1/session', { cookie })
      await call(server.url, '/api/v1/session', { method: 'POST', body: { username: USER, password: 'wrong password!' } })
      // a password typed into the username field is not a username: not logged
      await call(server.url, '/api/v1/session', { method: 'POST', body: { username: 'Secret pass#1', password: 'x' } })
      expect(logs).toContain('"msg":"login"')
      expect(logs).toContain(`"username":"${USER}","msg":"login failed"`)
      expect(logs).toContain('"username":"(invalid)","msg":"login failed"')
      expect(logs).not.toContain('Secret pass#1')
      expect(logs).not.toContain(PASSWORD)
      expect(logs).not.toContain('wrong password!')
      expect(logs).not.toContain(cookie.split('=')[1]!)
    } finally {
      await server.app.close()
    }
  })
})
