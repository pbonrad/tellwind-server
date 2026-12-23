import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { call, EventStream, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

let pool: Pool
let url: string
let close: () => Promise<void>
let owner: string
let boatId: string

beforeAll(async () => {
  pool = await testPool()
  const server = await startServer(pool, {}, false, undefined, { live: { debounceMs: 20, pingMs: 100 } })
  url = server.url
  close = () => server.app.close()
})

afterAll(async () => {
  await close()
  await pool.end()
})

beforeEach(async () => {
  await resetData(pool)
  owner = await login(url, pool)
  boatId = ((await call(url, '/api/v1/boats', { cookie: owner, method: 'POST', body: { name: 'Blue Haven' } })).body as { id: string }).id
})

const cookieOf = (res: { headers: Headers }) => res.headers.get('set-cookie')!.split(';')[0]!
const tokenOf = (inviteUrl: string) => inviteUrl.split('/invite/')[1]!

async function invite(note?: string): Promise<{ id: string; url: string; token: string }> {
  const res = await call(url, '/api/v1/boats/{boatId}/invites', { cookie: owner, method: 'POST', params: { boatId }, body: note ? { note } : {} })
  expect(res.status).toBe(201)
  const body = res.body as { id: string; url: string }
  return { ...body, token: tokenOf(body.url) }
}

/** A new account joins through an invite; returns its session cookie. */
async function join(username = 'anna', password = 'a long crew password'): Promise<string> {
  const { token } = await invite()
  const res = await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token }, body: { username, password } })
  expect(res.status).toBe(201)
  return cookieOf(res)
}

const crew = async () => (await call(url, '/api/v1/boats/{boatId}/crew', { cookie: owner, params: { boatId } })).body as {
  owner: string
  members: Array<{ userId: string; username: string; active: boolean; manageable: boolean }>
  invites: Array<{ id: string; note: string | null }>
}

describe('invites', () => {
  it('the owner creates a link; anyone with it sees the boat and the owner, and joins with a new account', async () => {
    const inv = await invite('Anna')
    expect(inv.url).toMatch(new RegExp(`^${url}/invite/[A-Za-z0-9_-]{43}$`))
    expect((await crew()).invites).toEqual([expect.objectContaining({ id: inv.id, note: 'Anna' })])

    const info = await call(url, '/api/v1/invites/{token}', { params: { token: inv.token } })
    expect(info.body).toMatchObject({ boatName: 'Blue Haven', owner: 'skipper', user: null })

    const res = await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token: inv.token }, body: { username: 'anna', password: 'a long crew password' } })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ boatId, user: { username: 'anna' } })
    const anna = cookieOf(res)
    // logged in at once, and the boat is there as crew
    const boats = (await call(url, '/api/v1/boats', { cookie: anna })).body as { boats: Array<{ id: string; role: string; owner: string }> }
    expect(boats.boats).toEqual([expect.objectContaining({ id: boatId, role: 'crew', owner: 'skipper' })])
    // used up: the link works once
    expect((await call(url, '/api/v1/invites/{token}', { params: { token: inv.token } })).status).toBe(404)
    const c = await crew()
    expect(c.invites).toEqual([])
    expect(c.members).toEqual([expect.objectContaining({ username: 'anna', active: true, manageable: true })])
  })

  it('only the hash is stored; expired and withdrawn invites do not work', async () => {
    const a = await invite()
    const { rows } = await pool.query<{ token_hash: Buffer }>('SELECT token_hash FROM invites')
    expect(rows[0]!.token_hash.toString('utf8')).not.toContain(a.token)
    await pool.query("UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = $1", [a.id])
    expect((await call(url, '/api/v1/invites/{token}', { params: { token: a.token } })).status).toBe(404)
    expect((await crew()).invites).toEqual([])

    const b = await invite()
    expect((await call(url, '/api/v1/boats/{boatId}/invites/{inviteId}', { cookie: owner, method: 'DELETE', params: { boatId, inviteId: b.id } })).status).toBe(204)
    const res = await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token: b.token }, body: { username: 'x', password: 'a long crew password' } })
    expect(res.status).toBe(404)
  })

  it('a taken username or a short password is refused, and the invite still works', async () => {
    const { token } = await invite()
    const taken = await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token }, body: { username: 'skipper', password: 'a long crew password' } })
    expect(taken.status).toBe(409)
    const short = await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token }, body: { username: 'anna', password: 'short' } })
    expect(short.status).toBe(400)
    expect((await call(url, '/api/v1/invites/{token}', { params: { token } })).status).toBe(200)
  })

  it('someone logged in joins with their account; the owner and crew can not join again', async () => {
    await setPassword(pool, 'ben', 'bens long password')
    const ben = cookieOf(await call(url, '/api/v1/session', { method: 'POST', body: { username: 'ben', password: 'bens long password' } }))
    const { token } = await invite()
    expect((await call(url, '/api/v1/invites/{token}', { cookie: ben, params: { token } })).body).toMatchObject({ user: { username: 'ben' } })
    expect((await call(url, '/api/v1/invites/{token}', { method: 'POST', params: { token } })).status).toBe(401) // nobody logged in
    expect((await call(url, '/api/v1/invites/{token}', { cookie: owner, method: 'POST', params: { token } })).status).toBe(409)
    expect((await call(url, '/api/v1/invites/{token}', { cookie: ben, method: 'POST', params: { token } })).status).toBe(201)
    const again = await invite()
    expect((await call(url, '/api/v1/invites/{token}', { cookie: ben, method: 'POST', params: { token: again.token } })).status).toBe(409)
  })

  it('unknown tokens count like failed logins', async () => {
    const server = await startServer(pool, {}, false, undefined, { loginAttemptsPer5Min: 3 })
    try {
      for (let i = 0; i < 3; i++) {
        expect((await call(server.url, '/api/v1/invites/{token}', { params: { token: `unknown-token-number-${i}-xxxxxxxxxxxx` } })).status).toBe(404)
      }
      const { token } = await invite()
      expect((await call(server.url, '/api/v1/invites/{token}', { params: { token } })).status).toBe(429)
    } finally {
      await server.app.close()
    }
  })
})

describe('crew', () => {
  it('sees and uses the boat like the owner, except the owner things (403)', async () => {
    const anna = await join()
    const p = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie: anna, params: p })).status).toBe(200)
    expect((await call(url, '/api/v1/boats/{boatId}/trips', { cookie: anna, method: 'POST', params: p, body: { title: 'Summer', start: '2026-07-01T00:00:00Z', end: '2026-07-20T00:00:00Z' } })).status).toBe(201)
    for (const [template, method, body] of [
      ['/api/v1/boats/{boatId}', 'PATCH', { name: 'Mine now' }],
      ['/api/v1/boats/{boatId}/api-key', 'GET', undefined],
      ['/api/v1/boats/{boatId}/api-key', 'POST', undefined],
      ['/api/v1/boats/{boatId}/imports', 'GET', undefined],
      ['/api/v1/boats/{boatId}/imports/signalk', 'GET', undefined],
      ['/api/v1/boats/{boatId}/imports/signalk', 'POST', undefined],
      ['/api/v1/boats/{boatId}/imports/signalk/import', 'POST', { tracks: [{ start: '2026-07-01T00:00:00Z', end: '2026-07-02T00:00:00Z' }] }],
      ['/api/v1/boats/{boatId}/crew', 'GET', undefined],
      ['/api/v1/boats/{boatId}/invites', 'POST', {}],
    ] as const) {
      const res = await call(url, template, { cookie: anna, method, params: p, ...(body ? { body } : {}) })
      expect(res.status, `${method} ${template}`).toBe(403)
    }
  })

  it('crew does not count as owning a boat: a crew member may set up their own', async () => {
    const anna = await join()
    const res = await call(url, '/api/v1/boats', { cookie: anna, method: 'POST', body: { name: 'Annas boat' } })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ role: 'owner', owner: 'anna' })
    const boats = (await call(url, '/api/v1/boats', { cookie: anna })).body as { boats: Array<{ name: string; role: string }> }
    expect(boats.boats.map((b) => [b.name, b.role])).toEqual([['Annas boat', 'owner'], ['Blue Haven', 'crew']])
  })

  it('deactivated: sessions end, login is refused with a clear answer; reactivated: works again', async () => {
    const anna = await join()
    const { userId } = (await crew()).members[0]!
    const off = await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId }, body: { active: false } })
    expect(off.status).toBe(204)
    expect((await call(url, '/api/v1/boats', { cookie: anna })).status).toBe(401)
    const login = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'anna', password: 'a long crew password' } })
    expect(login.status).toBe(403)
    expect((login.body as { message: string }).message).toMatch(/deactivated/)
    // a wrong password still answers like any wrong password
    expect((await call(url, '/api/v1/session', { method: 'POST', body: { username: 'anna', password: 'wrong wrong wrong' } })).status).toBe(401)
    expect((await crew()).members[0]).toMatchObject({ active: false })

    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId }, body: { active: true } })
    expect((await call(url, '/api/v1/session', { method: 'POST', body: { username: 'anna', password: 'a long crew password' } })).status).toBe(200)
  })

  it('deleting a member who has only this boat deletes the account', async () => {
    await join()
    const { userId } = (await crew()).members[0]!
    expect((await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'DELETE', params: { boatId, userId } })).status).toBe(204)
    expect((await crew()).members).toEqual([])
    expect((await pool.query("SELECT 1 FROM users WHERE username = 'anna'")).rows).toEqual([])
  })

  it('a member with a boat of their own: only taken off this boat, not deactivated', async () => {
    const anna = await join()
    await call(url, '/api/v1/boats', { cookie: anna, method: 'POST', body: { name: 'Annas boat' } })
    const member = (await crew()).members[0]!
    expect(member.manageable).toBe(false)
    const off = await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId: member.userId }, body: { active: false } })
    expect(off.status).toBe(409)
    expect((await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'DELETE', params: { boatId, userId: member.userId } })).status).toBe(204)
    const boats = (await call(url, '/api/v1/boats', { cookie: anna })).body as { boats: Array<{ name: string }> }
    expect(boats.boats.map((b) => b.name)).toEqual(['Annas boat'])
    expect((await call(url, '/api/v1/boats/{boatId}', { cookie: anna, params: { boatId } })).status).toBe(404)
  })

  it("a member's share links go when they are deactivated or removed; others' links stay (review X3)", async () => {
    const hour = 3600_000
    const trip = async (cookie: string, title: string) =>
      ((await call(url, '/api/v1/boats/{boatId}/trips', {
        cookie,
        method: 'POST',
        params: { boatId },
        body: { title, description: '', start: new Date(Date.now() - hour).toISOString(), end: new Date(Date.now() + hour).toISOString() },
      })).body as { id: string }).id
    const share = async (cookie: string, tripId: string) => {
      const res = await call(url, '/api/v1/boats/{boatId}/trips/{tripId}/shares', { cookie, method: 'POST', params: { boatId, tripId }, body: {} })
      expect(res.status).toBe(201)
      return (res.body as { url: string }).url.split('/share/')[1]!
    }
    const opens = async (token: string) => (await call(url, '/api/v1/shared/{token}', { params: { token } })).status

    const anna = await join()
    const ownersLink = await share(owner, await trip(owner, 'Family'))
    const annasLink = await share(anna, await trip(anna, 'Friends'))
    const { userId } = (await crew()).members[0]!
    expect((await crew()).members[0]).toMatchObject({ shareLinks: 1 })
    expect(await opens(annasLink)).toBe(200)

    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId }, body: { active: false } })
    expect(await opens(annasLink)).toBe(404)
    expect(await opens(ownersLink)).toBe(200)
    expect((await crew()).members[0]).toMatchObject({ shareLinks: 0 })

    // someone with a boat of their own is only taken off this one: their links here go too
    const bob = await join('bob')
    await call(url, '/api/v1/boats', { cookie: bob, method: 'POST', body: { name: 'Bobs boat' } })
    const bobsLink = await share(bob, await trip(bob, 'Regatta'))
    const bobId = (await crew()).members.find((m) => m.username === 'bob')!.userId
    expect((await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'DELETE', params: { boatId, userId: bobId } })).status).toBe(204)
    expect(await opens(bobsLink)).toBe(404)
    expect(await opens(ownersLink)).toBe(200)
  })

  it('another owner can not see or manage this crew', async () => {
    await join()
    const { userId } = (await crew()).members[0]!
    await setPassword(pool, 'stranger', 'stranger long password')
    const stranger = cookieOf(await call(url, '/api/v1/session', { method: 'POST', body: { username: 'stranger', password: 'stranger long password' } }))
    expect((await call(url, '/api/v1/boats/{boatId}/crew', { cookie: stranger, params: { boatId } })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: stranger, method: 'DELETE', params: { boatId, userId } })).status).toBe(404)
  })

  it("a member's open live dashboard ends when they are taken off the boat", async () => {
    const anna = await join()
    const stream = await EventStream.open(`${url}/api/v1/boats/${boatId}/events`, anna)
    await stream.next('dashboard')
    const { userId } = (await crew()).members[0]!
    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'DELETE', params: { boatId, userId } })
    await stream.closed()
  })
})
