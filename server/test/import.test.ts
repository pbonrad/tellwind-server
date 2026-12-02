import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { parseImport, parseTime } from '../src/import/parse.ts'
import { prepareImport } from '../src/import/prepare.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { haversine } from '../src/tracks/geo.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage } from './helpers/voyage.ts'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/import/${name}`, import.meta.url))
const BOAT = 'urn:mrn:signalk:uuid:ffffffff-0000-0000-0000-000000000001'
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

describe('reading files', () => {
  it('Dawarich GPX, Dawarich GeoJSON and Traccar GPX give the same 132 points', () => {
    const files = ['dawarich.gpx', 'dawarich.json', 'traccar.gpx'].map((f) => parseImport(fixture(f), { fileName: f }))
    expect(files.map((f) => f.format)).toEqual(['gpx', 'geojson', 'gpx'])
    for (const f of files) {
      expect(f.points).toHaveLength(132)
      expect(f.skipped).toBe(0)
      f.points.forEach((p, i) => {
        const q = files[2]!.points[i]!
        expect(p.ts).toBe(q.ts)
        // the GPX exports carry float noise (52.509616199999996 vs 52.5096162 in the JSON)
        expect(p.lat).toBeCloseTo(q.lat, 9)
        expect(p.lon).toBeCloseTo(q.lon, 9)
      })
    }
    expect(new Date(files[0]!.points[0]!.ts).toISOString()).toBe('2024-02-10T10:32:19.000Z') // "+01:00" in the file
    expect(files[0]!.hadSpeed).toBe(true) // Dawarich reports (wrong) speeds
    expect(files[2]!.hadSpeed).toBe(false)
  })

  it.each(['traccar.kml', 'traccar.kmz'])('%s has no times: refused with a hint to use GPX', (f) => {
    expect(() => parseImport(fixture(f), { fileName: f })).toThrow(/without times.*Export GPX instead/)
  })

  it('detects the format from the content when the name does not tell', () => {
    for (const f of ['dawarich.gpx', 'dawarich.json', 'traccar.gpx']) {
      expect(parseImport(fixture(f), { fileName: 'upload' }).points).toHaveLength(132)
    }
    expect(() => parseImport(fixture('traccar.kmz'), { fileName: 'upload' })).toThrow(/without times/)
  })

  it('KML with gx:Track and with timestamped points; KMZ', () => {
    const track = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
      <Document><Folder><Placemark><gx:Track>
        <when>2026-07-01T10:00:00Z</when><when>2026-07-01T10:05:00Z</when>
        <gx:coord>10.1 54.3 0</gx:coord><gx:coord>10.2 54.4 0</gx:coord>
      </gx:Track></Placemark></Folder></Document></kml>`
    expect(parseImport(Buffer.from(track), { fileName: 't.kml' }).points).toEqual([
      { ts: Date.UTC(2026, 6, 1, 10, 0), lat: 54.3, lon: 10.1 },
      { ts: Date.UTC(2026, 6, 1, 10, 5), lat: 54.4, lon: 10.2 },
    ])
    const points = `<kml><Document>
      <Placemark><TimeStamp><when>2026-07-01T10:00:00Z</when></TimeStamp><Point><coordinates>10.1,54.3,0</coordinates></Point></Placemark>
      <Placemark><TimeStamp><when>2026-07-01T10:05:00Z</when></TimeStamp><Point><coordinates>10.2,54.4</coordinates></Point></Placemark>
    </Document></kml>`
    expect(parseImport(Buffer.from(points), { fileName: 'p.kml' }).points).toHaveLength(2)
    const kmz = Buffer.from(zipSync({ 'doc.kml': strToU8(track) }))
    expect(parseImport(kmz, { fileName: 'x.kmz' }).points).toHaveLength(2)
  })

  it('GeoJSON LineString with coordTimes; OwnTracks-like JSON', () => {
    const line = {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[10.1, 54.3], [10.2, 54.4]] },
      properties: { coordTimes: ['2026-07-01T10:00:00Z', '2026-07-01T10:05:00Z'] },
    }
    expect(parseImport(Buffer.from(JSON.stringify(line)), { fileName: 'l.geojson' }).points).toHaveLength(2)
    const owntracks = [
      { _type: 'location', lat: 54.3, lon: 10.1, tst: 1782900000, vel: 9 },
      { _type: 'location', lat: 54.4, lon: 10.2, tst: 1782900300 },
    ]
    const r = parseImport(Buffer.from(JSON.stringify(owntracks)), { fileName: 'o.json' })
    expect(r.points.map((p) => p.ts)).toEqual([1782900000000, 1782900300000])
    expect(r.hadSpeed).toBe(true)
  })

  it('CSV: Traccar-like columns, semicolons, quotes, epoch times', () => {
    const traccar = 'id,deviceId,fixTime,latitude,longitude,speed,address\n' +
      '1,7,2026-07-01T10:00:00Z,54.3,10.1,0.0,"Kiel, Germany"\n' +
      '2,7,2026-07-01T10:05:00Z,54.4,10.2,5.1,"Laboe, ""harbour"""\n'
    const r = parseImport(Buffer.from(traccar), { fileName: 'positions.csv' })
    expect(r.points).toHaveLength(2)
    expect(r.hadSpeed).toBe(true)
    const semi = 'Time;Lat;Lng\n1782900000;54,3;10,1\n1782900300000;54.4;10.2\n'
    const s = parseImport(Buffer.from(semi), { fileName: 'x.csv' })
    expect(s.points.map((p) => p.ts)).toEqual([1782900300000]) // epoch milliseconds
    expect(s.skipped).toBe(1) // "54,3" with a decimal comma is not a number here
    expect(() => parseImport(Buffer.from('a,b\n1,2\n'), { fileName: 'x.csv' })).toThrow(/latitude, longitude and time/)
  })

  it('times: ISO with and without zone, epoch seconds and milliseconds', () => {
    expect(parseTime('2026-07-01T12:00:00+02:00')).toBe(Date.UTC(2026, 6, 1, 10))
    expect(parseTime('2026-07-01 10:00:00')).toBe(Date.UTC(2026, 6, 1, 10)) // no zone: UTC
    expect(parseTime(1782900000)).toBe(1782900000000)
    expect(parseTime('1782900000123')).toBe(1782900000123)
    expect(parseTime('yesterday')).toBeUndefined()
  })
})

describe('preparing records (5-minute intervals, schemaVersion 2)', () => {
  const pts = (spec: Array<[number, number, number]>) => spec.map(([sec, lat, lon]) => ({ ts: Date.UTC(2026, 6, 1) + sec * 1000, lat, lon }))
  const KIEL = { lat: 54.3, lon: 10.1 }

  it('one record per interval (ts = its end): last fix, speed and course from the stretches before each fix', () => {
    const r = prepareImport(pts([[0, 54.3, 10.1], [300, 54.31, 10.1], [600, 54.31, 10.10001]]), 0, {})
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.intervalSeconds, x.samples])).toEqual([
      ['00:00:00', 300, 0], // a fix exactly on a boundary closes that interval
      ['00:05:00', 300, 300],
      ['00:10:00', 300, 300],
    ])
    const [a, b, c] = r.records.map((x) => x.values)
    expect(a!['navigation.speedOverGround']).toBeNull() // nothing before it
    expect(a!['navigation.position']).toEqual({ latitude: 54.3, longitude: 10.1 })
    const v = haversine(KIEL, { lat: 54.31, lon: 10.1 }) / 300
    expect(b!['navigation.speedOverGround']).toEqual({ avg: Number(v.toFixed(3)), min: Number(v.toFixed(3)), max: Number(v.toFixed(3)), n: 300 })
    expect(b!['navigation.courseOverGroundTrue']).toEqual({ mean: 0, spread: 0, n: 300 }) // due north
    expect(c!['navigation.courseOverGroundTrue']).toBeNull() // barely moving: no course, like the plugin
  })

  it('filters the time range, invalid points and duplicates; dense points become one record; no speed across long gaps', () => {
    const input = pts([
      [0, 54.3, 10.1], [10, 54.3001, 10.1], [20, 54.3002, 10.1], [70, 54.3003, 10.1], // dense
      [70, 54.9, 10.9], // same time again
      [100, 0, 0], [110, 91, 10], // invalid
      [3600, 54.31, 10.1], // after a 59-minute gap
      [9000, 55, 11], // outside the range
    ])
    const r = prepareImport(input, 2, { to: new Date(Date.UTC(2026, 6, 1, 2)) })
    expect(r.counts).toEqual({ inFile: 11, invalid: 4, outsideRange: 1, thinned: 2, kept: 3, outliers: 0 })
    expect(r.records.map((x) => x.ts.slice(11, 19))).toEqual(['00:00:00', '00:05:00', '01:00:00'])
    const sog = r.records[1]!.values['navigation.speedOverGround'] as { avg: number; min: number; max: number; n: number }
    expect(sog.n).toBe(70) // three stretches: 10 + 10 + 50 seconds
    expect(sog.min).toBeLessThanOrEqual(sog.avg)
    expect(sog.avg).toBeLessThanOrEqual(sog.max)
    expect(r.records[1]!.values['navigation.position']).toEqual({ latitude: 54.3003, longitude: 10.1 }) // the last fix
    expect(r.records[2]!.values['navigation.speedOverGround']).toBeNull()
  })

  it('a stretch over an interval boundary counts in both intervals', () => {
    // 04:40 → 05:20: 20 s before the 05:00 boundary, 20 s after it
    const r = prepareImport(pts([[280, 54.3, 10.1], [320, 54.3005, 10.1]]), 0, {})
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.samples])).toEqual([
      ['00:05:00', 20],
      ['00:10:00', 20],
    ])
    // 04:10 → 04:40 (30 s) and the 20 s up to 05:00 in the first interval, the rest in the second
    const r2 = prepareImport(pts([[250, 54.3, 10.1], [280, 54.3003, 10.1], [320, 54.3008, 10.1]]), 0, {})
    expect(r2.records.map((x) => (x.values['navigation.speedOverGround'] as { n: number } | null)?.n ?? null)).toEqual([50, 20])
  })

  it('the interval length is an option', () => {
    const r = prepareImport(pts([[0, 54.3, 10.1], [30, 54.3002, 10.1], [90, 54.3006, 10.1]]), 0, { intervalSeconds: 60 })
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.intervalSeconds])).toEqual([
      ['00:00:00', 60],
      ['00:01:00', 60],
      ['00:02:00', 60],
    ])
  })
})

describe('import API', () => {
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let keyId: string
  let worker: BackgroundWorker

  beforeAll(async () => {
    pool = await testPool()
    const server = await startServer(pool, { importMaxBytes: 300_000 })
    url = server.url
    close = () => server.app.close()
  })
  afterAll(async () => {
    await close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    cookie = await login(url, pool)
    boatId = (await upsertBoat(pool, BOAT, 'Turning Point')).id
    keyId = (await createKey(pool, BOAT)).key.id
    worker = new BackgroundWorker({ pool, log: quiet })
  })

  const upload = (template: '/api/v1/boats/{boatId}/imports' | '/api/v1/boats/{boatId}/imports/preview', body: Buffer | string, query: Record<string, string>) =>
    call(url, template, { cookie, method: 'POST', params: { boatId }, query, body: body.toString(), headers: { 'content-type': 'application/octet-stream' } })
  const tracks = async () => {
    const r = await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: { from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z' } })
    return ((r.body as any).tracks as any[]).reverse()
  }
  const count = async (sql: string) => (await pool.query<{ n: number }>(sql)).rows[0]!.n

  it('preview: tracks and warnings, nothing stored', async () => {
    const res = await upload('/api/v1/boats/{boatId}/imports/preview', fixture('dawarich.gpx'), { fileName: 'dawarich.gpx' })
    expect(res.status).toBe(200)
    const p = res.body as any
    // 132 GPS points → 105 records of 5-minute intervals (ts = interval end)
    expect(p).toMatchObject({ format: 'gpx', from: '2024-02-10T10:35:00.000Z', to: '2024-02-12T12:35:00.000Z', existingInRange: 0 })
    expect(p.points).toEqual({ inFile: 132, invalid: 0, outsideRange: 0, thinned: 27, kept: 105, outliers: 0, alreadyStored: 0 })
    expect(p.tracks.map((t: any) => [t.start, Math.round(t.distance / 185.2) / 10])).toEqual([
      ['2024-02-10T11:05:00.000Z', 16.1],
      ['2024-02-12T08:55:00.000Z', 15.9],
    ])
    expect(p.warnings.join(' ')).toMatch(/No time range given.*Speeds in the file are not used/)
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(0)
  })

  it('imports a file, builds its tracks, skips duplicates of a second file, can be undone', async () => {
    const first = await upload('/api/v1/boats/{boatId}/imports', fixture('traccar.gpx'), { fileName: 'traccar.gpx' })
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ fileName: 'traccar.gpx', format: 'gpx', points: 105, accepted: 105, duplicates: 0 })
    await worker.runOnce()
    // stored distances are measured on the ellipsoid (PostGIS), the preview's on a sphere: ~0.5 % apart
    const nm = (await tracks()).map((t) => t.distance / 1852)
    expect(nm[0]).toBeCloseTo(16.1, 0)
    expect(nm[1]).toBeCloseTo(15.9, 0)
    expect(nm).toHaveLength(2)

    // the same trip from Dawarich: nothing new
    const second = await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.json'), { fileName: 'dawarich.json' })
    expect(second.body).toMatchObject({ format: 'geojson', accepted: 0, duplicates: 105 })

    const list = await call(url, '/api/v1/boats/{boatId}/imports', { cookie, params: { boatId } })
    expect((list.body as any).imports.map((i: any) => i.fileName)).toEqual(['dawarich.json', 'traccar.gpx'])

    // an import is no sign of life of the boat
    const dash = await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie, params: { boatId } })
    expect((dash.body as any).status.state).toBe('offline')

    // undo: its snapshots and tracks go
    const undo = await call(url, '/api/v1/boats/{boatId}/imports/{importId}', { cookie, method: 'DELETE', params: { boatId, importId: (first.body as any).id } })
    expect(undo.status).toBe(204)
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(0)
    expect(await tracks()).toEqual([])
  })

  it('undo never touches the plugin\'s snapshots', async () => {
    const plugin = voyage('2024-02-11T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }, { stay: 30 }]).records
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: plugin })
    const imp = await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), { fileName: 'dawarich.gpx' })
    await worker.runOnce()
    expect(await tracks()).toHaveLength(3)

    await call(url, '/api/v1/boats/{boatId}/imports/{importId}', { cookie, method: 'DELETE', params: { boatId, importId: (imp.body as any).id } })
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(plugin.length)
    const left = await tracks()
    expect(left).toHaveLength(1)
    expect(left[0].start.ts.slice(0, 10)).toBe('2024-02-11')
  })

  it('imports only the chosen time range', async () => {
    const res = await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), {
      fileName: 'dawarich.gpx',
      from: '2024-02-12T00:00:00Z',
      to: '2024-02-12T23:59:59Z',
    })
    expect(res.body).toMatchObject({ points: 46, accepted: 46, from: '2024-02-12T08:50:00.000Z' })
    await worker.runOnce()
    expect(await tracks()).toHaveLength(1)
  })

  it('Tellwind JSON round trip keeps every value', async () => {
    const recs = voyage('2026-07-01T08:00:00.000Z', [{ stay: 30 }, { sail: 60, knots: 5, bearing: 90 }, { stay: 30 }], { instruments: { seed: 4 } }).records
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: recs })
    await worker.runOnce()
    const [track] = await tracks()
    const exported = await call(url, '/api/v1/boats/{boatId}/export', { cookie, params: { boatId }, query: { format: 'json', tracks: track.id } })

    const other = await upsertBoat(pool, 'urn:mrn:imo:mmsi:244000002', 'Other')
    const res = await call(url, '/api/v1/boats/{boatId}/imports', {
      cookie,
      method: 'POST',
      params: { boatId: other.id },
      query: { fileName: 'export.json' },
      body: JSON.stringify(exported.body),
      headers: { 'content-type': 'application/octet-stream' },
    })
    expect(res.body).toMatchObject({ format: 'tellwind', accepted: (exported.body as any).tracks[0].records.length })
    const { rows } = await pool.query('SELECT ts, interval_seconds, samples, data FROM records WHERE boat_id = $1 ORDER BY ts', [other.id])
    expect(rows.map((r) => ({ ts: r.ts.toISOString(), intervalSeconds: r.interval_seconds, samples: r.samples, values: r.data }))).toEqual(
      (exported.body as any).tracks[0].records,
    )
  })

  it('errors: unusable files, missing name or body, too large, no login, other origin', async () => {
    const kml = await upload('/api/v1/boats/{boatId}/imports', fixture('traccar.kml'), { fileName: 'traccar.kml' })
    expect(kml.status).toBe(422)
    expect((kml.body as any).message).toMatch(/Export GPX instead/)
    expect((await upload('/api/v1/boats/{boatId}/imports', 'just some text', { fileName: 'notes.txt' })).status).toBe(422)
    expect((await upload('/api/v1/boats/{boatId}/imports', '<html></html>', { fileName: 'page.html' })).status).toBe(422)
    const empty = await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), { fileName: 'dawarich.gpx', from: '2030-01-01T00:00:00Z' })
    expect(empty.status).toBe(422)
    expect((await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), {} as never)).status).toBe(400)
    expect((await upload('/api/v1/boats/{boatId}/imports', '', { fileName: 'x.gpx' })).status).toBe(400)
    expect((await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), { fileName: 'x.gpx', interval: '30' })).status).toBe(400)
    expect((await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.json'), { fileName: 'dawarich.json' })).status).toBe(201) // 279 kB < 300 kB
    const big = await upload('/api/v1/boats/{boatId}/imports', Buffer.alloc(400_000, 0x20), { fileName: 'big.gpx' })
    expect(big.status).toBe(413)
    const anon = await call(url, '/api/v1/boats/{boatId}/imports', { method: 'POST', params: { boatId }, query: { fileName: 'x.gpx' }, body: 'x' })
    expect(anon.status).toBe(401)
    const evil = await call(url, '/api/v1/boats/{boatId}/imports', {
      cookie, method: 'POST', params: { boatId }, query: { fileName: 'x.gpx' }, body: 'x', headers: { origin: 'https://evil.example' },
    })
    expect(evil.status).toBe(403)
    expect((await call(url, '/api/v1/boats/{boatId}/imports/{importId}', { cookie, method: 'DELETE', params: { boatId, importId: '99999' } })).status).toBe(404)
  })

  it('CLI: preview, run, list, delete', async () => {
    const out: string[] = []
    const cli = (...argv: string[]) => runCli(argv, pool, (l) => out.push(l), (l) => out.push(l))
    const file = new URL('./fixtures/import/dawarich.gpx', import.meta.url).pathname
    expect(await cli('import', 'preview', BOAT, file, '--from', '2024-02-12T00:00:00Z')).toBe(0)
    expect(out.join('\n')).toMatch(/46 record\(s\)[\s\S]*track 2024-02-12T08:55:00.000Z/)
    expect(await cli('import', 'run', BOAT, file)).toBe(0)
    expect(out.at(-2)).toMatch(/^import \d+: 105 new, 0 already stored/)
    expect(await cli('import', 'list', BOAT)).toBe(0)
    const id = out.at(-1)!.split('\t')[0]!
    expect(await cli('import', 'delete', BOAT, id)).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(0)
    expect(await cli('import', 'list', 'urn:mrn:imo:mmsi:000000000')).toBe(1)
  })
})
