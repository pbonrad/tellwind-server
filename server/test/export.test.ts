import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { formatPosition, routeFileName } from '../src/export/formats.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import type { Geocoder } from '../src/tracks/geocode.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login, ownBoats } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000001'

let pool: Pool
let url: string
let close: () => Promise<void>
let cookie: string
let boatId: string
let records: VoyageRecord[]
let trackIds: string[] // oldest first

const geocoder: Geocoder = { reverse: async (lat) => ({ place: { name: lat < 54.35 ? 'Kiel' : 'Laboe, Ostsee', country: 'DE' }, raw: {} }) }
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

const get = (query: Record<string, string>, c: string | undefined = cookie) =>
  call(url, '/api/v1/boats/{boatId}/export', { ...(c ? { cookie: c } : {}), params: { boatId }, query })

/** Snapshots of a track as uploaded (by its time range). */
const recordsOf = (t: { start: { ts: string }; end: { ts: string } }) =>
  records.filter((r) => r.ts >= t.start.ts && r.ts <= t.end.ts)

beforeAll(async () => {
  pool = await testPool()
  await resetData(pool)
  const server = await startServer(pool)
  url = server.url
  close = () => server.app.close()
  cookie = await login(url, pool)
  const boat = await upsertBoat(pool, BOAT, 'Blue Haven')
  await ownBoats(pool)
  boatId = boat.id
  const { key } = await createKey(pool, BOAT)
  // two days, one trip out and back each, every instrument value
  records = [1, 2].flatMap((day) =>
    voyage(`2026-06-0${day}T08:00:00.000Z`, [{ stay: 30 }, { sail: 60, knots: 5, bearing: 30 }, { stay: 30 }], { instruments: { seed: day } })
      .records,
  )
  await storeBatch(pool, { boatId, apiKeyId: key.id, sentAt: new Date().toISOString(), records })
  await new BackgroundWorker({ pool, log: quiet, geocoder }).runOnce(new Date('2026-06-10T00:00:00Z'))
  const list = await call(url, '/api/v1/boats/{boatId}/tracks', {
    cookie,
    params: { boatId },
    query: { from: '2026-06-01T00:00:00Z', to: '2026-06-03T00:00:00Z' },
  })
  trackIds = (list.body as { tracks: Array<{ id: string }> }).tracks.map((t) => t.id).reverse()
})
afterAll(async () => {
  await close()
  await pool.end()
})

describe('export formats', () => {
  it("a route's file name keeps the letters of Danish and German harbours", () => {
    const end = (name: string) => ({ place: { name, country: 'DK' } })
    expect(routeFileName({ start: end('Sønderborg'), end: end('Ærøskøbing'), geometry: { coordinates: [] } })).toBe('tellwind-route-sonderborg-aeroskobing.gpx')
    expect(routeFileName({ start: { place: null }, end: end('Großenbrode'), geometry: { coordinates: [] } })).toBe('tellwind-route-start-grossenbrode.gpx')
  })

  it('GPX: valid XML, one trk per track, every positioned snapshot with time, speed and course', async () => {
    const res = await get({ format: 'gpx', tracks: trackIds.join(',') })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/gpx+xml; charset=utf-8')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="tellwind-blue-haven-2026-06-01_2026-06-02.gpx"')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const text = res.body as string
    expect(XMLValidator.validate(text)).toBe(true)

    const gpx = new XMLParser({ ignoreAttributes: false, isArray: (name) => ['trk', 'trkpt'].includes(name) }).parse(text).gpx
    expect(gpx['@_version']).toBe('1.1')
    expect(gpx.trk).toHaveLength(2)
    expect(gpx.trk[0].name).toBe('Kiel (DE) → Laboe, Ostsee (DE), 2026-06-01')

    const track = (await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { cookie, params: { boatId, trackId: trackIds[0]! } })).body as any
    const expected = recordsOf(track)
    const points = gpx.trk[0].trkseg.trkpt
    expect(points).toHaveLength(expected.length)
    const r = expected[3]!
    const p = r.values['navigation.position'] as any
    expect(Number(points[3]['@_lat'])).toBe(p.latitude)
    expect(Number(points[3]['@_lon'])).toBe(p.longitude)
    expect(points[3].time).toBe(r.ts)
    const ext = points[3].extensions['gpxtpx:TrackPointExtension']
    expect(ext['gpxtpx:speed']).toBe((r.values['navigation.speedOverGround'] as { avg: number }).avg) // the interval's average
    expect(ext['gpxtpx:course']).toBeCloseTo(((r.values['navigation.courseOverGroundTrue'] as { mean: number }).mean * 180) / Math.PI, 1)
  })

  it('CSV: interval columns, every path with its parts, one row per record, values as recorded', async () => {
    const res = await get({ format: 'csv', tracks: trackIds[0]! })
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    const lines = (res.body as string).trimEnd().split('\r\n')
    const header = lines[0]!.split(',')
    expect(header.slice(0, 7)).toEqual(['track_id', 'timestamp', 'interval_seconds', 'samples', 'latitude', 'longitude', 'position_outlier'])
    expect(header).toEqual(expect.arrayContaining(['environment.wind.speedTrue.avg', 'environment.wind.speedTrue.max', 'environment.wind.speedTrue.n']))
    expect(header).toEqual(expect.arrayContaining(['environment.wind.angleApparent.mean', 'environment.wind.angleApparent.spread']))
    expect(header).toContain('electrical.batteries.house.voltage.avg') // owner exports include everything
    expect(header.some((h) => h.startsWith('navigation.position'))).toBe(false)
    const paths = [...new Set(header.slice(7).map((h) => h.slice(0, h.lastIndexOf('.'))))]
    expect([...paths].sort()).toEqual(paths) // sorted by path

    const track = (await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { cookie, params: { boatId, trackId: trackIds[0]! } })).body as any
    const expected = recordsOf(track)
    expect(lines).toHaveLength(expected.length + 1)
    const row = Object.fromEntries(lines[2]!.split(',').map((v, i) => [header[i], v]))
    const r = expected[1]!
    expect(row['timestamp']).toBe(r.ts)
    expect(row['interval_seconds']).toBe('300')
    expect(Number(row['latitude'])).toBe((r.values['navigation.position'] as any).latitude)
    const tws = r.values['environment.wind.speedTrue'] as { avg: number; max: number; n: number }
    expect(Number(row['environment.wind.speedTrue.avg'])).toBe(tws.avg)
    expect(Number(row['environment.wind.speedTrue.max'])).toBe(tws.max)
    expect(Number(row['environment.wind.speedTrue.n'])).toBe(tws.n)
  })

  it('TXT: a logbook in nautical units and the chosen time zone', async () => {
    const res = await get({ format: 'txt', tracks: trackIds[0]!, tz: 'Europe/Berlin' })
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    const text = res.body as string
    expect(text).toContain('Tellwind logbook – Blue Haven')
    expect(text).toMatch(/1 track\(s\), 5\.\d nm in total/)
    expect(text).toContain('From      Kiel (DE), 2026-06-01 10:30') // departure 08:30 UTC = 10:30 CEST
    expect(text).toMatch(/Distance {2}5\.\d nm · 1 h 0\d min · avg 4\.\d kn · max 5\.0 kn/)
    expect(text).toContain("54°19.398'N 010°08.364'E") // departure position
    expect(text).toMatch(/\d+ kn( G\d+)? \d{3}°/) // true wind: average, gusts when stronger, direction
  })

  it('JSON: every snapshot as recorded, valid against ExportDocument', async () => {
    const res = await get({ format: 'json', tracks: trackIds.join(',') })
    const doc = res.body as any
    expect(doc).toMatchObject({ format: 'tellwind-export', version: 3, boat: { name: 'Blue Haven', signalkId: BOAT }, trip: null, trips: [] })
    expect(doc.tracks[0].schemaVersion).toBe(2)
    expect(doc.tracks).toHaveLength(2)
    expect(doc.tracks[0].geometry).toBeUndefined()
    const expected = recordsOf(doc.tracks[0])
    expect(doc.tracks[0].records).toEqual(expected)
    expect(doc.tracks[0].description).toBe('')
  })

  it('streamed one track at a time, the text is still the usual indented JSON', async () => {
    const res = await fetch(`${url}/api/v1/boats/${boatId}/export?format=json&tracks=${trackIds.join(',')}`, { headers: { cookie } })
    const text = await res.text()
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2))
  })
})

describe('export selection', () => {
  it('a trip exports its tracks under the trip title', async () => {
    const trip = await call(url, '/api/v1/boats/{boatId}/trips', {
      cookie,
      method: 'POST',
      params: { boatId },
      body: { title: 'Kieler Woche', description: 'Day one, with friends', start: '2026-06-01T00:00:00Z', end: '2026-06-01T23:59:00Z' },
    })
    const tripId = (trip.body as any).id
    const res = await get({ format: 'gpx', trip: tripId })
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="tellwind-blue-haven-kieler-woche.gpx"')
    const gpx = new XMLParser({ isArray: (name) => name === 'trk' }).parse(res.body as string).gpx
    expect(gpx.metadata.name).toBe('Kieler Woche')
    expect(gpx.metadata.desc).toBe('Day one, with friends')
    expect(gpx.trk).toHaveLength(1)
    const json = (await get({ format: 'json', trip: tripId })).body as any
    expect(json.trip).toMatchObject({ title: 'Kieler Woche' })
  })

  it('all tracks of the boat, with every trip', async () => {
    await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', {
      cookie,
      method: 'PATCH',
      params: { boatId, trackId: trackIds[1]! },
      body: { description: 'Second day.' },
    })
    const res = await get({ format: 'json', all: 'true' })
    expect(res.status).toBe(200)
    const doc = res.body as any
    expect(doc.tracks.map((t: any) => t.id)).toEqual(trackIds)
    expect(doc.tracks[1].description).toBe('Second day.')
    expect(doc.trip).toBeNull()
    expect(doc.trips.map((t: any) => t.title)).toEqual(['Kieler Woche'])
    // the same file as for the tracks chosen by id, but for the export time
    const timeless = (body: unknown) => String(body).replace(/<time>[^<]*<\/time>\n  <\/metadata>|Exported [^\n]*/, '')
    for (const format of ['gpx', 'csv', 'txt']) {
      const all = await get({ format, all: 'true' })
      expect(timeless(all.body)).toEqual(timeless((await get({ format, tracks: trackIds.join(',') })).body))
    }
    expect((await get({ format: 'txt', all: 'true' })).body).toContain('  Second day.')
  })

  it('deleted tracks are not exported', async () => {
    const extra = await call(url, '/api/v1/boats/{boatId}/trips', {
      cookie,
      method: 'POST',
      params: { boatId },
      body: { title: 'Both days', start: '2026-06-01T00:00:00Z', end: '2026-06-03T00:00:00Z' },
    })
    await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { cookie, method: 'DELETE', params: { boatId, trackId: trackIds[1]! } })
    expect((await get({ format: 'csv', tracks: trackIds[1]! })).status).toBe(404)
    const json = (await get({ format: 'json', trip: (extra.body as any).id })).body as any
    expect(json.tracks.map((t: any) => t.id)).toEqual([trackIds[0]])
  })

  it.each<[Record<string, string>, number]>([
    [{ tracks: '1' }, 400], // no format
    [{ format: 'kml', tracks: '1' }, 400],
    [{ format: 'gpx' }, 400], // neither tracks nor trip
    [{ format: 'gpx', tracks: '1', trip: '1' }, 400],
    [{ format: 'gpx', tracks: '1', all: 'true' }, 400],
    [{ format: 'gpx', all: 'false' }, 400],
    [{ format: 'gpx', tracks: 'a,b' }, 400],
    [{ format: 'gpx', tracks: '999999' }, 404],
    [{ format: 'gpx', trip: '999999' }, 404],
    [{ format: 'txt', tracks: '1', tz: 'Mars/Olympus' }, 400],
  ])('%j → %i', async (query, status) => {
    expect((await get(query)).status).toBe(status)
  })

  it('needs a login', async () => {
    expect((await get({ format: 'gpx', tracks: trackIds[0]! }, '')).status).toBe(401) // '' = no cookie
  })
})

describe('without place names', () => {
  it('uses the position, and leaves the course empty while stopped', async () => {
    await pool.query('UPDATE tracks SET start_place = NULL WHERE id = $1', [trackIds[0]])
    const text = (await get({ format: 'txt', tracks: trackIds[0]! })).body as string
    expect(text).toContain("From      54°19.398'N 010°08.364'E, 2026-06-01 08:30")
    const departure = text.split('\n').find((l) => l.includes('2026-06-01 08:30') && l.includes(' kn'))!
    expect(departure).toMatch(/0\.0 kn {7}/) // no course at 0 kn
  })
})

describe('formatPosition', () => {
  it('degrees and decimal minutes, hemispheres, carry at 60 minutes', () => {
    expect(formatPosition(54.3233, 10.1394)).toBe("54°19.398'N 010°08.364'E")
    expect(formatPosition(-33.8568, -151.2153)).toBe("33°51.408'S 151°12.918'W")
    expect(formatPosition(10.99999999, 0)).toBe("11°00.000'N 000°00.000'E")
  })
})
