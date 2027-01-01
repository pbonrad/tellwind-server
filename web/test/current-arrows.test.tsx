import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client.ts'
import type { CurrentPlace } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { areaOf, CurrentPanel, onWater, symbol } from '../src/map/CurrentArrows.tsx'
import { alongDay, apartAt, arrowsThatFit, directionOf, flowAt, tideAt, tideOnly } from '../src/map/currentArrows.ts'
import { keepAsking } from '../src/map/keepAsking.ts'
import { midnight } from '../src/map/tideCurve.ts'
import { weatherChartData } from '../src/weather/WeatherCharts.tsx'

const HOUR = 3_600_000
const KNOT = 1852 / 3600
const from = midnight(Date.now())
/** To the east strongest (2 kn) at 03:00, to the west (1 kn) at 09:00, turning at 06:00, 12:00 …; the forecast until 18:00. */
const dayOf = (step: number) => {
  const start = from - 7 * HOUR
  const east = Array.from({ length: (38 * HOUR) / step + 1 }, (_, i) => {
    const v = Math.sin((2 * Math.PI * (start + i * step - from)) / (12 * HOUR))
    return (v > 0 ? 2 : 1) * KNOT * v
  })
  const place: CurrentPlace = { position: { latitude: 53.3, longitude: 5.1 }, east, north: east.map(() => 0), forecast: { from: new Date(from - 12 * HOUR).toISOString(), to: new Date(from + 18 * HOUR).toISOString() } }
  return { start: new Date(start).toISOString(), stepSeconds: step / 1000, place }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('reading a current’s day', () => {
  const day = dayOf(HOUR)
  const { place } = day
  it('between the values, none outside or where one is missing', () => {
    expect(flowAt(day, place, from + 3 * HOUR)![0]).toBeCloseTo(2 * KNOT, 5)
    expect(flowAt(day, place, from + 0.5 * HOUR)![0]).toBeCloseTo(KNOT * Math.sin(Math.PI / 6), 5)
    expect(flowAt(day, place, from + 40 * HOUR)).toBeNull()
    const gap = { ...place, east: place.east.map((v, i) => (i === 10 ? null : v)) }
    expect(flowAt(day, gap, from + 2.5 * HOUR)).toBeNull()
    expect(flowAt(day, gap, from + 2 * HOUR)).not.toBeNull()
    expect(directionOf([-1, 0])).toBeCloseTo(1.5 * Math.PI)
  })
  it('the tide it belongs to: its strongest and when it turns', () => {
    const tide = tideAt(day, place, from + HOUR)!
    expect(tide.strongest / KNOT).toBeCloseTo(2, 5)
    expect(tide.at).toBe(from + 3 * HOUR)
    expect(Math.abs(tide.turns! - (from + 6 * HOUR))).toBeLessThanOrEqual(600_000)
    // the other way it is weaker: full at 1 kn
    expect(tideAt(day, place, from + 9 * HOUR)!.strongest / KNOT).toBeCloseTo(1, 5)
    expect(tideAt(day, place, from + 90 * HOUR)).toBeNull()
  })
  it('the tide alone once the forecast has ended', () => {
    expect([17, 19].map((h) => tideOnly(place, from + h * HOUR))).toEqual([false, true])
    expect(tideOnly({ ...place, forecast: null }, from)).toBe(true)
  })
  it('along the way it runs strongest', () => {
    const { main, values } = alongDay(day, place, from, from + 24 * HOUR)
    expect(main).toBeCloseTo(Math.PI / 2)
    expect(values).toHaveLength(25)
    expect([values[3]!.v! / KNOT, values[9]!.v! / KNOT].map((v) => Math.round(v * 100) / 100)).toEqual([2, -1])
  })
})

describe('which arrows are shown', () => {
  const size = { width: 800, height: 600 }
  const arrow = (id: string, x: number, y: number) => ({ id, x, y })
  it('the strongest first, clear of each other, of other markers and of the line', () => {
    const all = [arrow('a', 100, 100), arrow('b', 150, 100), arrow('c', 300, 100), arrow('pin', 500, 100), arrow('line', 100, 400), arrow('out', 900, 100)]
    const fit = (first?: string) => [...arrowsThatFit(all, size, 100, [{ x0: 540, y0: 90, x1: 560, y1: 110 }], (r) => r.y0 > 300, first)].sort()
    expect(fit()).toEqual(['a', 'c', 'out'])
    // not on land
    expect([...arrowsThatFit(all, size, 100, [], () => false, null, (p) => p.x < 300)]).not.toContain('c')
    // the one whose panel is open stays
    expect(fit('b')).toEqual(['b', 'c', 'out'])
  })
  it('on water as each map draws it, with room around it close up', () => {
    type Fill = [source: string, sourceLayer: string]
    /** A shore at x = 100, land to the left of it. */
    const map = (land: Fill[], water: Fill[], zoom = 14, openmaptiles = true) =>
      ({
        getZoom: () => zoom,
        getSource: () => (openmaptiles ? {} : undefined),
        unproject: () => ({ lat: 55.5 }),
        queryRenderedFeatures: ([x]: [number, number]) => (x < 100 ? land : water).map(([source, sourceLayer]) => ({ source, sourceLayer, layer: { type: 'fill' } })),
      }) as unknown as Parameters<typeof onWater>[0]
    const maps = (zoom: number) => [
      map([['seamap', 'land'], ['seascape-vector', 'depare']], [['seascape-vector', 'depare'], ['seamap', 'seamark']], zoom, false),
      map([['openmaptiles', 'landuse']], [['openmaptiles', 'water']], zoom),
      // bare ground, and the satellite map
      map([], [['openmaptiles', 'water']], zoom),
    ]
    for (const m of maps(14)) expect([90, 105, 120].map((x) => onWater(m, { x, y: 0 }))).toEqual([false, false, true])
    // zoomed out 100 m are nothing
    for (const m of maps(9)) expect([90, 105].map((x) => onWater(m, { x, y: 0 }))).toEqual([false, true])
  })
  it('further apart zoomed out than close up', () => {
    expect([8, 10, 10.5, 11, 15].map((zoom) => apartAt(zoom))).toEqual([125, 125, 112.5, 100, 100])
    // a phone's map has room for few
    expect(apartAt(8, true)).toBe(100)
    const two = [arrow('a', 100, 100), arrow('b', 220, 100)]
    expect([...arrowsThatFit(two, size, apartAt(9), [], () => false)]).toEqual(['a'])
    expect([...arrowsThatFit(two, size, apartAt(12), [], () => false)]).toEqual(['a', 'b'])
  })
  it('asks for whole parts of squares, from zoom 9 on, never for more than the server gives', () => {
    const map = (zoom: number, w: number, s: number, e: number, n: number) => ({ getZoom: () => zoom, getBounds: () => ({ getWest: () => w, getSouth: () => s, getEast: () => e, getNorth: () => n }) }) as unknown as Parameters<typeof areaOf>[0]
    expect(areaOf(map(7.9, 5, 53, 6, 54))).toBeNull()
    expect(areaOf(map(9.2, 4.61, 52.91, 5.9, 53.35))).toEqual({ west: 4.4, south: 52.8, east: 6, north: 53.4, zoom: 9 })
    expect(areaOf(map(9.2, 4.65, 52.95, 5.95, 53.38))).toEqual({ west: 4.4, south: 52.8, east: 6, north: 53.4, zoom: 9 })
    for (const zoom of [9, 9.6, 11.4, 16]) {
      const a = areaOf(map(zoom, 0.03, 48, 9, 56))!
      const parts = Math.min(16, 2 ** (a.zoom - 9))
      expect(a.east - a.west).toBeLessThanOrEqual(6 / parts + 1e-9)
      expect(a.north - a.south).toBeLessThanOrEqual(4 / parts + 1e-9)
    }
  })
})

describe('an arrow’s panel', () => {
  const show = (answer: () => Response, at = from + HOUR) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()))
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <CurrentPanel boatId="1" position={{ latitude: 53.3, longitude: 5.1 }} at={at} isNow={false} onClose={() => {}} />
      </QueryClientProvider>,
    )
  }
  it('the current then, this tide’s strongest, and other times', async () => {
    show(() => Response.json(dayOf(600_000)))
    const panel = screen.getByRole('region', { name: 'Current' })
    await waitFor(() => expect(panel.textContent).toContain('1.0 kn to E'))
    expect(panel.textContent).toMatch(/Strongest of this tide 2\.0 kn at 0?3:00.*turns/)
    expect(panel.textContent).toContain('Forecast ·')
    const chart = screen.getByRole('slider', { name: 'Time of day' })
    for (let i = 0; i < 5; i++) fireEvent.keyDown(chart, { key: 'PageUp' })
    expect(panel.textContent).toContain('Slack water')
    fireEvent.keyDown(chart, { key: 'End' })
    for (let i = 0; i < 3; i++) fireEvent.keyDown(chart, { key: 'PageDown' })
    expect(panel.textContent).toContain('Tide only, without wind')
    expect(panel.textContent).toMatch(/1\.0 kn to W/)
    expect(panel.querySelectorAll('.gauge-tide-only')).toHaveLength(1)
  })
  it('says when nothing is known', async () => {
    const none = dayOf(600_000)
    none.place.east = none.place.east.map(() => null) as unknown as number[]
    show(() => Response.json(none))
    await screen.findByText('Not known for this day.')
    cleanup()
    show(() => new Response('{}', { status: 503 }))
    await screen.findByText('The current is not available.')
  })
})

describe('the Current chart', () => {
  const rows = (rough: boolean[]) => rough.map((r, i) => ({ ts: new Date(from + i * HOUR).toISOString(), windSpeed: null, windGust: null, waveHeight: null, currentDrift: 1, ...(r ? { currentRough: true } : {}) }))
  it('rough hours as a line of their own, joined to the good ones', () => {
    const { y } = weatherChartData(rows([false, false, true, true]))
    expect(y['current:good']!.map((v) => v !== null)).toEqual([true, true, false, false])
    expect(y['current:rough']!.map((v) => v !== null)).toEqual([false, true, true, true])
    expect(weatherChartData(rows([false, false])).y['current:rough']).toBeUndefined()
  })
})

it('an arrow by the tide alone is paler, its outline the same', () => {
  const [forecast, tide] = [symbol([1, 0], 2, false), symbol([1, 0], 2, true)]
  expect(forecast).toContain('fill="#257de0"')
  expect(tide).toContain('fill="#8fc0f0"')
  for (const s of [forecast, tide]) expect(s).toContain('stroke="#0b5cad" stroke-width="2" stroke-linejoin="round"/>')
})

it('the arrows are asked for again while the server is away, not when the answer stays the same', () => {
  const failed = (status: number) => new ApiError(status, 'x', 'x')
  expect(keepAsking.retry(5, new TypeError('Failed to fetch'))).toBe(true)
  expect(keepAsking.retry(5, failed(502))).toBe(true)
  expect(keepAsking.retry(0, failed(400))).toBe(false)
  expect([keepAsking.retry(2, failed(429)), keepAsking.retry(3, failed(429))]).toEqual([true, false])
  expect(keepAsking.retryDelay(0, failed(502))).toBeLessThan(keepAsking.retryDelay(0, failed(429)))
})
