import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { authenticate, createKey, upsertBoat } from '../src/keys.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { voyage } from './helpers/voyage.ts'

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const BOAT = 'urn:mrn:signalk:uuid:c1ea0000-0000-4000-8000-000000000001'
const OTHER = 'urn:mrn:signalk:uuid:c1ea0000-0000-4000-8000-000000000002'

let pool: Pool
let boatId: string
let otherId: string
let token: string

const count = async (sql: string, params: unknown[] = []) => (await pool.query<{ n: number }>(sql, params)).rows[0]!.n
const cli = async (...args: string[]) => {
  const lines: string[] = []
  const code = await runCli(args, pool, (l) => lines.push(l), (l) => lines.push(l))
  return { code, text: lines.join('\n') }
}

async function fill(id: string, keyId: string, day: string) {
  const { records } = voyage(`${day}T08:00:00.000Z`, [{ stay: 20 }, { sail: 60, knots: 5, bearing: 30 }, { stay: 30 }])
  await storeBatch(pool, { boatId: id, apiKeyId: keyId, sentAt: new Date().toISOString(), schemaVersion: 1, records })
}

beforeAll(async () => {
  pool = await testPool()
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT, 'Blue Haven')).id
  otherId = (await upsertBoat(pool, OTHER, 'Other')).id
  const created = await createKey(pool, BOAT, 'plugin')
  token = created.token
  const other = await createKey(pool, OTHER)
  await fill(boatId, created.key.id, '2026-06-01')
  await fill(otherId, other.key.id, '2026-06-01')
  await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-06-10T00:00:00Z'))
  const trip = await pool.query<{ id: string }>(
    `INSERT INTO trips (boat_id, title, start_ts, end_ts) VALUES ($1, 'Kieler Woche', '2026-06-01', '2026-06-02') RETURNING id`,
    [boatId],
  )
  await pool.query(`INSERT INTO share_links (boat_id, trip_id, token) VALUES ($1, $2, 'tok-clear-test')`, [boatId, trip.rows[0]!.id])
})
afterAll(() => pool.end())

describe('boat clear', () => {
  it('without --yes: shows what would be deleted, deletes nothing', async () => {
    const { code, text } = await cli('boat', 'clear', BOAT)
    expect(code).toBe(0)
    expect(text).toMatch(/boat \d+: urn:mrn:signalk:uuid:c1ea.*0001 \(Blue Haven\) has:/)
    expect(text).toMatch(/\s+1\s+trips/)
    expect(text).toMatch(/\s+1\s+tracks/)
    expect(text).toMatch(/\s+\d{2,}\s+snapshots/)
    expect(text).toContain('Nothing deleted')
    expect(await count('SELECT count(*)::int AS n FROM records WHERE boat_id = $1', [boatId])).toBeGreaterThan(10)
  })

  it('--yes: all data gone; the boat, its id and its API key stay; other boats untouched', async () => {
    const { code, text } = await cli('boat', 'clear', boatId, '--yes') // the number from `boat list` works too
    expect(code).toBe(0)
    expect(text).toContain('deleted')
    for (const table of ['records', 'tracks', 'trips', 'share_links', 'ingest_batches', 'weather_observations', 'hidden_ranges', 'imports']) {
      expect(await count(`SELECT count(*)::int AS n FROM ${table} WHERE boat_id = $1`, [boatId]), table).toBe(0)
    }
    expect(await count('SELECT count(*)::int AS n FROM boats WHERE id = $1', [boatId])).toBe(1)
    expect(await authenticate(pool, token)).toMatchObject({ boatSignalkId: BOAT }) // the plugin keeps uploading
    expect(await count('SELECT count(*)::int AS n FROM records WHERE boat_id = $1', [otherId])).toBeGreaterThan(10)
    expect(await count('SELECT count(*)::int AS n FROM tracks WHERE boat_id = $1', [otherId])).toBe(1)
  })

  it('new uploads after clearing start from scratch with the same key', async () => {
    const key = await authenticate(pool, token)
    await fill(boatId, key!.keyId, '2026-07-01')
    await new BackgroundWorker({ pool, log: quiet }).runOnce(new Date('2026-07-10T00:00:00Z'))
    expect(await count('SELECT count(*)::int AS n FROM tracks WHERE boat_id = $1', [boatId])).toBe(1)
  })

  it('unknown boat: error', async () => {
    expect((await cli('boat', 'clear', 'urn:mrn:signalk:uuid:nope', '--yes')).code).toBe(1)
    expect((await cli('boat', 'clear', '999999', '--yes')).code).toBe(1)
  })
})
