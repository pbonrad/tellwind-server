import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { flowBy, highWaters, readAtlas, shomAtlas, TidalAtlas, type AtlasGrid, type HighWater } from '../src/currents/atlas.ts'
import type { CurrentForecast } from '../src/currents/forecast.ts'
import type { TidalConstants } from '../src/currents/constants.ts'
import { currentMap } from '../src/currents/map.ts'
import { CurrentWeather } from '../src/currents/service.ts'
import type { WaterCurrent, WeatherService } from '../src/weather/provider.ts'

const HOUR = 3_600_000
const T0 = Date.parse('2026-06-01T00:00:00Z')
const TIDE = 12.42 * HOUR

/** 3 steps (6 hours before, at and after high water); neaps `east`, springs twice that; water where `wet`. */
function grid(lon0: number, lat0: number, step: number, n: number, east: number[], wet: (i: number, j: number) => boolean = () => true): AtlasGrid {
  const cells = new Int32Array(n * n).fill(-1)
  let count = 0
  for (let k = 0; k < cells.length; k++) if (wet(k % n, Math.floor(k / n))) cells[k] = count++
  const u = new Int16Array(6 * count)
  ;[...east, ...east.map((e) => 2 * e)].forEach((e, s) => u.fill(e, s * count, (s + 1) * count))
  return { port: 'brest', lon0, lat0, dx: step, dy: step, nx: n, ny: n, cells, wet: count, steps: 3, u, v: new Int16Array(6 * count) }
}
const corner = [{ k: 0, w: 1 }]
const highs = (springs: number): HighWater[] => [-1, 0, 1, 2].map((i) => ({ at: T0 + i * TIDE, springs }))

/** Tide gauges whose high waters lie at T0 and every tide before and after it, `amplitude` above the mean. */
const gauges = (amplitude: number) => {
  const g = {
    down: false,
    asked: 0,
    near: async (lat: number, lon: number) => {
      g.asked++
      if (g.down) throw new Error('down')
      return [{ id: 'g', name: 'G', lat, lon, range: 7, distance: 100 }]
    },
    levels: async (_id: string, times: number[]) => times.map((t) => amplitude * Math.cos((2 * Math.PI * (t - T0)) / TIDE)),
  }
  return g
}
/** Brest's high water at coefficient 45. */
const NEAPS = 3.05 * 0.45

describe('the tidal atlas', () => {
  it('by the hours from high water, between neaps and springs and beyond both', () => {
    const g = grid(-5, 48, 0.1, 3, [100, 0, -100])
    const at = (h: number, springs = 0) => Math.round(flowBy(g, corner, highs(springs), T0 + h * HOUR)![0] * 100) / 100
    expect([at(-6), at(-3), at(0), at(3), at(6)]).toEqual([1, 0.5, 0, -0.5, -1])
    expect([at(-6, 0.5), at(-6, 1), at(-6, 1.5), at(-6, -0.2)]).toEqual([1.5, 2, 2.5, 0.8])
  })
  it('a straight line from the end of one tide to the start of the next; none beyond the high waters', () => {
    const g = grid(-5, 48, 0.1, 3, [100, 0, -100])
    expect(flowBy(g, corner, highs(0), T0 + TIDE / 2)![0]).toBeCloseTo(0)
    expect(flowBy(g, corner, highs(0), T0 + 6.105 * HOUR)![0]).toBeCloseTo(-0.5)
    expect(flowBy(g, corner, highs(0), T0 - 2 * TIDE)).toBeNull()
    expect(flowBy(g, corner, highs(0), T0 + 3 * TIDE)).toBeNull()
    expect(flowBy(g, corner, highs(0).filter((_, i) => i !== 1), T0)).toBeNull()
  })
  it('finds high waters between the values of a curve', () => {
    const [step, from] = [600_000, T0 - 5 * HOUR]
    const found = highWaters(from, step, Array.from({ length: 150 }, (_, i) => 3 * Math.cos((2 * Math.PI * (from + i * step - T0 - 200_000)) / TIDE)))
    expect(found).toHaveLength(2)
    expect(Math.abs(found[0]!.at - T0 - 200_000)).toBeLessThan(5000)
    expect(found[0]!.level).toBeCloseTo(3, 3)
  })
  it('the finest grid that reaches a place, no water there is none; later until the gauges have answered', async () => {
    let stored = 0
    const grids = [grid(-5, 48, 0.1, 11, [100, 100, 100]), grid(-4.5, 48.5, 0.05, 5, [30, 30, 30], (i) => i < 3)]
    const atlas = new TidalAtlas({ gauges: gauges(NEAPS), grids: () => grids, onStored: () => stored++ })
    expect(await atlas.at(48.2, -4.8, [T0])).toBe('later')
    await atlas.idle()
    expect(stored).toBe(1)
    expect((await atlas.at(48.2, -4.8, [T0, T0 + HOUR])) as number[][]).toEqual([[expect.closeTo(1, 2), 0], [expect.closeTo(1, 2), 0]])
    expect((await atlas.at(48.6, -4.45, [T0])) as number[][]).toEqual([[expect.closeTo(0.3, 2), 0]])
    expect(await atlas.at(48.6, -4.32, [T0])).toBe('dry')
    expect(await atlas.at(47, -4.8, [T0])).toBeNull()
  })
  it('gauges that fail are left alone for a while; what is stored for good waits', async () => {
    const g = gauges(NEAPS)
    g.down = true
    let now = T0
    const atlas = new TidalAtlas({ gauges: g, grids: () => [grid(-5, 48, 0.1, 11, [100, 100, 100])], now: () => now })
    expect(await atlas.at(48.2, -4.8, [T0])).toBe('later')
    await atlas.idle()
    await expect(atlas.at(48.2, -4.8, [T0], true)).rejects.toThrow('paused')
    expect(g.asked).toBe(1)
    g.down = false
    now += 16 * 60_000
    expect(await atlas.at(48.2, -4.8, [T0], true)).toHaveLength(1)
  })
  it('arrows where it is strong at springs, from the finest grid', () => {
    const grids = [grid(-5, 48, 0.02, 51, [20, 0, 20]), grid(-4.8, 48.2, 0.01, 21, [5, 0, 5])]
    const atlas = new TidalAtlas({ gauges: gauges(NEAPS), grids: () => grids })
    const places = atlas.places({ west: -4.95, south: 48.05, east: -4.05, north: 48.95 }, 1)
    expect(places.length).toBeGreaterThan(30)
    // 0.2 kn at springs in the finer one
    expect(places.some((p) => p.lon > -4.79 && p.lon < -4.61 && p.lat > 48.21 && p.lat < 48.39)).toBe(false)
  })
  it('refuses a file it does not know', () => {
    expect(() => readAtlas(gzipSync('{"format":"SHOM2","grids":[]}\n'))).toThrow('unknown format')
    expect(() => readAtlas(gzipSync('{"format":"SHOM1","grids":[{"nx":2,"ny":2,"wet":4,"steps":3}]}\n\x01\x01\x01\x01'))).toThrow('damaged')
  })
  it('the bundled one: strong in the Raz de Sein, the Fromveur and the Alderney Race, no Biscay, no Seine Bay', async () => {
    const atlas = new TidalAtlas({ gauges: gauges(3.05 * 0.95) })
    const most = async (lat: number, lon: number) => {
      const flows = await atlas.at(lat, lon, Array.from({ length: 25 }, (_, h) => T0 + h * HOUR), true)
      return Array.isArray(flows) ? Math.max(...flows.map((f) => Math.hypot(...f))) * 1.944 : flows
    }
    expect(await most(48.04, -4.75)).toBeGreaterThan(4)
    expect(await most(48.45, -5.03)).toBeGreaterThan(4)
    expect(await most(49.72, -2.05)).toBeGreaterThan(5)
    expect(await most(48.62, -3.7)).toBe('dry')
    expect(await most(47.3, -4)).toBeNull()
    // Cornwall's north coast and Plymouth: beyond its water, not land
    expect(await most(50.42, -5.15)).toBeNull()
    expect(await most(50.36, -4.15)).toBeNull()
    expect(await most(49.5, -0.2)).toBeNull()
    expect(shomAtlas().map((g) => [g.nx, g.ny, g.port])).toEqual([[124, 125, 'cherbourg'], [176, 266, 'brest'], [178, 311, 'brest']])
  })
})

describe('the atlas among the other currents', () => {
  const model: WaterCurrent = { drift: 9, set: 0 }
  const hours = [0, 1, 2].map((h) => new Date(T0 + h * HOUR))
  const openMeteo = { forecast: async () => ({ hours: hours.map((observedAt) => ({ observedAt, waterCurrent: model })) }) } as unknown as WeatherService
  type Of<T extends (...a: never[]) => unknown> = Awaited<ReturnType<T>>
  const drifts = async (forecast: Of<CurrentForecast['at']>, atlas: Of<TidalAtlas['at']>, constants: Of<TidalConstants['at']> = null) => {
    const w = new CurrentWeather(openMeteo, { forecast: { at: async () => forecast }, constants: { at: async () => constants }, atlas: { at: async () => atlas } })
    return (await w.forecast(49.7, -2)).hours.map((h) => h.waterCurrent?.drift ?? null)
  }
  const tide: [number, number][] = [[4, 0], [5, 0], [6, 0]]

  it('after the forecast, before Open-Meteo’s; also where the forecast’s model ends', async () => {
    expect(await drifts([[1, 0], null, null], tide)).toEqual([1, 5, 6])
    expect(await drifts(null, tide)).toEqual([4, 5, 6])
    expect(await drifts('dry', tide)).toEqual([4, 5, 6])
    expect(await drifts('dry', 'dry')).toEqual([null, null, null])
    expect(await drifts(null, 'dry')).toEqual([null, null, null])
    expect(await drifts([[1, 0], [2, 0], [3, 0]], 'dry')).toEqual([1, 2, 3])
    expect(await drifts(null, 'later')).toEqual([9, 9, 9])
    expect(await drifts(null, null)).toEqual([9, 9, 9])
    // the Dutch constants first
    expect(await drifts([[1, 0], null, null], tide, [[7, 0], [7, 0], [7, 0]])).toEqual([1, 7, 7])
    expect(await drifts(null, tide, 'far')).toEqual([4, 5, 6])
    expect(await drifts(null, null, 'far')).toEqual([null, null, null])
  })
  it('on the map: its places beside the forecast’s, its flows without a forecast', async () => {
    const forecast = { at: async () => null, span: async () => null, places: async () => ({ places: [{ lat: 49.7, lon: -1.99 }], pending: false }) }
    let answer: Of<TidalAtlas['at']> = tide
    const map = currentMap(forecast, { at: async () => null }, { at: async () => answer, places: () => [{ lat: 49.71, lon: -2 }, { lat: 49.5, lon: -2.5 }] })
    const area = { west: -3, south: 49, east: -1, north: 50 }
    expect(await map.places(area, 2)).toEqual({ places: [{ lat: 49.7, lon: -1.99 }, { lat: 49.5, lon: -2.5 }], pending: false })
    expect(await map.flows(49.5, -2.5, hours.map(Number))).toEqual({ flows: tide, forecast: null })
    // the Dutch constants reach too far from here
    const ended = currentMap({ ...forecast, at: async () => [[1, 0], null, null] }, { at: async () => 'far' }, { at: async () => [[5, 0], [6, 0]], places: () => [] })
    expect((await ended.flows(49.7, -2, hours.map(Number))).flows).toEqual([[1, 0], [5, 0], [6, 0]])
    answer = null
    expect((await map.flows(49.5, -2.5, hours.map(Number))).flows).toEqual([null, null, null])
  })
})
