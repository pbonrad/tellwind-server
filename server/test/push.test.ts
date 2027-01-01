import { createECDH, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { NOTIFY_KINDS } from '../src/notify/events.ts'
import { pruneVisitorSubscriptions, tagFor, vapidKeys, vapidSubject, WebPush, saveVisitorSubscription } from '../src/notify/push.ts'
import { createShare } from '../src/shares/shares.ts'
import { createTrip } from '../src/trips/trips.ts'
import { call, login, PASSWORD } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { publicHost, startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000p1'
const quiet = { info() {}, warn() {} }

/** A browser's subscription with real keys (the library encrypts for them). */
function browserSubscription(endpoint = `https://push.example/${randomBytes(8).toString('hex')}`) {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { endpoint, expirationTime: null, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }
}

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string

beforeAll(async () => {
  pool = await testPool()
  ;({ app, url } = await startServer(pool, { notifyUrls: ['ntfy://topic'] }))
})
afterAll(async () => {
  await app.close()
  await pool.end()
})
beforeEach(async () => {
  await resetData(pool)
  await pool.query('DELETE FROM push_subscriptions')
  boatId = (await upsertBoat(pool, BOAT)).id
  await pool.query(`UPDATE boats SET name = 'Blue Haven' WHERE id = $1`, [boatId])
  cookie = await login(url, pool)
})

describe('Web Push (API)', () => {
  it('the VAPID key is made once and served publicly', async () => {
    const a = await call(url, '/api/v1/push/key')
    expect(a.status).toBe(200)
    expect((a.body as { publicKey: string }).publicKey).toBe((await vapidKeys(pool)).publicKey)
    expect((await call(url, '/api/v1/push/key')).body).toEqual(a.body)
  })

  it('a device subscribes, changes its events, is found by its endpoint and unsubscribes', async () => {
    const sub = browserSubscription()
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).status).toBe(404)
    const put = await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: sub, events: ['arrived', 'departed'] } })
    expect(put).toMatchObject({ status: 200, body: { events: ['departed', 'arrived'] } })
    await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: sub, events: ['offline'] } })
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).body).toEqual({ events: ['offline'] })
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(1)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'DELETE', query: { endpoint: sub.endpoint } })).status).toBe(204)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).status).toBe(404)
  })

  it('refuses http endpoints, unknown kinds and strangers', async () => {
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription('http://push.example/x'), events: [] } })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription(), events: ['engineOn'] } })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { params, method: 'PUT', body: { subscription: browserSubscription(), events: [] } })).status).toBe(401)
    await setPassword(pool, 'stranger', PASSWORD)
    const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'stranger', password: PASSWORD } })
    const other = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie: other, params, method: 'PUT', body: { subscription: browserSubscription(), events: [] } })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie: other, params })).status).toBe(404)
  })

  it('the owner chooses the server channels\' events', async () => {
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params })).body).toEqual({
      // the border crossing (0.23) and the passage are off until the owner chooses it
      serverChannels: true,
      events: { offline: true, online: true, departed: true, arrived: true, batteryLow: true, weather: true, noDestination: true, borderCrossed: false, passageOutlook: false, passageWorse: false, boundFor: false },
      weather: { gustKn: 25, thunder: true },
    })
    const put = await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { events: { online: false } } })
    expect(put.body).toMatchObject({ events: { offline: true, online: false } })
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { events: { engine: true } } })).status).toBe(400)
    // every kind can be switched (noDestination and borderCrossed were refused until 2026-12-23)
    for (const kind of NOTIFY_KINDS) {
      for (const on of [true, false]) {
        const res = await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { events: { [kind]: on } } })
        expect(res, kind).toMatchObject({ status: 200, body: { events: { [kind]: on } } })
      }
    }
    const w = await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { weather: { gustKn: 30 } } })
    expect(w.body).toMatchObject({ events: { online: false }, weather: { gustKn: 30, thunder: true } })
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { weather: { gustKn: 5 } } })).status).toBe(400)
  })
})

describe('Web Push (dispatcher)', () => {
  const userId = async () => (await pool.query<{ id: string }>(`SELECT id::text FROM users WHERE username = 'skipper'`)).rows[0]!.id
  const subscribe = async (events: string[], endpoint?: string) => {
    const sub = browserSubscription(endpoint)
    await pool.query(
      `INSERT INTO push_subscriptions (boat_id, user_id, endpoint, p256dh, auth, origin, events) VALUES ($1, $2, $3, $4, $5, 'https://boat.example', $6)`,
      [boatId, await userId(), sub.endpoint, sub.keys.p256dh, sub.keys.auth, events],
    )
    return sub
  }

  it('refuses push addresses inside the server\'s network (owner and visitors)', async () => {
    const params = { boatId }
    for (const endpoint of ['https://10.0.0.1/x', 'https://[::1]/x', 'https://nas.local/x', 'https://router/x']) {
      const res = await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription(endpoint), events: [] } })
      expect(res.status, endpoint).toBe(400)
    }
    const hour = 3600_000
    const tripId = await createTrip(pool, boatId, { title: 'Summer', start: new Date(Date.now() - hour).toISOString(), end: new Date(Date.now() + hour).toISOString() })
    const share = await createShare(pool, boatId, { tripId }, null, true, new Date(Date.now() - hour))
    const visitor = await call(url, '/api/v1/shared/{token}/push', {
      params: { token: share.token },
      method: 'PUT',
      body: { subscription: browserSubscription('https://192.168.1.1/x'), events: ['arrived'] },
    })
    expect(visitor.status).toBe(400)
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0)
  })

  it('checks the address again before sending: a host now pointing inside is dropped; no redirects', async () => {
    await subscribe(['departed'], 'https://push.example/a')
    await subscribe(['departed'], 'https://moved.example/b')
    const inits: RequestInit[] = []
    const fake = (async (_u: string, init: RequestInit) => {
      inits.push(init)
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    const resolve = async (host: string) => (host === 'moved.example' ? ['192.168.1.20'] : ['93.184.215.14'])
    await new WebPush({ pool, log: quiet, fetch: fake, resolve }).send({ id: boatId, name: 'Blue Haven' }, { kind: 'departed', place: null })
    expect(inits).toHaveLength(1)
    expect(inits[0]!.redirect).toBe('error')
    const left = await pool.query('SELECT endpoint FROM push_subscriptions')
    expect(left.rows).toEqual([{ endpoint: 'https://push.example/a' }])
  })

  it('encrypts for each device that chose the event, signs with VAPID, drops gone ones', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = []
    const fake = (async (u: string, init: RequestInit) => {
      calls.push({ url: String(u), headers: init.headers as Record<string, string>, body: init.body as Buffer })
      return new Response(null, { status: String(u).endsWith('/gone') ? 410 : 201 })
    }) as unknown as typeof fetch
    await subscribe(['departed'], 'https://push.example/a')
    await subscribe(['departed'], 'https://push.example/gone')
    await subscribe(['offline'], 'https://push.example/c')
    await new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost }).send({ id: boatId, name: 'Blue Haven' }, { kind: 'departed', place: { name: 'Kiel', country: 'DE' } })
    expect(calls.map((c) => c.url).sort()).toEqual(['https://push.example/a', 'https://push.example/gone'])
    const keys = await vapidKeys(pool)
    expect(calls[0]!.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '43200', Urgency: 'normal' })
    expect(calls[0]!.headers.Authorization).toMatch(new RegExp(`^vapid t=.+, k=${keys.publicKey}$`))
    expect(calls[0]!.body.length).toBeGreaterThan(100)
    const left = await pool.query('SELECT endpoint, last_ok_at IS NOT NULL AS ok FROM push_subscriptions ORDER BY endpoint')
    expect(left.rows).toEqual([
      { endpoint: 'https://push.example/a', ok: true },
      { endpoint: 'https://push.example/c', ok: false },
    ])
  })

  it('only those who have, or have not, chosen another kind too (a weather warning during a watched passage)', async () => {
    const calls: string[] = []
    const fake = (async (u: string) => {
      calls.push(String(u))
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    await subscribe(['weather'], 'https://push.example/weather')
    await subscribe(['weather', 'passageWorse'], 'https://push.example/both')
    const push = new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost })
    const event = { kind: 'weather', warning: { kind: 'thunder', from: new Date().toISOString(), to: new Date().toISOString(), peakAt: new Date().toISOString(), gust: null, direction: null } } as const
    const to = async (audience?: Parameters<typeof push.send>[2]) => {
      await push.send({ id: boatId, name: 'Blue Haven' }, event, audience)
      return calls.splice(0).map((u) => u.split('/').at(-1)).sort()
    }
    expect(await to()).toEqual(['both', 'weather'])
    expect(await to({ kind: 'passageWorse', on: false })).toEqual(['weather'])
    expect(await to({ kind: 'passageWorse', on: true })).toEqual(['both'])
  })

  it('tries again only where it failed, while still wanted; a newer message replaces a waiting one', async () => {
    let down = true
    const calls: string[] = []
    const fake = (async (u: string) => {
      calls.push(String(u).split('/').at(-1)!)
      return new Response(null, { status: down && String(u).endsWith('/b') ? 503 : 201 })
    }) as unknown as typeof fetch
    await subscribe(['offline', 'online'], 'https://push.example/a')
    await subscribe(['offline', 'online'], 'https://push.example/b')
    const push = new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost })
    const boat = { id: boatId, name: 'Blue Haven' }
    const start = Date.now()
    const retry = async (minutes: number) => {
      calls.length = 0
      await push.retry(new Date(start + minutes * 60_000 + 5_000))
      return [...calls]
    }
    await push.send(boat, { kind: 'offline', lastSeenAt: null })
    expect(calls.sort()).toEqual(['a', 'b'])
    expect(await retry(0)).toEqual([])
    expect(await retry(1)).toEqual(['b'])
    expect(await retry(2)).toEqual([]) // now 5 minutes later
    down = false
    await push.send(boat, { kind: 'online' }) // reached: "offline" must not follow
    expect(await retry(10)).toEqual([])

    down = true
    await push.send(boat, { kind: 'offline', lastSeenAt: null })
    down = false
    expect(await retry(2)).toEqual(['b'])
    expect(await retry(200)).toEqual([])

    down = true
    await push.send(boat, { kind: 'offline', lastSeenAt: null })
    await pool.query(`UPDATE push_subscriptions SET events = '{}'`)
    expect(await retry(2)).toEqual([])

    // who wants only "offline" does not get it once the boat is back
    await pool.query(`UPDATE push_subscriptions SET events = '{offline}'`)
    await push.send(boat, { kind: 'offline', lastSeenAt: null })
    await push.send(boat, { kind: 'online' })
    expect(await retry(2)).toEqual([])

    // gives up after about two hours
    await pool.query(`UPDATE push_subscriptions SET events = '{offline}'`)
    await push.send(boat, { kind: 'offline', lastSeenAt: null })
    let tries = 0
    for (let m = 1; m < 300; m++) tries += (await retry(m)).length
    expect(tries).toBe(5)
  })

  it('a user who left the crew or was deactivated gets nothing', async () => {
    const calls: string[] = []
    const fake = (async (u: string) => {
      calls.push(String(u))
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    await subscribe(['arrived'])
    await pool.query('UPDATE boats SET user_id = NULL WHERE id = $1', [boatId])
    await new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost }).send({ id: boatId, name: 'Blue Haven' }, { kind: 'arrived', place: null })
    expect(calls).toEqual([])
  })

  it('VAPID subject: the https address, else the project page', () => {
    expect(vapidSubject('https://boat.example')).toBe('https://boat.example')
    expect(vapidSubject('http://192.168.1.5:3000')).toBe('https://github.com/pbonrad/tellwind-server')
    expect(vapidSubject('https://localhost:3000')).toBe('https://github.com/pbonrad/tellwind-server')
  })
})

describe('Web Push for visitors of a share link', () => {
  const HOUR = 3600_000
  const tripShare = async (startAgo: number, endIn: number) => {
    const tripId = await createTrip(pool, boatId, {
      title: 'Summer',
      start: new Date(Date.now() - startAgo).toISOString(),
      end: new Date(Date.now() + endIn).toISOString(),
    })
    return createShare(pool, boatId, { tripId }, null, true, new Date(Date.now() - startAgo))
  }

  it('while the trip is on: departed and arrived only; a past trip refuses; the link\'s page is the target', async () => {
    const share = await tripShare(HOUR, HOUR)
    const sub = browserSubscription()
    const params = { token: share.token }
    const put = await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: sub, events: ['offline', 'arrived', 'departed', 'batteryLow'] } })
    expect(put).toMatchObject({ status: 200, body: { events: ['departed', 'arrived'] } })
    expect((await call(url, '/api/v1/shared/{token}/push', { params, query: { endpoint: sub.endpoint } })).body).toEqual({ events: ['departed', 'arrived'] })

    const past = await tripShare(5 * HOUR, -HOUR)
    expect((await call(url, '/api/v1/shared/{token}/push', { params: { token: past.token }, method: 'PUT', body: { subscription: sub, events: ['arrived'] } })).status).toBe(409)
    expect((await call(url, '/api/v1/shared/{token}/push', { params: { token: 'x'.repeat(22) }, method: 'PUT', body: { subscription: sub, events: ['arrived'] } })).status).toBe(404)

    const bodies: string[] = []
    const fake = (async (u: string) => {
      bodies.push(String(u))
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    const push = new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost })
    await push.send({ id: boatId, name: 'Blue Haven' }, { kind: 'batteryLow', battery: 'house', stateOfCharge: 0.2 })
    expect(bodies).toEqual([])
    await push.send({ id: boatId, name: 'Blue Haven' }, { kind: 'arrived', place: null })
    expect(bodies).toEqual([sub.endpoint])

    expect((await call(url, '/api/v1/shared/{token}/push', { params, method: 'DELETE', query: { endpoint: sub.endpoint } })).status).toBe(204)
    expect((await call(url, '/api/v1/shared/{token}/push', { params, query: { endpoint: sub.endpoint } })).status).toBe(404)
  })

  it('"left" tells visitors when the boat will be there, owner and crew only how far (2026-12-24)', async () => {
    const share = await tripShare(HOUR, HOUR)
    const sub = browserSubscription()
    await call(url, '/api/v1/shared/{token}/push', { params: { token: share.token }, method: 'PUT', body: { subscription: sub, events: ['departed'] } })
    const own = browserSubscription()
    const { rows } = await pool.query('SELECT id FROM users LIMIT 1')
    await pool.query(`INSERT INTO push_subscriptions (boat_id, user_id, endpoint, p256dh, auth, origin, events) VALUES ($1, $2, $3, $4, $5, 'https://boat.example', '{departed}')`, [boatId, rows[0].id, own.endpoint, own.keys.p256dh, own.keys.auth])
    const sent: string[] = []
    class Spy extends WebPush {
      override async deliver(_rows: never, payload: { url: string; body: string }) {
        sent.push(`${payload.url.split('/')[1]}: ${payload.body}`)
        return []
      }
    }
    const ahead = { distance: 45 * 1852, arrive: new Date(Date.now() + 9 * 3600_000) }
    await new Spy({ pool, log: quiet }).send({ id: boatId, name: 'Blue Haven' }, { kind: 'departed', place: null, destination: { name: 'Laboe', country: 'DE' }, ahead })
    expect(sent).toEqual(['boats: To Laboe, 45 nm to go.', 'share: To Laboe, 45 nm, there in about 9 hours.'])
  })

  it('another destination reaches visitors once, without the outlook, which only owner and crew get; on a track too', async () => {
    const share = await tripShare(HOUR, HOUR)
    await call(url, '/api/v1/shared/{token}/push', { params: { token: share.token }, method: 'PUT', body: { subscription: browserSubscription(), events: ['boundFor', 'passageOutlook'] } })
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
       VALUES ($1, now() - interval '2 hours', now(), 'LINESTRING(10 54, 10 54.1)', 2, 11000, 'POINT(10 54)', 'POINT(10 54.1)', false) RETURNING id::text`,
      [boatId],
    )
    const track = await createShare(pool, boatId, { trackId: rows[0]!.id }, null)
    await call(url, '/api/v1/shared/{token}/push', { params: { token: track.token }, method: 'PUT', body: { subscription: browserSubscription(), events: ['boundFor'] } })
    const sent: string[] = []
    class Spy extends WebPush {
      override async deliver(_rows: never, payload: { url: string; title: string }) {
        sent.push(`${payload.url.split('/')[1]}: ${payload.title}`)
        return []
      }
    }
    const push = new Spy({ pool, log: quiet })
    const event = { kind: 'boundFor' as const, place: { name: 'Marstal', country: 'DK' } }
    await push.send({ id: boatId, name: 'Blue Haven' }, { ...event, outlook: { level: 3, warnings: [], arrive: null } }, { kind: 'passageOutlook', on: true })
    expect(sent).toEqual([])
    await push.send({ id: boatId, name: 'Blue Haven' }, event, { kind: 'passageOutlook', on: false })
    expect(sent).toEqual(['share: Now bound for Marstal', 'share: Now bound for Marstal'])
  })

  it('another country reaches the visitors of a shared track under way, not of one finished long ago', async () => {
    for (const hoursAgo of [0, 5]) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
         VALUES ($1, now() - make_interval(hours => $2 + 2), now() - make_interval(hours => $2), 'LINESTRING(10 54, 10 54.1)', 2, 11000, 'POINT(10 54)', 'POINT(10 54.1)', false)
         RETURNING id::text`,
        [boatId, hoursAgo],
      )
      const share = await createShare(pool, boatId, { trackId: rows[0]!.id }, null)
      await saveVisitorSubscription(pool, { boatId, shareId: share.id, sub: browserSubscription(), origin: 'https://boat.example', events: ['borderCrossed'] })
    }
    const sent: string[] = []
    class Spy extends WebPush {
      override async deliver(rows: unknown[], payload: { url: string; title: string }) {
        sent.push(`${payload.url.split('/')[1]}: ${payload.title} (${rows.length})`)
        return []
      }
    }
    await new Spy({ pool, log: quiet }).send({ id: boatId, name: 'Blue Haven' }, { kind: 'borderCrossed', from: 'DE', to: 'DK' })
    expect(sent).toEqual(['share: Blue Haven is in Denmark 🇩🇰 (1)'])
  })

  it('two warnings or two batteries never replace each other; offline and online do', () => {
    expect(tagFor('1', 'weather', 'gusts')).not.toBe(tagFor('1', 'weather', 'thunder'))
    expect(tagFor('1', 'batteryLow', 'house')).not.toBe(tagFor('1', 'batteryLow', 'starter'))
    expect(tagFor('1', 'offline')).toBe(tagFor('1', 'online'))
  })

  it('ends with the trip, the link\'s expiry or the link', async () => {
    const share = await tripShare(HOUR, HOUR)
    const params = { token: share.token }
    for (let i = 0; i < 3; i++) {
      await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: browserSubscription(), events: ['arrived'] } })
    }
    expect(await pruneVisitorSubscriptions(pool, new Date())).toBe(0)
    expect(await pruneVisitorSubscriptions(pool, new Date(Date.now() + 2 * HOUR))).toBe(3)
    await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: browserSubscription(), events: ['arrived'] } })
    await pool.query('DELETE FROM share_links WHERE id = $1', [share.id])
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0)
  })
})
