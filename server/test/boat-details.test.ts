import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setPassword } from '../src/auth/users.ts'
import { cleanReported, mergeDetails } from '../src/boats/details.ts'
import type { Pool } from '../src/db.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000de'

let pool: Pool
let url: string
let close: () => Promise<void>
let cookie: string
let boatId: string
let token: string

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
  boatId = (await upsertBoat(pool, BOAT)).id
  token = (await createKey(pool, BOAT)).token
  cookie = await login(url, pool)
})

const boat = async (c = cookie) => (await call(url, '/api/v1/boats/{boatId}', { cookie: c, params: { boatId } })).body as any
const patch = (body: unknown, c = cookie) => call(url, '/api/v1/boats/{boatId}/details', { cookie: c, method: 'PATCH', params: { boatId }, body })
const vessel = (body: unknown, key = token) =>
  fetch(`${url}/api/v1/vessel`, { method: 'PUT', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('boat details', () => {
  it('empty at first; the owner sets, changes and clears fields', async () => {
    const b = await boat()
    expect(Object.values(b.details).every((v) => v === null)).toBe(true)
    expect(b.detailsFromSignalK).toEqual([])

    const res = await patch({ model: '  Hallberg-Rassy  31 ', homePort: 'Kiel', yearBuilt: 1985, length: 9.404, mmsi: '211234560', callsign: 'dabc2' })
    expect(res.status).toBe(200)
    expect((res.body as any).details).toMatchObject({ model: 'Hallberg-Rassy 31', homePort: 'Kiel', yearBuilt: 1985, length: 9.4, mmsi: '211234560', callsign: 'DABC2' })

    // only the given fields change; null and '' clear
    await patch({ homePort: '', yearBuilt: null, beam: 3.1 })
    expect((await boat()).details).toMatchObject({ model: 'Hallberg-Rassy 31', homePort: null, yearBuilt: null, beam: 3.1, length: 9.4 })
  })

  it('refuses invalid values and unknown fields', async () => {
    for (const body of [{ mmsi: '1234' }, { yearBuilt: 1985.5 }, { length: 0 }, { draft: 'deep' }, { colour: 'blue' }, { callsign: 'DA/BC' }]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(Object.values((await boat()).details).every((v) => v === null)).toBe(true)
  })

  it('crew see them but may not change them', async () => {
    await patch({ model: 'Hallberg-Rassy 31' })
    await setPassword(pool, 'crew', 'another long password')
    await pool.query(`INSERT INTO boat_crew (boat_id, user_id) SELECT $1, id FROM users WHERE username = 'crew'`, [boatId])
    const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: 'crew', password: 'another long password' } })
    const crew = res.headers.get('set-cookie')!.split(';')[0]!
    expect((await boat(crew)).details.model).toBe('Hallberg-Rassy 31')
    await vessel({ boatId: BOAT, length: 9.42 })
    expect((await boat(crew)).signalkDetails).toBeNull() // Signal K's own values: the owner's
    expect((await boat()).signalkDetails.values).toEqual({ length: 9.42 })
    expect((await patch({ model: 'Something else' }, crew)).status).toBe(403)
  })

  it("Signal K's values fill what the owner left empty, and say so; the owner's always win", async () => {
    await patch({ length: 9.5 })
    const res = await vessel({ boatId: BOAT, mmsi: 211234560, callsign: 'DABC2', length: 9.42, beam: 3.18, draft: 1.5, airHeight: 14.2, name: 'ignored' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ stored: ['mmsi', 'callsign', 'length', 'beam', 'draft', 'airHeight'] })

    const b = await boat()
    expect(b.details).toMatchObject({ mmsi: '211234560', callsign: 'DABC2', length: 9.5, beam: 3.18, draft: 1.5, airHeight: 14.2 })
    expect(b.detailsFromSignalK.sort()).toEqual(['airHeight', 'beam', 'callsign', 'draft', 'mmsi'])

    // the owner also sees what Signal K reported where it differs (length 9.42 under the own 9.5)
    expect(b.signalkDetails.values).toEqual({ mmsi: '211234560', callsign: 'DABC2', length: 9.42, beam: 3.18, draft: 1.5, airHeight: 14.2 })
    expect(b.signalkDetails.reportedAt).toEqual(expect.any(String))

    // clearing the owner's value shows Signal K's again
    await patch({ length: null })
    expect((await boat()).details.length).toBe(9.42)
    // a new report replaces the last one
    await vessel({ boatId: BOAT, mmsi: '211234560' })
    expect((await boat()).details).toMatchObject({ mmsi: '211234560', length: null, beam: null })
  })

  it('planning speed (0.16): a setting the owner keeps with the details, never shown with them', async () => {
    expect((await boat()).planningSpeed).toBeNull()
    const res = await patch({ planningSpeed: 6 * 1852 / 3600 })
    expect(res.status).toBe(200)
    expect((res.body as any).planningSpeed).toBeCloseTo(3.0867, 4)
    expect((res.body as any).details).not.toHaveProperty('planningSpeed')
    for (const planningSpeed of [0.4, 26, 'fast']) expect((await patch({ planningSpeed })).status, String(planningSpeed)).toBe(400)
    await patch({ planningSpeed: null })
    expect((await boat()).planningSpeed).toBeNull()
  })

  it('average speed: distance over time of the finished tracks', async () => {
    expect((await boat()).averageSpeed).toBeNull()
    const track = (start: string, hours: number, metres: number, ended = true) =>
      pool.query(
        `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, start_position, end_position, ended)
         VALUES ($1, $2::timestamptz, $2::timestamptz + make_interval(secs => $3::float8 * 3600), 'LINESTRING(10 54, 10.1 54)', 2, $4,
                 'POINT(10 54)', 'POINT(10.1 54)', $5)`,
        [boatId, start, hours, metres, ended],
      )
    await track('2026-06-01T08:00:00Z', 2, 18_000)
    await track('2026-06-02T08:00:00Z', 4, 54_000)
    expect((await boat()).averageSpeed).toBeCloseTo(72_000 / (6 * 3600), 6)
    // a track still under way does not count
    await track(new Date(Date.now() - 40 * 60_000).toISOString(), 0.5, 99_000, false)
    expect((await boat()).averageSpeed).toBeCloseTo(72_000 / (6 * 3600), 6)
  })

  it('the plugin endpoint: API key required, the boat must match, odd values dropped', async () => {
    expect((await vessel({ boatId: BOAT }, 'tw_nonsense')).status).toBe(401)
    expect((await vessel({ boatId: 'urn:mrn:signalk:uuid:other' })).status).toBe(403)
    expect((await vessel({ mmsi: '211234560' })).status).toBe(422)
    const res = await vessel({ boatId: BOAT, mmsi: '12', length: -3, beam: 'wide', draft: 1.2 })
    expect(await res.json()).toEqual({ stored: ['draft'] })
  })
})

describe('share pages', () => {
  it('show the same details as the dashboard, never MMSI or call sign', async () => {
    await patch({ model: 'Hallberg-Rassy 31', yearBuilt: 1985, homePort: 'Kiel', mmsi: '211234560', callsign: 'DABC2', planningSpeed: 3 })
    await vessel({ boatId: BOAT, length: 9.42, mmsi: '211234569' })
    const params = { boatId }
    const trip = await call(url, '/api/v1/boats/{boatId}/trips', { cookie, method: 'POST', params, body: { title: 'Summer', start: '2026-06-01T00:00:00Z', end: '2026-06-30T00:00:00Z' } })
    const share = await call(url, '/api/v1/boats/{boatId}/trips/{tripId}/shares', { cookie, method: 'POST', params: { boatId, tripId: (trip.body as any).id }, body: {} })
    const view = await call(url, '/api/v1/shared/{token}', { params: { token: (share.body as any).token } })
    expect(view.status).toBe(200)
    expect((view.body as any).boat).toEqual({ name: null, model: 'Hallberg-Rassy 31', yearBuilt: 1985, homePort: 'Kiel', length: 9.42, beam: null, draft: null, airHeight: null })
    expect(JSON.stringify(view.body)).not.toMatch(/21123456|DABC2/)
  })
})

describe('merging (pure)', () => {
  it('model, home port and year come from the owner only; Signal K never overrides', () => {
    expect(cleanReported({ model: 'X', mmsi: 211234560, length: 999 })).toEqual({ mmsi: '211234560' })
    const { details, fromSignalK } = mergeDetails({ mmsi: '111111111' }, { mmsi: '211234560', draft: 1.5, model: 'Y' })
    expect(details).toMatchObject({ mmsi: '111111111', draft: 1.5, model: null })
    expect(fromSignalK).toEqual(['draft'])
  })
})
