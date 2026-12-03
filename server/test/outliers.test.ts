import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { injectGlitches } from '../src/sim/glitches.ts'
import { SCENARIOS } from '../src/sim/scenarios.ts'
import { destination } from '../src/tracks/geo.ts'
import { withTrackLock } from '../src/tracks/lock.ts'
import { checkAllPositions, classifyOutliers, outlierParams, type Fix } from '../src/tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from '../src/tracks/params.ts'
import { rebuildTracks } from '../src/tracks/rebuild.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login, ownBoats } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { postIngest, startServer } from './helpers/server.ts'
import { voyage, type VoyageRecord } from './helpers/voyage.ts'

const P = outlierParams(25)
const MIN = 60_000
const T0 = Date.UTC(2026, 5, 1, 8)
const HOME = { lat: 54.33, lon: 10.15 }

/** fixes every 5 minutes from (lat, lon) offsets in metres north. */
function fixes(norths: number[], interval = 5 * MIN): Fix[] {
  return norths.map((n, i) => ({ ts: T0 + i * interval, ...destination(HOME, 0, n) }))
}

describe('classifyOutliers', () => {
  it('a single jump while at anchor', () => {
    expect(classifyOutliers(fixes([0, 10, 5000, 5, 0, 8, 3]), P)).toEqual([false, false, true, false, false, false, false])
  })

  it('a jump while sailing at 6 kn', () => {
    const step = 6 * 0.5144 * 300 // 926 m per 5 minutes
    const track = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => i * step)
    track[4] = track[4]! + 6000
    expect(classifyOutliers(fixes(track), P)).toEqual([false, false, false, false, true, false, false, false])
  })

  it('an excursion of several fixes', () => {
    expect(classifyOutliers(fixes([0, 0, 15000, 15100, 15050, 0, 0, 0]), P)).toEqual([false, false, true, true, true, false, false, false])
  })

  it('a fast motorboat (20 kn) is fine', () => {
    const step = 20 * 0.5144 * 300
    expect(classifyOutliers(fixes([0, 1, 2, 3, 4, 5].map((i) => i * step)), P).some(Boolean)).toBe(false)
  })

  it('a real move after a long gap is fine (tracker off overnight)', () => {
    const f = fixes([0, 0, 0])
    f.push({ ts: T0 + 12 * 3600_000, ...destination(HOME, 90, 50 * 1852) }, { ts: T0 + 12 * 3600_000 + 5 * MIN, ...destination(HOME, 90, 50 * 1852) })
    expect(classifyOutliers(f, P)).toEqual([false, false, false, false, false])
  })

  it('an impossible jump that never comes back is accepted: the boat is there', () => {
    // e.g. a wrong fix before: from the new place on, everything fits together
    expect(classifyOutliers(fixes([0, 0, 20000, 20000, 20010, 20005, 20000, 20000, 20003]), P)).toEqual(new Array(9).fill(false))
  })

  it('the newest fix: an impossible jump is held back until later fixes show what it was', () => {
    const f = fixes([0, 0, 0, 5000])
    expect(classifyOutliers(f, P, { atEnd: true })).toEqual([false, false, false, true])
    expect(classifyOutliers(f, P, { atEnd: false })).toEqual([false, false, false, false])
  })

  it('a higher maximum speed lets faster moves through', () => {
    expect(classifyOutliers(fixes([0, 0, 5000, 0, 0]), outlierParams(70))).toEqual([false, false, false, false, false])
  })
})

describe('no false alarms', () => {
  const toFixes = (recs: VoyageRecord[]) =>
    recs.map((r) => {
      const p = r.values['navigation.position'] as { latitude: number; longitude: number }
      return { ts: Date.parse(r.ts), lat: p.latitude, lon: p.longitude }
    })

  it.each(Object.keys(SCENARIOS))('clean %s: nothing marked; with glitches: exactly those', (name) => {
    const recs = SCENARIOS[name]!.build(new Date('2026-06-01T00:00:00Z'), { interval: 5, seed: 2 })
    expect(classifyOutliers(toFixes(recs), P).filter(Boolean)).toHaveLength(0)
    const glitched = injectGlitches(recs, 3, 2)
    const flags = classifyOutliers(toFixes(recs), P)
    expect(flags.flatMap((f, i) => (f ? [i] : []))).toEqual(glitched)
  })
})

describe('in the server', () => {
  const BOAT = 'urn:mrn:signalk:uuid:99999999-0000-0000-0000-000000000001'
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let keyId: string
  let token: string
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }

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
    cookie = await login(url, pool)
    boatId = (await upsertBoat(pool, BOAT, 'Glitchy')).id
    await ownBoats(pool)
    const k = await createKey(pool, BOAT)
    keyId = k.key.id
    token = k.token
  })

  const ingest = (records: VoyageRecord[]) => postIngest(url, { schemaVersion: 2, boatId: BOAT, sentAt: new Date().toISOString(), records }, { token })
  const dashboard = async () => (await call(url, '/api/v1/boats/{boatId}/dashboard', { cookie, params: { boatId } })).body as any
  const tracks = async () =>
    ((await call(url, '/api/v1/boats/{boatId}/tracks', { cookie, params: { boatId }, query: { from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z' } })).body as any)
      .tracks as any[]
  const flagged = async () =>
    (await pool.query<{ ts: Date }>('SELECT ts FROM records WHERE position_outlier ORDER BY ts')).rows.map((r) => r.ts.toISOString())
  const pos = (r: VoyageRecord) => r.values['navigation.position'] as { latitude: number; longitude: number }

  it('live at anchor: the jump never shows, and makes no track', async () => {
    const recs = voyage('2026-06-01T08:00:00.000Z', [{ stay: 60 }]).records
    const glitch = injectGlitches(recs, 1, 3)[0]!
    for (const [i, r] of recs.entries()) {
      await ingest([r])
      const d = await dashboard()
      if (i === glitch) {
        // the newest snapshot is the glitch: its position is not shown, the last good one is
        expect(d.latest.values['navigation.position']).toBeNull()
        expect(d.latest.position.ts).toBe(recs[i - 1]!.ts)
      } else {
        expect(d.latest.position.latitude).toBeCloseTo(pos(recs[0]!).latitude, 6)
      }
    }
    expect(await flagged()).toEqual([recs[glitch]!.ts])
    await new BackgroundWorker({ pool, log: quiet }).runOnce()
    expect(await tracks()).toEqual([])
  })

  it('while sailing: the track, its distance and the exports leave the jump out', async () => {
    const clean = voyage('2026-06-01T08:00:00.000Z', [{ stay: 20 }, { sail: 90, knots: 5, bearing: 45 }, { stay: 20 }]).records
    const recs = structuredClone(clean)
    const glitches = injectGlitches(recs, 2, 5)
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: recs })
    expect(await flagged()).toEqual(glitches.map((i) => recs[i]!.ts))

    await new BackgroundWorker({ pool, log: quiet }).runOnce()
    const [track, ...rest] = await tracks()
    expect(rest).toEqual([])
    expect(track.distance / 1852).toBeCloseTo(7.5, 1) // 90 min at 5 kn, no detours
    const detail = (await call(url, '/api/v1/boats/{boatId}/tracks/{trackId}', { cookie, params: { boatId, trackId: track.id } })).body as any
    expect(detail.geometry.coordinates).toHaveLength(detail.pointCount)
    const glitchLat = pos(recs[glitches[0]!]!).latitude
    expect(detail.geometry.coordinates.some((c: number[]) => Math.abs(c[1]! - glitchLat) < 1e-9)).toBe(false)

    const exp = (format: string) => call(url, '/api/v1/boats/{boatId}/export', { cookie, params: { boatId }, query: { format, tracks: track.id } })
    await expect(exp('gpx').then((r) => (r.body as string).includes(`lat="${glitchLat}"`))).resolves.toBe(false)
    const csv = ((await exp('csv')).body as string).split('\r\n')
    const row = csv.find((l) => l.includes(recs[glitches[0]!]!.ts))!
    // columns: track_id, timestamp, interval_seconds, samples, latitude, longitude, position_outlier, …
    expect(row.split(',')[6]).toBe('true')
    expect(Number(row.split(',')[4])).toBe(glitchLat) // raw data: kept, but marked
    const json = (await exp('json')).body as any
    expect(json.tracks[0].records.filter((r: any) => r.positionOutlier).map((r: any) => r.ts)).toEqual(glitches.map((i) => recs[i]!.ts))
  })

  it('a jump that turns out real (the boat stays there) is accepted once later fixes arrive', async () => {
    const before = voyage('2026-06-01T08:00:00.000Z', [{ stay: 15 }]).records
    const far = destination({ lat: pos(before[0]!).latitude, lon: pos(before[0]!).longitude }, 90, 20000)
    const after = voyage('2026-06-01T08:20:00.000Z', [{ stay: 40 }], { from: far }).records
    await ingest(before)
    await ingest([after[0]!])
    expect(await flagged()).toEqual([after[0]!.ts]) // impossible jump, not judged yet
    for (const r of after.slice(1)) await ingest([r])
    expect(await flagged()).toEqual([]) // it never came back: the boat really is there
  })

  it('existing data is checked once per setting, and its tracks rebuilt', async () => {
    const recs = voyage('2026-06-01T08:00:00.000Z', [{ stay: 20 }, { sail: 90, knots: 5, bearing: 45 }, { stay: 20 }]).records
    injectGlitches(recs, 1, 5)
    await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records: recs })
    // as if stored before the check existed
    await pool.query('UPDATE records SET position_outlier = false')
    await new BackgroundWorker({ pool, log: quiet }).runOnce()
    expect((await tracks())[0].distance / 1852).toBeGreaterThan(8) // the detour counts

    const rebuild = (client: any, id: string, from: Date, to: Date) => rebuildTracks(client, id, from, to, DEFAULT_TRACK_PARAMS)
    expect(await checkAllPositions(pool, P, rebuild, withTrackLock)).toBe(1)
    expect(await flagged()).toHaveLength(1)
    expect((await tracks())[0].distance / 1852).toBeCloseTo(7.5, 1)
    expect(await checkAllPositions(pool, P, rebuild, withTrackLock)).toBe(0) // done for this setting
  })

  it('imports: glitches are reported and left out of the records, the tracks and the derived speeds', async () => {
    const recs = voyage('2026-06-01T08:00:00.000Z', [{ stay: 20 }, { sail: 90, knots: 5, bearing: 45 }, { stay: 20 }]).records
    const [g] = injectGlitches(recs, 1, 5)
    const gpx = `<gpx version="1.1"><trk><trkseg>${recs
      .map((r) => `<trkpt lat="${pos(r).latitude}" lon="${pos(r).longitude}"><time>${r.ts}</time></trkpt>`)
      .join('')}</trkseg></trk></gpx>`
    const upload = (template: string) =>
      call(url, template, { cookie, method: 'POST', params: { boatId }, query: { fileName: 'g.gpx' }, body: gpx, headers: { 'content-type': 'application/octet-stream' } })
    const preview = (await upload('/api/v1/boats/{boatId}/imports/preview')).body as any
    expect(preview.points.outliers).toBe(1)
    expect(preview.warnings.join(' ')).toMatch(/1 position\(s\) look like GPS glitches/)
    expect(preview.tracks[0].distance / 1852).toBeCloseTo(7.5, 1)

    await upload('/api/v1/boats/{boatId}/imports')
    expect(await flagged()).toEqual([]) // not stored at all: the glitch was its interval's only fix
    const at = (ts: string) => pool.query("SELECT (data->'navigation.speedOverGround'->>'avg')::float8 AS sog FROM records WHERE ts = $1", [ts])
    expect((await at(recs[g!]!.ts)).rows).toEqual([])
    expect((await at(recs[g! + 1]!.ts)).rows[0].sog).toBeCloseTo(5 * (1852 / 3600), 1) // from the last good fix, not from the glitch
  })
})
