import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getTrack } from '../src/api/queries.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { voyage } from './helpers/voyage.ts'

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
let pool: Pool
let boatId: string
let keyId: string

beforeAll(async () => {
  pool = await testPool()
  await resetData(pool)
  boatId = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:51de0000-0000-4000-8000-000000000001')).id
  keyId = (await createKey(pool, 'urn:mrn:signalk:uuid:51de0000-0000-4000-8000-000000000001')).key.id
})
afterAll(() => pool.end())

async function trackOf(day: string, wind: (i: number) => number | null) {
  const { records } = voyage(`${day}T08:00:00.000Z`, [{ stay: 10 }, { sail: 60, knots: 5, bearing: 30 }, { stay: 20 }])
  // interval average w, gusts up to w + 3
  records.forEach((r, i) => {
    const w = wind(i)
    r.values['environment.wind.speedTrue'] = w === null ? null : { avg: w, min: w - 1, max: w + 3, n: 300 }
  })
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
  await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-07-01T00:00:00Z'))
  const { rows } = await pool.query<{ id: string }>('SELECT id::text FROM tracks WHERE boat_id = $1 AND start_ts::date = $2', [boatId, day])
  return { id: rows[0]!.id, records }
}

describe('track true wind', () => {
  it('range of the interval averages and the highest gust; missing values ignored', async () => {
    const { id } = await trackOf('2026-06-01', (i) => (i === 3 ? null : 4 + (i % 5)))
    const track = await getTrack(pool, boatId, id)
    expect(track?.trueWind).toEqual({ min: 4, max: 8, gust: 11 })
  })

  it('a deleted (hidden) part of the track is left out', async () => {
    const { id, records } = await trackOf('2026-06-02', (i) => (i === 6 ? 25 : 6))
    expect((await getTrack(pool, boatId, id))?.trueWind).toEqual({ min: 6, max: 25, gust: 28 })
    await pool.query(`INSERT INTO hidden_ranges (boat_id, start_ts, end_ts, reason) VALUES ($1, $2, $2, 'test')`, [boatId, records[6]!.ts])
    expect((await getTrack(pool, boatId, id))?.trueWind).toEqual({ min: 6, max: 6, gust: 9 })
  })

  it('no wind data: null', async () => {
    const { id } = await trackOf('2026-06-03', () => null)
    expect((await getTrack(pool, boatId, id))?.trueWind).toBeNull()
  })
})
