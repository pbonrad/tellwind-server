import { readFileSync } from 'node:fs'
import { createECDH, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { NOTIFY_SWITCHES, SWITCH_OF, VISITOR_KINDS, type NotifyKind } from '../src/notify/events.ts'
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

  it('a device subscribes, changes its switches, is found by its endpoint and unsubscribes', async () => {
    const sub = browserSubscription()
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).status).toBe(404)
    const put = await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: sub, switches: ['boat', 'passages'] } })
    expect(put).toMatchObject({ status: 200, body: { switches: ['passages', 'boat'] } })
    await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: sub, switches: ['boat'] } })
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).body).toEqual({ switches: ['boat'] })
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(1)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'DELETE', query: { endpoint: sub.endpoint } })).status).toBe(204)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, query: { endpoint: sub.endpoint } })).status).toBe(404)
  })

  it('refuses http endpoints, unknown kinds and strangers', async () => {
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription('http://push.example/x'), switches: ['boat'] } })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription(), switches: ['engine'] } })).status).toBe(400)
    expect((await call(url, '/api/v1/boats/{boatId}/push', { params, method: 'PUT', body: { subscription: browserSubscription(), switches: ['boat'] } })).status).toBe(401)
    await setPassword(pool, 'stranger', PASSWORD)
    const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'stranger', password: PASSWORD } })
    const other = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await call(url, '/api/v1/boats/{boatId}/push', { cookie: other, params, method: 'PUT', body: { subscription: browserSubscription(), switches: ['boat'] } })).status).toBe(404)
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie: other, params })).status).toBe(404)
  })

  it('the owner switches the server channels, both on at first', async () => {
    const params = { boatId }
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params })).body).toEqual({
      serverChannels: true,
      switches: { passages: true, boat: true },
      weather: { gustKn: 25, thunder: true },
    })
    for (const which of NOTIFY_SWITCHES) {
      for (const on of [true, false]) {
        const res = await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { switches: { [which]: on } } })
        expect(res, which).toMatchObject({ status: 200, body: { switches: { [which]: on } } })
      }
    }
    for (const body of [{ switches: { offline: true } }, { events: { offline: true } }]) {
      expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body })).status).toBe(400)
    }
    const w = await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { weather: { gustKn: 30 } } })
    expect(w.body).toMatchObject({ switches: { passages: false, boat: false }, weather: { gustKn: 30, thunder: true } })
    expect((await call(url, '/api/v1/boats/{boatId}/notify', { cookie, params, method: 'PUT', body: { weather: { gustKn: 5 } } })).status).toBe(400)
  })
})

describe('Web Push (dispatcher)', () => {
  const userId = async () => (await pool.query<{ id: string }>(`SELECT id::text FROM users WHERE username = 'skipper'`)).rows[0]!.id
  const subscribe = async (switches: string[], endpoint?: string) => {
    const sub = browserSubscription(endpoint)
    await pool.query(
      `INSERT INTO push_subscriptions (boat_id, user_id, endpoint, p256dh, auth, origin, switches) VALUES ($1, $2, $3, $4, $5, 'https://boat.example', $6)`,
      [boatId, await userId(), sub.endpoint, sub.keys.p256dh, sub.keys.auth, switches],
    )
    return sub
  }

  it('refuses push addresses inside the server\'s network (owner and visitors)', async () => {
    const params = { boatId }
    for (const endpoint of ['https://10.0.0.1/x', 'https://[::1]/x', 'https://nas.local/x', 'https://router/x']) {
      const res = await call(url, '/api/v1/boats/{boatId}/push', { cookie, params, method: 'PUT', body: { subscription: browserSubscription(endpoint), switches: ['boat'] } })
      expect(res.status, endpoint).toBe(400)
    }
    const hour = 3600_000
    const tripId = await createTrip(pool, boatId, { title: 'Summer', start: new Date(Date.now() - hour).toISOString(), end: new Date(Date.now() + hour).toISOString() })
    const share = await createShare(pool, boatId, { tripId }, null, true, new Date(Date.now() - hour))
    const visitor = await call(url, '/api/v1/shared/{token}/push', {
      params: { token: share.token },
      method: 'PUT',
      body: { subscription: browserSubscription('https://192.168.1.1/x') },
    })
    expect(visitor.status).toBe(400)
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0)
  })

  it('checks the address again before sending: a host now pointing inside is dropped; no redirects', async () => {
    await subscribe(['passages'], 'https://push.example/a')
    await subscribe(['passages'], 'https://moved.example/b')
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

  it('encrypts for each device with the switch on, signs with VAPID, drops gone ones', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = []
    const fake = (async (u: string, init: RequestInit) => {
      calls.push({ url: String(u), headers: init.headers as Record<string, string>, body: init.body as Buffer })
      return new Response(null, { status: String(u).endsWith('/gone') ? 410 : 201 })
    }) as unknown as typeof fetch
    await subscribe(['passages'], 'https://push.example/a')
    await subscribe(['passages'], 'https://push.example/gone')
    await subscribe(['boat'], 'https://push.example/c')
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

  it('only those who have, or have not, the other switch on (a weather warning during a watched passage)', async () => {
    const calls: string[] = []
    const fake = (async (u: string) => {
      calls.push(String(u))
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch
    await subscribe(['boat'], 'https://push.example/weather')
    await subscribe(['boat', 'passages'], 'https://push.example/both')
    const push = new WebPush({ pool, log: quiet, fetch: fake, resolve: publicHost })
    const event = { kind: 'weather', warning: { kind: 'thunder', from: new Date().toISOString(), to: new Date().toISOString(), peakAt: new Date().toISOString(), gust: null, direction: null } } as const
    const to = async (audience?: Parameters<typeof push.send>[2]) => {
      await push.send({ id: boatId, name: 'Blue Haven' }, event, audience)
      return calls.splice(0).map((u) => u.split('/').at(-1)).sort()
    }
    expect(await to()).toEqual(['both', 'weather'])
    expect(await to({ switch: 'passages', on: false })).toEqual(['weather'])
    expect(await to({ switch: 'passages', on: true })).toEqual(['both'])
  })

  it('tries again only where it failed, while still wanted; a newer message replaces a waiting one', async () => {
    let down = true
    const calls: string[] = []
    const fake = (async (u: string) => {
      calls.push(String(u).split('/').at(-1)!)
      return new Response(null, { status: down && String(u).endsWith('/b') ? 503 : 201 })
    }) as unknown as typeof fetch
    await subscribe(['boat'], 'https://push.example/a')
    await subscribe(['boat'], 'https://push.example/b')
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
    await pool.query(`UPDATE push_subscriptions SET switches = '{passages}'`)
    expect(await retry(2)).toEqual([])

    // gives up after about two hours
    await pool.query(`UPDATE push_subscriptions SET switches = '{boat}'`)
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
    await subscribe(['passages'])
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

  it('while the trip is on: all visitors may hear of, nothing else; a past trip refuses; the link\'s page is the target', async () => {
    const share = await tripShare(HOUR, HOUR)
    const sub = browserSubscription()
    const params = { token: share.token }
    expect((await call(url, '/api/v1/shared/{token}/push', { params, query: { endpoint: sub.endpoint } })).status).toBe(404)
    expect((await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: sub } })).status).toBe(204)
    expect((await call(url, '/api/v1/shared/{token}/push', { params, query: { endpoint: sub.endpoint } })).status).toBe(204)
    // no choice, and so no way to ask for what is the owner's
    expect((await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: sub, switches: ['boat'] } })).status).toBe(400)

    const past = await tripShare(5 * HOUR, -HOUR)
    expect((await call(url, '/api/v1/shared/{token}/push', { params: { token: past.token }, method: 'PUT', body: { subscription: sub } })).status).toBe(409)
    expect((await call(url, '/api/v1/shared/{token}/push', { params: { token: 'x'.repeat(22) }, method: 'PUT', body: { subscription: sub } })).status).toBe(404)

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
    await call(url, '/api/v1/shared/{token}/push', { params: { token: share.token }, method: 'PUT', body: { subscription: sub } })
    const own = browserSubscription()
    const { rows } = await pool.query('SELECT id FROM users LIMIT 1')
    await pool.query(`INSERT INTO push_subscriptions (boat_id, user_id, endpoint, p256dh, auth, origin, switches) VALUES ($1, $2, $3, $4, $5, 'https://boat.example', '{passages}')`, [boatId, rows[0].id, own.endpoint, own.keys.p256dh, own.keys.auth])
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
    await call(url, '/api/v1/shared/{token}/push', { params: { token: share.token }, method: 'PUT', body: { subscription: browserSubscription() } })
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
       VALUES ($1, now() - interval '2 hours', now(), 'LINESTRING(10 54, 10 54.1)', 2, 11000, 'POINT(10 54)', 'POINT(10 54.1)', false) RETURNING id::text`,
      [boatId],
    )
    const track = await createShare(pool, boatId, { trackId: rows[0]!.id }, null)
    await call(url, '/api/v1/shared/{token}/push', { params: { token: track.token }, method: 'PUT', body: { subscription: browserSubscription() } })
    const sent: string[] = []
    class Spy extends WebPush {
      override async deliver(_rows: never, payload: { url: string; title: string }) {
        sent.push(`${payload.url.split('/')[1]}: ${payload.title}`)
        return []
      }
    }
    const push = new Spy({ pool, log: quiet })
    const event = { kind: 'boundFor' as const, place: { name: 'Marstal', country: 'DK' } }
    await push.send({ id: boatId, name: 'Blue Haven' }, { ...event, outlook: { level: 3, warnings: [], arrive: null } })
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
      await saveVisitorSubscription(pool, { boatId, shareId: share.id, sub: browserSubscription(), origin: 'https://boat.example' })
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
      await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: browserSubscription() } })
    }
    expect(await pruneVisitorSubscriptions(pool, new Date())).toBe(0)
    expect(await pruneVisitorSubscriptions(pool, new Date(Date.now() + 2 * HOUR))).toBe(3)
    await call(url, '/api/v1/shared/{token}/push', { params, method: 'PUT', body: { subscription: browserSubscription() } })
    await pool.query('DELETE FROM share_links WHERE id = $1', [share.id])
    expect((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0)
  })
})

describe('switches instead of boxes (migration 0084)', () => {
  it('a switch is on where one of its kinds was; nothing ticked is off; visitors stay', async () => {
    const sql = readFileSync(new URL('../migrations/0084_notify_switches.sql', import.meta.url), 'utf8')
    // before the transaction, which locks the tables
    const share = await createShare(pool, boatId, { tripId: await createTrip(pool, boatId, { title: 'Summer', start: new Date(Date.now() - 3600_000).toISOString(), end: new Date(Date.now() + 3600_000).toISOString() }) }, null)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // as it was before
      await client.query(`ALTER TABLE push_subscriptions DROP COLUMN switches, ADD COLUMN events text[] NOT NULL DEFAULT '{}'`)
      await client.query('ALTER TABLE boats DROP COLUMN notify_switches, ADD COLUMN notify_events jsonb')
      const user = (await client.query(`SELECT id FROM users LIMIT 1`)).rows[0].id
      const add = (name: string, events: string[], visitor = false) =>
        client.query(`INSERT INTO push_subscriptions (boat_id, user_id, share_link_id, endpoint, p256dh, auth, origin, events) VALUES ($1, $2, $3, $4, 'p', 'a', 'https://boat.example', $5)`, [boatId, visitor ? null : user, visitor ? share.id : null, name, events])
      await add('early', ['offline', 'online', 'departed', 'arrived', 'batteryLow', 'weather'])
      await add('battery', ['batteryLow'])
      await add('border', ['borderCrossed'])
      await add('none', [])
      await add('visitor', ['arrived'], true)
      const choices: Array<[object | null, object | null]> = [
        [null, null],
        [{ online: false }, { passages: true, boat: true }],
        [{ departed: false, arrived: false, noDestination: false }, { passages: false, boat: true }],
        [{ departed: false, arrived: false, noDestination: false, boundFor: true }, { passages: true, boat: true }],
        [{ offline: false, online: false, batteryLow: false, weather: false }, { passages: true, boat: false }],
      ]
      const ids: string[] = []
      for (const [events] of choices) ids.push((await client.query('INSERT INTO boats (notify_events) VALUES ($1) RETURNING id::text', [events && JSON.stringify(events)])).rows[0].id)
      await client.query(sql)
      const { rows } = await client.query('SELECT endpoint, switches FROM push_subscriptions ORDER BY endpoint')
      expect(rows).toEqual([
        { endpoint: 'battery', switches: ['boat'] },
        { endpoint: 'border', switches: ['passages'] },
        { endpoint: 'early', switches: ['passages', 'boat'] },
        { endpoint: 'visitor', switches: [] },
      ])
      const boats = await client.query('SELECT notify_switches AS s FROM boats WHERE id = ANY ($1::bigint[]) ORDER BY id', [ids])
      expect(boats.rows.map((b) => b.s)).toEqual(choices.map(([, switches]) => switches))
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('visitors only ever hear of passages', () => {
    expect(VISITOR_KINDS.every((k: NotifyKind) => SWITCH_OF[k] === 'passages')).toBe(true)
  })
})
