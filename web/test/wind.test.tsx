import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindField } from '../src/api/schema.gen.ts'
import { StyleMenu, WindToggle } from '../src/map/BoatMap.tsx'
import { boxOf, WindOverlay } from '../src/map/WindOverlay.tsx'
import { currentHour, reloadWindOverlay, sampleWind, windBucket } from '../src/map/windField.ts'

/** 2 × 2 points 0.1° apart; hour 0: u = 0, 10, 0, 10 (west to east), v = 2 everywhere; hour 1: no data. */
const field: WindField = {
  lat0: 54,
  lon0: 10,
  step: 0.1,
  nx: 2,
  ny: 2,
  times: ['2026-06-21T10:00:00Z', '2026-06-21T11:00:00Z'],
  u: [
    [0, 10, 0, 10],
    [null, null, null, null],
  ],
  v: [
    [2, 2, 2, 2],
    [null, null, null, null],
  ],
}

describe('wind field', () => {
  it('interpolates between the grid points; nothing outside or without data', () => {
    expect(sampleWind(field, 0, 54.05, 10.05)).toEqual({ u: expect.closeTo(5, 9), v: expect.closeTo(2, 9) })
    expect(sampleWind(field, 0, 54, 10)).toEqual({ u: 0, v: 2 })
    expect(sampleWind(field, 0, 54.1, 10.1)).toEqual({ u: expect.closeTo(10, 9), v: expect.closeTo(2, 9) })
    expect(sampleWind(field, 0, 53.9, 10.05)).toBeNull()
    expect(sampleWind(field, 1, 54.05, 10.05)).toBeNull()
    expect(sampleWind(field, 5, 54.05, 10.05)).toBeNull()
  })

  it('Beaufort buckets and the hour now', () => {
    expect([0, 3.3, 3.4, 6, 9, 12, 15, 25].map(windBucket)).toEqual([0, 0, 1, 2, 3, 4, 5, 6])
    expect(currentHour(field.times, Date.parse('2026-06-21T10:40:00Z'))).toBe(0)
    expect(currentHour(field.times, Date.parse('2026-06-21T11:05:00Z'))).toBe(1)
    expect(currentHour(field.times, Date.parse('2026-06-21T09:00:00Z'))).toBe(0)
  })
})

describe('wind box', () => {
  const bounds = (west: number, south: number, east: number, north: number) => ({
    getBounds: () => ({ getWest: () => west, getSouth: () => south, getEast: () => east, getNorth: () => north }),
  }) as unknown as Parameters<typeof boxOf>[0]

  it('rounds outwards, so a berth at zoom 17 still asks for an area', () => {
    expect(boxOf(bounds(10.1521, 54.3312, 10.1563, 54.3331))).toEqual({ west: 10.15, south: 54.33, east: 10.16, north: 54.34 })
    expect(boxOf(bounds(10, 54, 11, 55))).toEqual({ west: 9.9, south: 53.9, east: 11.1, north: 55.1 })
    expect(boxOf(bounds(10.1, 54.3, 10.1, 54.3))).toEqual({ west: 10.1, south: 54.3, east: 10.11, north: 54.31 })
  })
})

describe('Wind button', () => {
  beforeEach(() => {
    localStorage.clear()
    reloadWindOverlay()
  })

  it('one press turns the wind on and off; remembered; not in the Map menu', async () => {
    render(<WindToggle />)
    const toggle = screen.getByRole('button', { name: 'Wind' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('tellwind.windOverlay')).toBe('on')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(localStorage.getItem('tellwind.windOverlay')).toBe('off')
  })

  it('the Map menu has the styles only', async () => {
    render(<StyleMenu style="nautical" />)
    await userEvent.click(screen.getByRole('button', { name: /Map style/ }))
    expect(screen.queryByRole('button', { name: /^Wind/ })).toBeNull()
  })
})

describe('Wind overlay on a route (0.21)', () => {
  const times = ['2026-06-21T10:00:00Z', '2026-06-21T11:00:00Z', '2026-06-21T12:00:00Z', '2026-06-21T13:00:00Z']
  const week: WindField = { ...field, times, u: times.map(() => [1, 1, 1, 1]), v: times.map(() => [1, 1, 1, 1]) }
  const map = {
    getBounds: () => ({ getWest: () => 10, getEast: () => 10.1, getSouth: () => 54, getNorth: () => 54.1 }),
    getContainer: () => document.createElement('div'),
    unproject: () => ({ lat: 54, lng: 10 }),
    on: () => {},
    off: () => {},
  } as unknown as MapLibreMap

  // jsdom draws nothing: no canvas context, the overlay then only shows its panel
  beforeEach(() => void vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens at the moment shown, the slider holds until that moment changes; asks for the hours wanted', async () => {
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        asked.push(String(input))
        return new Response(JSON.stringify(week), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )
    const client = new QueryClient()
    const overlay = (at: string) => (
      <QueryClientProvider client={client}>
        <WindOverlay map={map} boatId="1" hours={168} at={at} />
      </QueryClientProvider>
    )
    const { rerender } = render(overlay('2026-06-21T12:20:00Z'))
    const slider = await screen.findByRole('slider')
    expect(slider).toHaveValue('2')
    expect(new URL(asked[0]!, 'http://localhost').searchParams.get('hours')).toBe('168')
    fireEvent.change(slider, { target: { value: '3' } })
    expect(slider).toHaveValue('3')
    rerender(overlay('2026-06-21T12:20:00Z'))
    expect(slider).toHaveValue('3')
    rerender(overlay('2026-06-21T11:00:00Z'))
    expect(slider).toHaveValue('1')
  })
})
