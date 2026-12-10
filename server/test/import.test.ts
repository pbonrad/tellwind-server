import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { KMZ_MAX_KML_BYTES, parseImport, parseTime } from '../src/import/parse.ts'
import { prepareImport } from '../src/import/prepare.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { haversine } from '../src/tracks/geo.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login, ownBoats } from './helpers/api.ts'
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

  it('KMZ: a .kml declared larger than the cap is refused before unpacking (zip bomb)', () => {
    // random bytes don't compress: enough data that the declared size is possible for deflate (at most
    // 1032 : 1), else fflate (from 0.8.4) refuses the zip as invalid before our cap is asked
    const kmz = Buffer.from(zipSync({ 'doc.kml': new Uint8Array(randomBytes(300_000)) }))
    // the unpacked size as the zip declares it: local header (offset 22) and central directory (offset 24)
    kmz.writeUInt32LE(KMZ_MAX_KML_BYTES + 1, 22)
    kmz.writeUInt32LE(KMZ_MAX_KML_BYTES + 1, kmz.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24)
    expect(() => parseImport(kmz, { fileName: 'bomb.kmz' })).toThrow(/too large/)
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

describe('preparing records (one per point, schemaVersion 2)', () => {
  const pts = (spec: Array<[number, number, number]>) => spec.map(([sec, lat, lon]) => ({ ts: Date.UTC(2026, 6, 1) + sec * 1000, lat, lon }))
  const KIEL = { lat: 54.3, lon: 10.1 }

  it('one record per point at its own time; speed and course from the previous point', () => {
    const r = prepareImport(pts([[0, 54.3, 10.1], [240, 54.31, 10.1], [480, 54.31, 10.10001]]), 0, {})
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.intervalSeconds, x.samples])).toEqual([
      ['00:00:00', 1, 0], // nothing before it
      ['00:04:00', 240, 240], // covers the stretch from the previous point
      ['00:08:00', 240, 240],
    ])
    const [a, b, c] = r.records.map((x) => x.values)
    expect(a).toEqual({ 'navigation.position': { latitude: 54.3, longitude: 10.1 }, 'navigation.speedOverGround': null, 'navigation.courseOverGroundTrue': null })
    const v = Number((haversine(KIEL, { lat: 54.31, lon: 10.1 }) / 240).toFixed(3))
    expect(b!['navigation.speedOverGround']).toEqual({ avg: v, min: v, max: v, n: 240 }) // one measurement
    expect(b!['navigation.courseOverGroundTrue']).toEqual({ mean: 0, spread: 0, n: 240 }) // due north
    expect(b!['navigation.position']).toEqual({ latitude: 54.31, longitude: 10.1 })
    expect(c!['navigation.courseOverGroundTrue']).toBeNull() // barely moving: no course, like the plugin
  })

  it('filters the time range, invalid points and duplicates; keeps every point; no speed across long gaps', () => {
    const input = pts([
      [0, 54.3, 10.1], [10, 54.3001, 10.1], [20, 54.3002, 10.1], [70, 54.3003, 10.1],
      [70, 54.9, 10.9], // same time again
      [100, 0, 0], [110, 91, 10], // invalid
      [3600, 54.31, 10.1], // after a 59-minute gap
      [9000, 55, 11], // outside the range
    ])
    const r = prepareImport(input, 2, { to: new Date(Date.UTC(2026, 6, 1, 2)) })
    expect(r.counts).toEqual({ inFile: 11, invalid: 4, outsideRange: 1, thinned: 0, kept: 5, outliers: 0 })
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.intervalSeconds])).toEqual([
      ['00:00:00', 1], ['00:00:10', 10], ['00:00:20', 10], ['00:01:10', 50], ['01:00:00', 1],
    ])
    expect((r.records[3]!.values['navigation.speedOverGround'] as { n: number }).n).toBe(50)
    expect(r.records[4]!.values['navigation.speedOverGround']).toBeNull() // tracker was off
    expect(r.records[4]!.samples).toBe(0)
  })

  it('thins dense files on request: at most one point per minInterval seconds', () => {
    const input = pts([[0, 54.3, 10.1], [10, 54.3001, 10.1], [20, 54.3002, 10.1], [70, 54.3003, 10.1], [80, 54.3004, 10.1]])
    const r = prepareImport(input, 0, { minIntervalSeconds: 60 })
    expect(r.counts).toMatchObject({ thinned: 3, kept: 2 })
    expect(r.records.map((x) => [x.ts.slice(11, 19), x.intervalSeconds])).toEqual([['00:00:00', 1], ['00:01:10', 70]])
    // points less than a second apart still make a record of at least 1 second
    const close = prepareImport(pts([[0, 54.3, 10.1], [0.4, 54.30001, 10.1]]), 0, { minIntervalSeconds: 0 })
    expect(close.records[1]!.intervalSeconds).toBe(1)
  })
})

describe('files with different rhythms', () => {
  // a boat sailing north at about 5 kn, one point every `step` seconds
  const north = (count: number, step: number, start = 0) =>
    Array.from({ length: count }, (_, i) => ({ ts: Date.UTC(2026, 6, 1) + (start + i * step) * 1000, lat: 54.3 + (i * step * 2.57) / 111_200, lon: 10.1 }))
  const sog = (r: { values: Record<string, unknown> }) => (r.values['navigation.speedOverGround'] as { avg: number } | null)?.avg ?? null

  it('sparse trackers (every 20 min): speed across their normal gaps, not across a real pause', () => {
    const points = [...north(6, 1200), ...north(3, 1200, 5 * 1200 + 4 * 3600)] // then 4 h off
    const r = prepareImport(points, 0, {})
    expect(r.spacing).toEqual({ typicalSeconds: 1200, maxGapSeconds: 3600, minIntervalSeconds: 0, autoThinned: false })
    expect(r.records.map(sog).map((v) => (v === null ? null : Math.round(v * 10) / 10))).toEqual([
      null, 2.6, 2.6, 2.6, 2.6, 2.6, null, 2.6, 2.6,
    ])
  })

  it('dense files (every second) are thinned to 10 s unless minInterval says otherwise', () => {
    const points = north(120, 1)
    const r = prepareImport(points, 0, {})
    expect(r.spacing).toMatchObject({ typicalSeconds: 1, minIntervalSeconds: 10, autoThinned: true })
    expect(r.counts).toMatchObject({ kept: 12, thinned: 108 })
    expect(r.records.slice(1).every((x) => x.intervalSeconds === 10)).toBe(true)
    const all = prepareImport(points, 0, { minIntervalSeconds: 0 })
    expect(all.counts).toMatchObject({ kept: 120, thinned: 0 })
    expect(all.spacing.autoThinned).toBe(false)
  })

  it('regular files (every 4 min, like the sample exports) keep every point with the 15-minute limit', () => {
    const r = prepareImport(north(10, 240), 0, {})
    expect(r.spacing).toEqual({ typicalSeconds: 240, maxGapSeconds: 900, minIntervalSeconds: 0, autoThinned: false })
    expect(r.counts.kept).toBe(10)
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
    await ownBoats(pool)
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

  it('without a session: 401 before the file is read (not 413 for a file above the limit)', async () => {
    const big = 'x'.repeat(400_000) // above importMaxBytes (300 000)
    for (const template of ['/api/v1/boats/{boatId}/imports', '/api/v1/boats/{boatId}/imports/preview'] as const) {
      const res = await call(url, template, { method: 'POST', params: { boatId }, query: { fileName: 'x.gpx' }, body: big, headers: { 'content-type': 'application/octet-stream' } })
      expect(res.status).toBe(401)
    }
  })

  it('preview: tracks and warnings, nothing stored', async () => {
    const res = await upload('/api/v1/boats/{boatId}/imports/preview', fixture('dawarich.gpx'), { fileName: 'dawarich.gpx' })
    expect(res.status).toBe(200)
    const p = res.body as any
    // 132 GPS points (every 4 minutes) → 132 records at the points' own times
    expect(p).toMatchObject({ format: 'gpx', from: '2024-02-10T10:32:19.000Z', to: '2024-02-12T12:34:08.000Z', existingInRange: 0 })
    expect(p.points).toEqual({ inFile: 132, invalid: 0, outsideRange: 0, thinned: 0, kept: 132, outliers: 0, alreadyStored: 0 })
    expect(p.tracks.map((t: any) => [t.start, Math.round(t.distance / 185.2) / 10])).toEqual([
      ['2024-02-10T11:08:19.000Z', 16.4],
      ['2024-02-12T08:54:27.000Z', 15.9],
    ])
    expect(p.warnings.join(' ')).toMatch(/No time range given.*Speeds in the file are not used/)
    expect(p.warnings.join(' ')).toMatch(/Points about every 4 min: speed and course are derived across gaps up to 15 min/)
    // the same notes as codes, one per warning
    expect(p.notes.map((n: any) => n.code)).toEqual(expect.arrayContaining(['no_range', 'speed_ignored', 'spacing']))
    expect(p.notes).toHaveLength(p.warnings.length)
    expect(p.notes.find((n: any) => n.code === 'spacing')).toMatchObject({ seconds: 240, maxGapSeconds: 900 })
    expect(p.spacing).toEqual({ typicalSeconds: 240, maxGapSeconds: 900, minIntervalSeconds: 0, autoThinned: false })
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(0)
  })

  it('imports a file, builds its tracks, skips duplicates of a second file, can be undone', async () => {
    const first = await upload('/api/v1/boats/{boatId}/imports', fixture('traccar.gpx'), { fileName: 'traccar.gpx' })
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ fileName: 'traccar.gpx', format: 'gpx', points: 132, accepted: 132, duplicates: 0 })
    await worker.runOnce()
    // stored distances are measured on the ellipsoid (PostGIS), the preview's on a sphere: ~0.5 % apart
    const nm = (await tracks()).map((t) => t.distance / 1852)
    expect(nm[0]).toBeCloseTo(16.1, 0)
    expect(nm[1]).toBeCloseTo(15.9, 0)
    expect(nm).toHaveLength(2)

    // the same trip from Dawarich: nothing new
    const second = await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.json'), { fileName: 'dawarich.json' })
    expect(second.body).toMatchObject({ format: 'geojson', accepted: 0, duplicates: 132 })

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
    expect(res.body).toMatchObject({ points: 58, accepted: 58, from: '2024-02-12T08:46:30.000Z' })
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
    await ownBoats(pool)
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
    expect((await upload('/api/v1/boats/{boatId}/imports', fixture('dawarich.gpx'), { fileName: 'x.gpx', minInterval: '-1' })).status).toBe(400)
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
    expect(out.join('\n')).toMatch(/58 record\(s\)[\s\S]*track 2024-02-12T08:54:27.000Z/)
    expect(await cli('import', 'run', BOAT, file)).toBe(0)
    expect(out.at(-2)).toMatch(/^import \d+: 132 new, 0 already stored/)
    expect(await cli('import', 'list', BOAT)).toBe(0)
    const id = out.at(-1)!.split('\t')[0]!
    expect(await cli('import', 'delete', BOAT, id)).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM records')).toBe(0)
    expect(await cli('import', 'list', 'urn:mrn:imo:mmsi:000000000')).toBe(1)
  })
})
