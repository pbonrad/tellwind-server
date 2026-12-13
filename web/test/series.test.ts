import { describe, expect, it } from 'vitest'
import { rangeWindow, toChartData } from '../src/charts/series.ts'
import { niceMax } from '../src/charts/TimeChart.tsx'

const t0 = Date.parse('2026-06-01T08:00:00Z')
const iso = (min: number) => new Date(t0 + min * 60_000).toISOString()

describe('chart data', () => {
  it('converts values and breaks the line at long pauses', () => {
    const data = toChartData(
      { from: iso(0), to: iso(100), bucketSeconds: 0, ts: [iso(0), iso(5), iso(60), iso(65)], values: { a: [1, null, 3, 4] }, min: { a: [0, null, 2, 3] }, max: { a: [2, null, 5, 6] }, positions: [[54, 10], null, [54.1, 10.1], [54.2, 10.2]] },
      ['a'],
      (v) => v * 10,
    )
    // a break (null) between 5 and 60 minutes: 55 min without data
    const at = (min: number) => t0 / 1000 + min * 60
    expect(data.x).toEqual([at(0), at(5), at(5) + 1, at(60), at(65)])
    expect(data.y.a).toEqual([10, null, null, 30, 40])
    expect(data.y['a:min']).toEqual([0, null, null, 20, 30]) // the band's edges, converted and broken alike
    expect(data.y['a:max']).toEqual([20, null, null, 50, 60])
    // where the boat was at each x, for the map; none in the break
    expect(data.positions).toEqual([[54, 10], null, null, [54.1, 10.1], [54.2, 10.2]])
  })

  it('averaged buckets: gaps only when longer than three buckets', () => {
    const data = toChartData(
      { from: iso(0), to: iso(200), bucketSeconds: 1800, ts: [iso(0), iso(30), iso(60), iso(200)], values: { a: [1, 2, 3, 4] }, min: {}, max: {}, positions: [null, null, null, null] },
      ['a'],
      (v) => v,
    )
    expect(data.y.a).toEqual([1, 2, 3, null, 4]) // 140 min > 3 × 30 min
  })
})

describe('time window', () => {
  const now = new Date(t0)
  const track = { start: iso(-120), end: iso(-30), underway: false }
  it('track: its start and end; to now while under way', () => {
    expect(rangeWindow('track', now, iso(0), track)).toEqual({ from: new Date(iso(-120)), to: new Date(t0 - 30 * 60_000 + 1000) })
    expect(rangeWindow('track', now, iso(0), { ...track, underway: true }).to).toEqual(new Date(t0 + 1000))
  })
  it('hours back from now, or from newer data (the simulator runs ahead)', () => {
    expect(rangeWindow('6h', now, iso(-5), null)).toEqual({ from: new Date(t0 - 6 * 3_600_000), to: new Date(t0 + 1000) })
    expect(rangeWindow('24h', now, iso(90), null).to).toEqual(new Date(t0 + 90 * 60_000 + 1000))
  })
})

describe('y axis', () => {
  it('from 0 to a round value above the data', () => {
    expect(niceMax(null)).toBe(4)
    expect(niceMax(5.8)).toBe(8)
    expect(niceMax(14)).toBe(15)
    expect(niceMax(23)).toBe(25)
  })
})
