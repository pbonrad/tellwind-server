import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { germanBight, readTides, tideAt, withGermanBight, type TideGrid } from '../src/currents/bight.ts'
import { currentMap } from '../src/currents/map.ts'
import { CurrentWeather } from '../src/currents/service.ts'
import type { Water } from '../src/seascape/waters.ts'
import type { WaterCurrent, WeatherService } from '../src/weather/provider.ts'

const HOUR = 3_600_000
const T0 = Date.parse('2027-05-10T00:00:00Z')
const KN = 3600 / 1852
const day = Array.from({ length: 25 }, (_, h) => T0 + h * HOUR)

/** 3 × 3 cells, the middle column east 1 m/s, the west one 0.5, no water in the east one; S2 alone turns it. */
const grid = (): TideGrid => ({
  lon0: 8, lat0: 54, dx: 0.01, dy: 0.01, nx: 3, ny: 3, names: ['S2'], wet: 6,
  cells: new Int32Array([0, 1, -1, 2, 3, -1, 4, 5, -1]),
  values: Int16Array.from([[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [500, 1000, 500, 1000, 500, 1000], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]].flat()),
})
const constants = (answer: [number, number][] | 'far' | 'later' | null) => ({ at: async () => answer })

describe('the tide along the German coast', () => {
  it('between the cells, beside land the nearest; not covered elsewhere', () => {
    const at = (lat: number, lon: number, t = T0) => tideAt(grid(), lat, lon, [t])?.[0]!.map((v) => Math.round(v * 1000) / 1000 + 0)
    expect(at(54.005, 8.005)).toEqual([0.75, 0])
    expect(at(54.005, 8.005, T0 + 3 * HOUR)).toEqual([0, 0])
    expect(at(54.005, 8.005, T0 + 6 * HOUR)).toEqual([-0.75, 0])
    expect(at(54.005, 8.014)).toEqual([1, 0])
    expect(at(54.005, 7.99)).toBeUndefined()
  })
  it('the bundled one: strong in the Jade, off Cuxhaven and between the islands, for years to come', () => {
    const most = (lat: number, lon: number) => {
      const flows = tideAt(germanBight(), lat, lon, day)
      return flows && Math.max(...flows.map((f) => Math.hypot(...f))) * KN
    }
    for (const [lat, lon] of [[53.7, 8.07], [53.885, 8.72], [53.71, 7.12], [54.12, 8.65]] as const) {
      expect(most(lat, lon)).toBeGreaterThan(1.2)
      expect(most(lat, lon)).toBeLessThan(4)
    }
    // the open sea, Helgoland, Kiel, the Elbe above Cuxhaven, Oldenburg
    for (const [lat, lon] of [[54.4, 7], [54.18, 7.9], [54.4, 10.2], [53.87, 9.1], [53.14, 8.2]] as const) expect(most(lat, lon)).toBeNull()
  })
  it('turns when BSH’s model does: the flood into the Jade on 3 December 2026', () => {
    // hourly values of the model's archive at 53.70° N 8.07° E, a calm day, north component in knots
    const t = MODEL.map((_, h) => Date.parse('2026-12-03T01:00:00Z') + h * HOUR)
    const ours = tideAt(germanBight(), 53.7, 8.07, t)!.map((f) => f[1] * KN)
    ours.forEach((v, i) => expect(Math.abs(v - MODEL[i]!)).toBeLessThan(0.5))
    // from out to in, in hours after the first
    const turn = (north: number[]) => {
      const i = north.findIndex((v, k) => v < 0 && north[k + 1]! > 0)
      return i + north[i]! / (north[i]! - north[i + 1]!)
    }
    expect(Math.abs(turn(ours) - turn(MODEL))).toBeLessThan(0.25)
  })
  it('refuses a file it does not know', () => {
    const head = (o: object) => gzipSync(`${JSON.stringify({ format: 'TIDE1', names: ['M2'], nx: 1, ny: 1, wet: 1, ...o })}\n\x01`)
    expect(() => readTides(head({ format: 'TIDE2' }))).toThrow('unknown format')
    expect(() => readTides(head({ names: ['XY'] }))).toThrow('unknown format')
    expect(() => readTides(head({}))).toThrow('damaged')
  })
  it('after the Dutch constants, and not while they are on their way', async () => {
    const at = (answer: Parameters<typeof constants>[0], lon = 8.01) => withGermanBight(constants(answer), grid).at(54, lon, [T0])
    expect(await at([[9, 9]])).toEqual([[9, 9]])
    expect(await at('later')).toBe('later')
    for (const none of ['far', null] as const) expect(await at(none)).toEqual([[expect.closeTo(1), expect.closeTo(0)]])
    expect(await at('far', 9)).toBe('far')
    expect(await at(null, 9)).toBeNull()
  })
  it('in the weather and on the map: for the hours after the forecast, none where that has no water or behind the dike', async () => {
    const model: WaterCurrent = { drift: 9, set: 0 }
    const hours = [0, 6, 12].map((h) => new Date(T0 + h * HOUR))
    const openMeteo = { forecast: async () => ({ hours: hours.map((observedAt) => ({ observedAt, waterCurrent: model })) }) } as unknown as WeatherService
    const tide = withGermanBight(constants(null), grid)
    const drifts = async (forecast: ([number, number] | null)[] | 'dry' | null, water: Water = 'sea') =>
      (await new CurrentWeather(openMeteo, { forecast: { at: async () => forecast }, constants: tide, water: async () => water }).forecast(54, 8.01)).hours.map((h) => (h.waterCurrent ? Math.round(h.waterCurrent.drift! * 100) / 100 : null))
    expect(await drifts([[2, 0], null, null])).toEqual([2, 1, 1])
    expect(await drifts(null)).toEqual([1, 1, 1])
    expect(await drifts('dry')).toEqual([null, null, null])
    expect(await drifts(null, 'inland')).toEqual([null, null, null])
    const span = { from: T0, to: T0 }
    const map = currentMap({ at: async () => [[2, 0], null, null], span: async () => span, places: async () => ({ places: [], pending: false }) }, tide)
    const { flows, forecast } = await map.flows(54, 8.01, hours.map(Number))
    expect(flows.map((f) => f && Math.round(f[0] * 100) / 100)).toEqual([2, -1, 1])
    expect(forecast).toEqual(span)
  })
})

const MODEL = [-0.08, -1.49, -2.31, -2.36, -1.87, -0.86, 0.56, 1.8, 2.14, 2.04, 1.79, 1.43, 0.78]
