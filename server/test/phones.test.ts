import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { maskShareTokens } from '../src/app.ts'
import type { Pool } from '../src/db.ts'
import { createKeyFor, replaceKey } from '../src/keys.ts'
import { parseTime } from '../src/phones/routes.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'

let pool: Pool
let url: string
let close: () => Promise<void>
let owner: string
let boatId: string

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

beforeEach(async () => {
  await resetData(pool)
  owner = await login(url, pool)
  boatId = ((await call(url, '/api/v1/boats', { cookie: owner, method: 'POST', body: { name: 'Blue Haven' } })).body as { id: string }).id
})

const T0 = Date.UTC(2026, 5, 1, 10, 0, 0)
const iso = (ms: number) => new Date(ms).toISOString()

const setSource = (source: string, cookie = owner) =>
  call(url, '/api/v1/boats/{boatId}/source', { cookie, method: 'PUT', params: { boatId }, body: { source } })

async function addPhone(app: 'traccar' | 'owntracks', cookie = owner, name = 'My phone'): Promise<{ token: string; id: string }> {
  const res = await call(url, '/api/v1/boats/{boatId}/phones', { cookie, method: 'POST', params: { boatId }, body: { name, app } })
  expect(res.status).toBe(201)
  const body = res.body as { token: string; phone: { id: string } }
  return { token: body.token, id: body.phone.id }
}

/** Current Traccar Client: JSON with the key as device id. */
const traccarJson = (token: string, ms: number, lat: number, lon: number) =>
  fetch(`${url}/api/v1/traccar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      device_id: token,
      location: {
        timestamp: iso(ms),
        coords: { latitude: lat, longitude: lon, speed: 99, heading: 10, accuracy: 5, altitude: 3 },
        is_moving: true,
        battery: { level: 0.8, is_charging: false },
      },
    }),
  })

const owntracks = (token: string, body: unknown, user = 'anything') =>
  fetch(`${url}/api/v1/owntracks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${user}:${token}`).toString('base64') },
    body: JSON.stringify(body),
  })

const records = async () =>
  (
    await pool.query<{ ts: Date; sog: number | null; interval_seconds: number; lat: number }>(
      'SELECT ts, sog, interval_seconds, ST_Y(position::geometry) AS lat FROM records WHERE boat_id = $1 ORDER BY ts',
      [boatId],
    )
  ).rows

describe('the source', () => {
  it('new boats record with the Signal K plugin; only the owner switches; phones need the phone source', async () => {
    const boats = (await call(url, '/api/v1/boats', { cookie: owner })).body as { boats: Array<{ source: string }> }
    expect(boats.boats[0]!.source).toBe('signalk')
    const refused = await call(url, '/api/v1/boats/{boatId}/phones', { cookie: owner, method: 'POST', params: { boatId }, body: { name: 'x', app: 'traccar' } })
    expect(refused.status).toBe(409)
    const res = await setSource('phone')
    expect(res.status).toBe(200)
    expect((res.body as { source: string }).source).toBe('phone')
    expect((await setSource('satellite')).status).toBe(400)
  })

  it('one source per boat: plugin uploads are refused while phones record, and phones while the plugin does', async () => {
    const { token: pluginKey } = await createKeyFor(pool, boatId, 'pi')
    await setSource('phone')
    const phone = await addPhone('traccar')
    const upload = { schemaVersion: 2, boatId: 'urn:mrn:signalk:uuid:c0ffee00-0000-4000-8000-000000000001', sentAt: iso(T0), records: [
      { ts: iso(T0 + 600_000), intervalSeconds: 300, samples: 300, values: { 'navigation.position': { latitude: 54.31, longitude: 10.1 } } },
    ] }
    expect((await postIngest(url, upload, { token: pluginKey })).status).toBe(403)
    expect((await traccarJson(phone.token, T0, 54.3, 10.1)).status).toBe(200)

    await setSource('signalk')
    expect((await traccarJson(phone.token, T0 + 60_000, 54.301, 10.1)).status).toBe(403)
    expect((await postIngest(url, upload, { token: pluginKey })).status).toBe(200)
    expect(await records()).toHaveLength(2) // the phone's while phones recorded, then the plugin's
  })
})

describe('Traccar Client', () => {
  beforeEach(async () => {
    await setSource('phone')
  })

  it('stores JSON positions with speed and course from the positions, not the app', async () => {
    const { token } = await addPhone('traccar')
    expect((await traccarJson(token, T0, 54.3, 10.1)).status).toBe(200)
    const res = await traccarJson(token, T0 + 60_000, 54.301, 10.1) // 111 m in a minute
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    const rows = await records()
    expect(rows).toHaveLength(2)
    expect(rows[0]!.sog).toBeNull() // the first fix: position only
    const flagged = await pool.query('SELECT count(*)::int AS n FROM records WHERE boat_id = $1 AND position_outlier', [boatId])
    expect(flagged.rows[0].n).toBe(0) // a boat's own consecutive fixes are no GPS glitches
    expect(rows[1]!.interval_seconds).toBe(60)
    expect(rows[1]!.sog).toBeCloseTo(111.2 / 60, 1)
    const phones = (await call(url, '/api/v1/boats/{boatId}/phones', { cookie: owner, params: { boatId } })).body as {
      phones: Array<{ name: string; app: string; username: string; lastUsedAt: string | null; mine: boolean }>
    }
    expect(phones.phones).toEqual([expect.objectContaining({ name: 'My phone', app: 'traccar', username: 'skipper', mine: true })])
    expect(phones.phones[0]!.lastUsedAt).not.toBeNull()
  })

  it('takes the OsmAnd parameters of older versions, in the query or as a form', async () => {
    const { token } = await addPhone('traccar')
    const q = new URLSearchParams({ id: token, timestamp: String(T0 / 1000), lat: '54.3', lon: '10.1', speed: '4' })
    expect((await fetch(`${url}/api/v1/traccar?${q}`, { method: 'POST' })).status).toBe(200)
    const form = new URLSearchParams({ deviceid: token, timestamp: iso(T0 + 60_000), location: '54.301,10.1' })
    const res = await fetch(`${url}/api/v1/traccar`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form })
    expect(res.status).toBe(200)
    expect((await records()).map((r) => r.lat)).toEqual([54.3, 54.301])
  })

  it('refuses unknown keys and plugin keys', async () => {
    expect((await traccarJson('tw_unknown', T0, 54.3, 10.1)).status).toBe(401)
    const { token: pluginKey } = await createKeyFor(pool, boatId, 'pi')
    expect((await traccarJson(pluginKey, T0, 54.3, 10.1)).status).toBe(401)
    expect((await fetch(`${url}/api/v1/traccar?lat=1&lon=2`)).status).toBe(401)
  })

  it('drops what is not the boat: faster than a boat, resent, too close in time', async () => {
    const { token } = await addPhone('traccar')
    await traccarJson(token, T0, 54.3, 10.1)
    await traccarJson(token, T0 + 5_000, 54.30001, 10.1) // within 10 s: thinned
    await traccarJson(token, T0 + 60_000, 54.35, 10.1) // 5.5 km in a minute: a car
    await traccarJson(token, T0, 54.3, 10.1) // resent from the app's buffer
    await traccarJson(token, T0 + 120_000, 54.351, 10.1) // still in the car: close to the dropped fix, but from the last kept far
    const rows = await records()
    expect(rows).toHaveLength(2)
    // the drive in between is no stretch of the track: a fresh start without speed
    expect(rows[1]!.lat).toBe(54.351)
    expect(rows[1]!.sog).toBeNull()
  })

  it('replacing the plugin key leaves the phones alone', async () => {
    const { token } = await addPhone('traccar')
    await replaceKey(pool, boatId, 'web')
    expect((await traccarJson(token, T0, 54.3, 10.1)).status).toBe(200)
  })
})

describe('OwnTracks', () => {
  beforeEach(async () => {
    await setSource('phone')
  })

  it('stores locations with the key as password and ignores other messages', async () => {
    const { token } = await addPhone('owntracks')
    const res = await owntracks(token, { _type: 'location', tst: T0 / 1000, lat: 54.3, lon: 10.1, vel: 7, acc: 5, tid: 'pb' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
    expect((await owntracks(token, { _type: 'transition', tst: T0 / 1000 + 30, event: 'leave' })).status).toBe(200)
    expect((await owntracks(token, { _type: 'location', tst: T0 / 1000 + 60, lat: 54.301, lon: 10.1 })).status).toBe(200)
    expect(await records()).toHaveLength(2)
  })

  it('answers 401 without the right password', async () => {
    const { token } = await addPhone('owntracks')
    expect((await owntracks(token + 'x', { _type: 'location', tst: T0 / 1000, lat: 54.3, lon: 10.1 })).status).toBe(401)
    const none = await fetch(`${url}/api/v1/owntracks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(none.status).toBe(401)
  })
})

describe('crew phones', () => {
  async function join(): Promise<{ cookie: string; userId: string }> {
    const inv = (await call(url, '/api/v1/boats/{boatId}/invites', { cookie: owner, method: 'POST', params: { boatId }, body: {} })).body as { url: string }
    const res = await call(url, '/api/v1/invites/{token}', {
      method: 'POST',
      params: { token: inv.url.split('/invite/')[1]! },
      body: { username: 'anna', password: 'a long crew password' },
    })
    const crew = (await call(url, '/api/v1/boats/{boatId}/crew', { cookie: owner, params: { boatId } })).body as { members: Array<{ userId: string }> }
    return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, userId: crew.members[0]!.userId }
  }

  it('crew connect their own phones; each removes their own, the owner any; leaving the boat stops the phone', async () => {
    await setSource('phone')
    const anna = await join()
    expect((await setSource('signalk', anna.cookie)).status).toBe(403)
    const mine = await addPhone('owntracks', owner, 'Skipper')
    const hers = await addPhone('traccar', anna.cookie, "Anna's phone")
    const list = (await call(url, '/api/v1/boats/{boatId}/phones', { cookie: anna.cookie, params: { boatId } })).body as {
      phones: Array<{ name: string; username: string; mine: boolean }>
    }
    expect(list.phones.map((p) => [p.name, p.username, p.mine])).toEqual([['Skipper', 'skipper', false], ["Anna's phone", 'anna', true]])

    const remove = (cookie: string, phoneId: string) =>
      call(url, '/api/v1/boats/{boatId}/phones/{phoneId}', { cookie, method: 'DELETE', params: { boatId, phoneId } })
    expect((await remove(anna.cookie, mine.id)).status).toBe(403)
    expect((await traccarJson(hers.token, T0, 54.3, 10.1)).status).toBe(200)
    expect((await remove(owner, hers.id)).status).toBe(204)
    expect((await traccarJson(hers.token, T0 + 60_000, 54.301, 10.1)).status).toBe(401)
    expect((await remove(owner, hers.id)).status).toBe(404)

    // deactivated or off the boat: her phone's key stops working
    const second = await addPhone('traccar', anna.cookie, 'Tablet')
    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId: anna.userId }, body: { active: false } })
    expect((await traccarJson(second.token, T0 + 120_000, 54.302, 10.1)).status).toBe(401)
    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'PATCH', params: { boatId, userId: anna.userId }, body: { active: true } })
    expect((await traccarJson(second.token, T0 + 180_000, 54.303, 10.1)).status).toBe(200)
    await call(url, '/api/v1/boats/{boatId}/crew/{userId}', { cookie: owner, method: 'DELETE', params: { boatId, userId: anna.userId } })
    expect((await traccarJson(second.token, T0 + 240_000, 54.304, 10.1)).status).toBe(401)
  })
})

describe('helpers', () => {
  it('keys in Traccar query strings stay out of the logs', () => {
    expect(maskShareTokens('/api/v1/traccar?id=tw_secret&lat=1')).toBe('/api/v1/traccar?id=***&lat=1')
    expect(maskShareTokens('/api/v1/traccar?lat=1&deviceid=tw_secret')).toBe('/api/v1/traccar?lat=1&deviceid=***')
  })

  it('push addresses in query strings stay out of the logs', () => {
    expect(maskShareTokens('/api/v1/boats/1/push?endpoint=https%3A%2F%2Ffcm.googleapis.com%2Ffcm%2Fsend%2Fabc')).toBe('/api/v1/boats/1/push?endpoint=***')
    expect(maskShareTokens('/api/v1/shared/tok/push?endpoint=https%3A%2F%2Fx')).toBe('/api/v1/shared/***/push?endpoint=***')
  })

  it('reads the apps\' times', () => {
    expect(parseTime(1780308000)).toBe(1780308000_000)
    expect(parseTime('1780308000000')).toBe(1780308000_000)
    expect(parseTime('2026-06-01T10:00:00.000Z')).toBe(T0)
    expect(parseTime('2026-06-01 10:00:00')).toBe(T0)
    expect(parseTime('yesterday')).toBeUndefined()
  })
})
