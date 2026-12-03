import { Writable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPool, type Pool } from '../src/db.ts'
import { createBoat, createKey, createKeyFor, revokeKey, upsertBoat } from '../src/keys.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { specExample } from './helpers/spec.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d' // the spec example's boat
const OTHER_BOAT = 'urn:mrn:imo:mmsi:211234567'

let pool: Pool
let url: string
let close: () => Promise<void>
let token: string

/** `n` records of 5-minute intervals, the first ending at `start`. */
function records(n: number, start = Date.UTC(2026, 11, 1, 10, 0)) {
  return Array.from({ length: n }, (_, i) =>
    rec(new Date(start + i * 300_000).toISOString(), {
      'navigation.speedOverGround': i,
      'navigation.position': { latitude: 54.3, longitude: 10.1 + i / 100 },
    }),
  )
}

/** An empty record (no values) ending at `ts`. */
const empty = (ts: string) => ({ ts, intervalSeconds: 300, samples: 300, values: {} })

function batch(recs: ReturnType<typeof records>, boatId = BOAT) {
  return { schemaVersion: 2, boatId, sentAt: new Date().toISOString(), records: recs }
}

async function count(sql = 'SELECT count(*)::int AS n FROM records'): Promise<number> {
  return (await pool.query<{ n: number }>(sql)).rows[0]!.n
}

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
  await upsertBoat(pool, BOAT)
  token = (await createKey(pool, BOAT)).token
})

describe('POST /api/v1/ingest: storing', () => {
  it('stores the spec example (gzip) and treats a resend as duplicates', async () => {
    const first = await postIngest(url, specExample(), { token })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ accepted: 2, duplicates: 0 })

    const again = await postIngest(url, specExample(), { token })
    expect(again.status).toBe(200)
    expect(again.body).toEqual({ accepted: 0, duplicates: 2 })
    expect(await count()).toBe(2)
  })

  it('stores values verbatim and extracts interval, position and SOG avg/max', async () => {
    const ex = specExample()
    await postIngest(url, ex, { token, encoding: 'identity' })
    const { rows } = await pool.query(
      `SELECT ts, schema_version, interval_seconds, samples, data, ST_Y(position::geometry) AS lat,
              ST_X(position::geometry) AS lon, sog, sog_max
         FROM records ORDER BY ts`,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0].ts.toISOString()).toBe(ex.records[0]!.ts)
    expect(rows[0]).toMatchObject({ schema_version: 2, interval_seconds: 300, samples: 300, sog: 3.12, sog_max: 4.05 })
    expect(rows[0].data).toEqual(ex.records[0]!.values)
    expect(rows[0].lat).toBeCloseTo(54.3233, 6)
    expect(rows[0].lon).toBeCloseTo(10.1394, 6)
    // the second record: a sounder that lost the bottom (n = 210), a value that stays null
    expect(rows[1].data['environment.depth.belowSurface']).toEqual({ avg: 14.2, min: 13.0, max: 15.9, n: 210 })
    expect(rows[1].data['electrical.batteries.starter.current']).toBeNull()
  })

  it('stores unknown value keys (in one of the contract\'s shapes)', async () => {
    const b = batch(records(1))
    const water = { avg: 285.4, min: 285.3, max: 285.5, n: 300 }
    b.records[0]!.values = { ...b.records[0]!.values, 'environment.water.temperature': water }
    expect((await postIngest(url, b, { token })).status).toBe(200)
    const { rows } = await pool.query("SELECT data->'environment.water.temperature' AS t FROM records")
    expect(rows[0].t).toEqual(water)
  })

  it('a record without position or SOG is stored with empty typed columns', async () => {
    await postIngest(url, batch([empty('2026-12-01T10:00:00.000Z')]), { token })
    const { rows } = await pool.query('SELECT position, sog, sog_max FROM records')
    expect(rows[0]).toEqual({ position: null, sog: null, sog_max: null })
  })

  it('splits an overlapping batch into accepted and duplicates', async () => {
    await postIngest(url, batch(records(3)), { token })
    const res = await postIngest(url, batch(records(5)), { token })
    expect(res.body).toEqual({ accepted: 2, duplicates: 3 })
    expect(await count()).toBe(5)
  })

  it('compares ts as an instant, not as a string', async () => {
    await postIngest(url, batch([empty('2026-12-01T10:00:00.000Z')]), { token })
    const res = await postIngest(url, batch([empty('2026-12-01T10:00:00Z'), empty('2026-12-01T11:00:00.000+01:00')]), { token })
    expect(res.body).toEqual({ accepted: 0, duplicates: 2 })
  })

  it('counts a repeated ts within one batch as a duplicate', async () => {
    const r = records(1)
    const res = await postIngest(url, batch([r[0]!, r[0]!]), { token })
    expect(res.body).toEqual({ accepted: 1, duplicates: 1 })
  })

  it('stores each record once under concurrent resends', async () => {
    const b = batch(records(50))
    const results = await Promise.all(Array.from({ length: 6 }, () => postIngest(url, b, { token })))
    expect(results.every((r) => r.status === 200)).toBe(true)
    const accepted = results.reduce((sum, r) => sum + (r.body as { accepted: number }).accepted, 0)
    expect(accepted).toBe(50)
    expect(await count()).toBe(50)
  })

  it('logs each batch with sentAt and counts, and updates last_used_at', async () => {
    const sentAt = '2026-12-01T10:05:02.311Z'
    await postIngest(url, { ...batch(records(2)), sentAt }, { token })
    const { rows } = await pool.query(
      'SELECT sent_at, record_count, accepted, duplicates, min_ts, max_ts FROM ingest_batches',
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].sent_at.toISOString()).toBe(sentAt)
    expect(rows[0]).toMatchObject({ record_count: 2, accepted: 2, duplicates: 0 })
    expect(rows[0].max_ts.getTime() - rows[0].min_ts.getTime()).toBe(300_000)
    expect(await count('SELECT count(*)::int AS n FROM api_keys WHERE last_used_at IS NOT NULL')).toBe(1)
  })

  it('accepts the maximum of 1000 records', async () => {
    const res = await postIngest(url, batch(records(1000)), { token })
    expect(res.body).toEqual({ accepted: 1000, duplicates: 0 })
  })

  it('stores nothing when the batch fails half-way (atomic)', async () => {
    const recs = records(3)
    await pool.query(`CREATE FUNCTION fail_on_ts() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.ts = '${recs[2]!.ts}'::timestamptz THEN RAISE EXCEPTION 'simulated crash'; END IF; RETURN NEW; END $$`)
    await pool.query('CREATE TRIGGER fail_on_ts BEFORE INSERT ON records FOR EACH ROW EXECUTE FUNCTION fail_on_ts()')
    try {
      const res = await postIngest(url, batch(recs), { token })
      expect(res.status).toBe(500)
      expect(res.body).toEqual({ error: 'internal', message: 'Internal server error' })
    } finally {
      await pool.query('DROP TRIGGER fail_on_ts ON records; DROP FUNCTION fail_on_ts()')
    }
    expect(await count()).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM ingest_batches')).toBe(0)
    // and the client's retry then succeeds completely
    expect((await postIngest(url, batch(recs), { token })).body).toEqual({ accepted: 3, duplicates: 0 })
  })
})

describe('POST /api/v1/ingest: auth', () => {
  it.each([
    ['no header', undefined],
    ['unknown key', 'Bearer tw_unknownunknownunknownunknownunknownunknown'],
    ['wrong scheme', 'Basic dXNlcjpwYXNz'],
    ['empty bearer', 'Bearer '],
  ])('401 for %s', async (_name, authorization) => {
    const res = await postIngest(url, specExample(), { authorization: authorization ?? '' })
    expect(res.status).toBe(401)
    expect(res.body).toMatchObject({ error: 'unauthorized' })
  })

  it('401 for a revoked key', async () => {
    expect(await revokeKey(pool, token.slice(0, 9))).toBe(true)
    const res = await postIngest(url, specExample(), { token })
    expect(res.status).toBe(401)
  })

  it('401 is checked before the body is read', async () => {
    const res = await postIngest(url, null, { raw: Buffer.from('not gzip at all') })
    expect(res.status).toBe(401)
  })

  it('accepts a lower-case bearer scheme', async () => {
    const res = await postIngest(url, specExample(), { authorization: `bearer ${token}` })
    expect(res.status).toBe(200)
  })

  it('403 when the key belongs to another boat', async () => {
    await upsertBoat(pool, OTHER_BOAT)
    const other = (await createKey(pool, OTHER_BOAT)).token
    const res = await postIngest(url, specExample(), { token: other })
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ error: 'forbidden' })
    expect(await count()).toBe(0)
  })

  it('a boat set up in the web app takes the Signal K id of its first upload, then only that one', async () => {
    const boat = await createBoat(pool, null, 'Fresh')
    const fresh = (await createKeyFor(pool, boat.id)).token
    const first = await postIngest(url, batch(records(2), OTHER_BOAT), { token: fresh })
    expect(first.status).toBe(200)
    const { rows } = await pool.query('SELECT signalk_id FROM boats WHERE id = $1', [boat.id])
    expect(rows[0].signalk_id).toBe(OTHER_BOAT)
    expect(await count(`SELECT count(*)::int AS n FROM records WHERE boat_id = ${boat.id}`)).toBe(2)

    const elsewhere = await postIngest(url, batch(records(1), 'urn:mrn:imo:mmsi:211000099'), { token: fresh })
    expect(elsewhere.status).toBe(403)
  })

  it("403 when a new boat's first upload names a Signal K id another boat already has", async () => {
    const boat = await createBoat(pool, null, 'Fresh')
    const fresh = (await createKeyFor(pool, boat.id)).token
    const res = await postIngest(url, batch(records(1), BOAT), { token: fresh })
    expect(res.status).toBe(403)
    expect((await pool.query('SELECT signalk_id FROM boats WHERE id = $1', [boat.id])).rows[0].signalk_id).toBeNull()
    expect(await count()).toBe(0)
  })
})

describe('POST /api/v1/ingest: invalid requests', () => {
  it.each<[string, (b: ReturnType<typeof specExample>) => unknown]>([
    ['withdrawn schemaVersion 1', (b) => ({ ...b, schemaVersion: 1 })],
    ['unknown schemaVersion 3', (b) => ({ ...b, schemaVersion: 3 })],
    ['missing schemaVersion', ({ schemaVersion: _, ...b }) => b],
    ['missing boatId', ({ boatId: _, ...b }) => b],
    ['missing sentAt', ({ sentAt: _, ...b }) => b],
    ['empty records', (b) => ({ ...b, records: [] })],
    ['records not an array', (b) => ({ ...b, records: {} })],
    ['unknown top-level property', (b) => ({ ...b, extra: true })],
    ['record without values', (b) => ({ ...b, records: [{ ...b.records[0]!, values: undefined }] })],
    ['record without intervalSeconds', (b) => ({ ...b, records: [{ ...b.records[0]!, intervalSeconds: undefined }] })],
    ['record without samples', (b) => ({ ...b, records: [{ ...b.records[0]!, samples: undefined }] })],
    ['intervalSeconds 0', (b) => ({ ...b, records: [{ ...b.records[0]!, intervalSeconds: 0 }] })],
    ['a v1 number instead of a summary', (b) => ({ ...b, records: [{ ...b.records[0]!, values: { 'navigation.speedOverGround': 3.1 } }] })],
    [
      'linear summary without n',
      (b) => ({ ...b, records: [{ ...b.records[0]!, values: { 'navigation.speedOverGround': { avg: 1, min: 1, max: 1 } } }] }),
    ],
    [
      'spread above 1',
      (b) => ({ ...b, records: [{ ...b.records[0]!, values: { 'navigation.headingTrue': { mean: 1, spread: 1.2, n: 300 } } }] }),
    ],
    ['bad ts', (b) => ({ ...b, records: [{ ...b.records[0]!, ts: 'yesterday' }] })],
    ['ts before 2000', (b) => ({ ...b, records: [{ ...b.records[0]!, ts: '1970-01-01T00:00:00.000Z' }] })],
    ['string value', (b) => ({ ...b, records: [{ ...b.records[0]!, values: { 'navigation.state': 'sailing' } }] })],
    [
      'latitude out of range',
      (b) => ({ ...b, records: [{ ...b.records[0]!, values: { 'navigation.position': { latitude: 91, longitude: 0 } } }] }),
    ],
    ['body is an array', () => []],
  ])('422 for %s', async (_name, mutate) => {
    const res = await postIngest(url, mutate(specExample()), { token })
    expect(res.status).toBe(422)
    expect(res.body).toMatchObject({ error: 'invalid' })
    expect(await count()).toBe(0)
  })

  it('names the offending field', async () => {
    const b = specExample()
    ;(b.records[0]!.values['navigation.position'] as { latitude: number }).latitude = 91
    const res = await postIngest(url, b, { token })
    expect((res.body as { message: string }).message).toBe('/records/0/values/navigation.position/latitude: must be <= 90')
  })

  it('400 for invalid JSON', async () => {
    const res = await postIngest(url, null, { token, raw: gzipSync('{"schemaVersion": 2,') })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error: 'bad_json' })
  })

  it('400 for an empty body', async () => {
    const res = await postIngest(url, null, { token, encoding: 'identity', raw: Buffer.alloc(0) })
    expect(res.status).toBe(400)
  })

  it('400 for a body that is not gzip', async () => {
    const res = await postIngest(url, null, { token, raw: Buffer.from(JSON.stringify(specExample())) })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error: 'bad_gzip' })
  })

  it('400 for an unsupported Content-Encoding', async () => {
    const res = await postIngest(url, null, { token, encoding: 'br', raw: Buffer.from('{}') })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error: 'unsupported_encoding' })
  })

  it('400 for a non-JSON Content-Type', async () => {
    const res = await postIngest(url, specExample(), { token, contentType: 'text/plain' })
    expect(res.status).toBe(400)
  })
})

describe('POST /api/v1/ingest: size limits', () => {
  it('413 for a gzip bomb (decompressed size is capped)', async () => {
    const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024, 0x20)) // 64 MiB of spaces, ~64 KiB compressed
    expect(bomb.length).toBeLessThan(200 * 1024)
    const started = Date.now()
    const res = await postIngest(url, null, { token, raw: bomb })
    expect(res.status).toBe(413)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('413 for a large identity body', async () => {
    const res = await postIngest(url, null, { token, encoding: 'identity', raw: Buffer.alloc(3 * 1024 * 1024, 0x20) })
    expect(res.status).toBe(413)
  })

  it('413 (not 422) for more than 1000 records, so the plugin halves its batch', async () => {
    const recs = Array.from({ length: 1001 }, (_, i) => empty(new Date(Date.UTC(2026, 0, 1) + i * 300_000).toISOString()))
    const res = await postIngest(url, batch(recs as never), { token })
    expect(res.status).toBe(413)
    expect(await count()).toBe(0)
  })

  it('the server keeps working after a 413', async () => {
    await postIngest(url, null, { token, raw: gzipSync(Buffer.alloc(8 * 1024 * 1024, 0x20)) })
    expect((await postIngest(url, specExample(), { token })).status).toBe(200)
  })
})

describe('POST /api/v1/ingest: early answers reach a client that is still sending', () => {
  // The server answers before reading the whole body; it must drain the rest first, or the
  // client (Node fetch, like the plugin) fails with EPIPE instead of seeing the status.
  const ROUNDS = 15

  it('413 for a too large identity body, every time', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 0x20)
    for (let i = 0; i < ROUNDS; i++) {
      const res = await postIngest(url, null, { token, encoding: 'identity', raw: big })
      expect(res.status).toBe(413)
    }
  })

  it('413 when the decompressed size passes the limit while the client is still sending, every time', async () => {
    // incompressible: ~3 MiB on the wire, passes the 2 MiB decompressed limit mid-upload
    const body = gzipSync(randomBytes(3 * 1024 * 1024))
    for (let i = 0; i < ROUNDS; i++) {
      const res = await postIngest(url, null, { token, raw: body })
      expect(res.status).toBe(413)
    }
  })

  it('401 for a wrong key with a large body, every time', async () => {
    const body = gzipSync(randomBytes(1024 * 1024))
    for (let i = 0; i < ROUNDS; i++) {
      const res = await postIngest(url, null, { token: 'tw_wrong', raw: body })
      expect(res.status).toBe(401)
    }
  })

  it('400 for a large body that is not gzip, every time', async () => {
    const body = randomBytes(1024 * 1024)
    for (let i = 0; i < ROUNDS; i++) {
      const res = await postIngest(url, null, { token, raw: body })
      expect(res.status).toBe(400)
    }
  })

  it('keeps working after a body beyond the drain limit (connection closed instead)', async () => {
    const huge = Buffer.alloc(24 * 1024 * 1024, 0x20)
    const res = await postIngest(url, null, { token, encoding: 'identity', raw: huge }).catch((err: Error) => err)
    if (!(res instanceof Error)) expect(res.status).toBe(413)
    expect((await postIngest(url, specExample(), { token })).status).toBe(200)
  })
})

describe('POST /api/v1/ingest: availability', () => {
  it('429 with Retry-After above the rate limit', async () => {
    const server = await startServer(pool, { rateLimitPerMinute: 2 })
    try {
      expect((await postIngest(server.url, specExample(), { token })).status).toBe(200)
      expect((await postIngest(server.url, specExample(), { token })).status).toBe(200)
      const res = await postIngest(server.url, specExample(), { token })
      expect(res.status).toBe(429)
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    } finally {
      await server.app.close()
    }
  })

  it('503 with Retry-After when the database is down', async () => {
    const down = createPool('postgres://nobody@127.0.0.1:1/none')
    const server = await startServer(down)
    try {
      const res = await postIngest(server.url, specExample(), { token })
      expect(res.status).toBe(503)
      expect(res.body).toMatchObject({ error: 'unavailable' })
    } finally {
      await server.app.close()
      await down.end()
    }
  })

  it('404 for unknown paths', async () => {
    const res = await fetch(`${url}/api/v1/nope`)
    expect(res.status).toBe(404)
  })
})

describe('logging', () => {
  let logs: string
  let server: Awaited<ReturnType<typeof startServer>>

  beforeEach(async () => {
    logs = ''
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logs += chunk.toString()
        cb()
      },
    })
    server = await startServer(pool, {}, sink)
  })
  afterEach(() => server.app.close())

  it('never writes API keys to the log', async () => {
    await postIngest(server.url, specExample(), { token })
    await postIngest(server.url, specExample(), { token: token + 'x' })
    await postIngest(server.url, { ...specExample(), boatId: OTHER_BOAT }, { token })
    expect(logs).toContain('"msg":"ingest"')
    expect(logs).not.toContain(token.slice(3))
    expect(logs.toLowerCase()).not.toContain('bearer')
  })
})
