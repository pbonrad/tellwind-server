import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { buildPolar, MIN_N, twsBin, type PolarSample } from '../src/stats/polar.ts'
import { KNOT } from '../src/tracks/params.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

const BOAT = 'urn:mrn:signalk:uuid:9a1a0000-0000-0000-0000-000000000001'
const DEG = Math.PI / 180
const lin = (v: number) => ({ avg: v, min: v, max: v, n: 300 })

const sample = (over: Partial<PolarSample> = {}): PolarSample => ({
  tws: 10 * KNOT,
  twa: 90 * DEG,
  spread: 0.001,
  stw: 6 * KNOT,
  sog: 6 * KNOT,
  ...over,
})

describe('polar binning (pure)', () => {
  it('wind speed bins: nearest centre, 3 … 27.5 kn', () => {
    expect(twsBin(2.9 * KNOT)).toBe(-1)
    expect(twsBin(3.1 * KNOT)).toBe(0) // 4 kn
    expect(twsBin(10.9 * KNOT)).toBe(3) // 10 kn
    expect(twsBin(18.5 * KNOT)).toBe(7) // 20 kn
    expect(twsBin(27.6 * KNOT)).toBe(-1)
  })

  it('90th percentile per bin, both tacks together, too few and unsteady intervals left out', () => {
    const speeds = [5, 5.5, 6, 6.2, 6.4, 6.5, 6.6, 6.8, 7, 9] // one surf: 9 kn
    const samples = [
      ...speeds.map((kn, i) => sample({ stw: kn * KNOT, twa: (i % 2 ? -88 : 91) * DEG })), // port and starboard → 90°
      sample({ spread: 0.2, stw: 12 * KNOT }), // a tack inside the interval
      sample({ twa: 45 * DEG }), // 45°: only 2 intervals
      sample({ twa: 45 * DEG }),
    ]
    const polar = buildPolar(samples)
    expect(polar.speedSource).toBe('stw')
    expect(polar.curves).toHaveLength(1)
    const [curve] = polar.curves
    expect(curve!.tws).toBeCloseTo(10 * KNOT)
    expect(curve!.points).toHaveLength(1)
    expect(curve!.points[0]!.angle).toBeCloseTo(90 * DEG)
    expect(curve!.points[0]!.n).toBe(10)
    expect(curve!.points[0]!.speed / KNOT).toBeCloseTo(7.2, 1) // not the 9 kn surf
    expect(MIN_N).toBe(3)
  })

  it('best VMG up- and downwind; over ground without a log', () => {
    const samples = [
      ...Array.from({ length: 3 }, () => sample({ twa: 40 * DEG, stw: null, sog: 4 * KNOT })),
      ...Array.from({ length: 3 }, () => sample({ twa: 50 * DEG, stw: null, sog: 5.5 * KNOT })),
      ...Array.from({ length: 3 }, () => sample({ twa: 140 * DEG, stw: null, sog: 6 * KNOT })),
      ...Array.from({ length: 3 }, () => sample({ twa: 180 * DEG, stw: null, sog: 4 * KNOT })),
    ]
    const polar = buildPolar(samples)
    expect(polar.speedSource).toBe('sog')
    const [curve] = polar.curves
    expect(curve!.beat!.angle / DEG).toBeCloseTo(50) // 5.5 cos 50° = 3.54 > 4 cos 40° = 3.06
    expect(curve!.run!.angle / DEG).toBeCloseTo(140) // 6 cos 40° = 4.6 > 4
  })
})

let pool: Pool
let app: FastifyInstance
let url: string
let cookie: string
let boatId: string

beforeAll(async () => {
  pool = await testPool()
})
afterAll(async () => {
  await app?.close()
  await pool.end()
})

beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, BOAT)).id
  const keyId = (await createKey(pool, BOAT)).key.id
  if (app) await app.close()
  const server = await startServer(pool)
  app = server.app
  url = server.url
  cookie = await login(url, pool)
  // two hours north at 6 kn, a 5-minute record each: the first hour sailing on a beam reach, the
  // second motoring (starter battery charging, 7 kn); one unsteady interval in the first hour
  const start = Date.parse('2026-06-01T08:00:00Z')
  const records = Array.from({ length: 25 }, (_, i) => {
    const motor = i > 12
    const values: Record<string, unknown> = {
      'navigation.position': { latitude: 54.3 + i * 0.0083, longitude: 10.15 },
      'navigation.speedOverGround': lin((motor ? 7 : 6) * KNOT),
      'navigation.speedThroughWater': lin((motor ? 7 : 6) * KNOT),
      'environment.wind.speedTrue': lin(10 * KNOT),
      'environment.wind.angleTrueWater': {
        mean: 90 * DEG,
        spread: i === 5 ? 0.2 : 0.002,
        n: 300,
      },
      'electrical.batteries.starter.voltage': lin(motor ? 14.1 : 12.8),
    }
    return {
      ts: new Date(start + i * 300_000).toISOString(),
      intervalSeconds: 300,
      samples: 300,
      values,
    }
  })
  await storeBatch(pool, {
    boatId,
    apiKeyId: keyId,
    sentAt: new Date().toISOString(),
    records,
  })
  await new BackgroundWorker({
    pool,
    log: { info() {}, warn() {}, error() {}, debug() {} },
  }).runOnce(new Date('2026-06-02T00:00:00Z'))
})

const polar = async () =>
  (
    await call(url, '/api/v1/boats/{boatId}/stats/polar', {
      cookie,
      params: { boatId },
    })
  ).body as any

describe('polar endpoint', () => {
  it('nothing without engine detection', async () => {
    expect(await polar()).toEqual({
      engineDetection: false,
      speedSource: null,
      intervals: 0,
      first: null,
      last: null,
      curves: [],
    })
  })

  it('only steady sailed intervals; motoring left out', async () => {
    await call(url, '/api/v1/boats/{boatId}/engine', {
      cookie,
      method: 'PUT',
      params: { boatId },
      body: { battery: 'starter', threshold: 13.3 },
    })
    const p = await polar()
    expect(p.engineDetection).toBe(true)
    expect(p.speedSource).toBe('stw')
    expect(p.curves).toHaveLength(1)
    const point = p.curves[0].points[0]
    expect(point.angle / DEG).toBeCloseTo(90)
    expect(point.speed / KNOT).toBeCloseTo(6) // not the 7 kn under engine
    expect(point.n).toBeGreaterThanOrEqual(10)
    expect(point.n).toBeLessThanOrEqual(12) // 13 sailed records, the unsteady one out
    // the period: the first and last sailed interval used
    expect(p.first).toBe('2026-06-01T08:00:00.000Z')
    expect(Date.parse(p.last)).toBeLessThanOrEqual(Date.parse('2026-06-01T09:00:00Z'))
  })
})
