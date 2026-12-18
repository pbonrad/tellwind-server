import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import type { OnTheWay as OnTheWayData } from '../src/api/schema.gen.ts'
import { OnTheWay, wayItems, wayMarkers } from '../src/map/OnTheWay.tsx'

afterEach(cleanup)

const at = (latitude: number, longitude = 5.3) => ({ latitude, longitude })
const way = (): OnTheWayData => ({
  status: 'ready',
  tooLow: 0,
  bridges: [
    {
      id: '1', name: 'Molenbrug', position: at(53.1), distance: 10_000, osmId: 1, osmType: 'node', category: 'fixed', opens: false,
      clearance: 1.65, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, verdict: 'unknown',
    },
  ],
  locks: [],
  harbours: [],
  borders: [{ id: '9', from: 'NL', to: 'DE', position: at(53.59, 6.56), distance: 144_000 }],
})

const show = (data: OnTheWayData, subject: 'route' | 'track' = 'track') =>
  render(
    <MemoryRouter>
      <OnTheWay way={data} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} subject={subject} />
    </MemoryRouter>,
  )

describe('On the way (0.23: tracks and borders)', () => {
  it('a border row with both countries, in order along the line, and a marker', () => {
    expect(wayItems(way()).map((i) => i.kind)).toEqual(['bridge', 'border'])
    const { container } = show(way())
    expect(container.querySelector('.way-border')?.textContent).toBe('Netherlands→Germany')
    expect(container.querySelectorAll('.way-border .flag')).toHaveLength(2)
    expect(screen.getByText('Border')).toBeTruthy()
    const markers = wayMarkers(way())
    expect(markers.find((m) => m.id === '9')).toMatchObject({ icon: 'trips', label: 'Netherlands → Germany: Border' })
  })

  it('a track: the clearance only, no air height hint; under way and pending say so', () => {
    show(way())
    expect(screen.getByText(/Clearance/)).toBeTruthy()
    expect(screen.queryByText(/Without the air height/)).toBeNull()
    cleanup()
    show(way(), 'route')
    expect(screen.getByText(/Without the air height/)).toBeTruthy()
    cleanup()
    show({ ...way(), status: 'underway' })
    expect(screen.getByText(/once the track has ended/)).toBeTruthy()
    cleanup()
    show({ ...way(), status: 'pending' })
    expect(screen.getByText(/along this track/)).toBeTruthy()
  })

  it('a track with only its harbours has no "nothing" line; with nothing at all it says so', () => {
    const harbour = { id: '5', name: 'Bagenkop Havn', category: 'marina', end: 'start' as const, position: at(54.75, 10.67), distance: 0, osmId: 5, osmType: 'node' as const }
    show({ ...way(), bridges: [], borders: [], harbours: [harbour] })
    expect(screen.getByText('Bagenkop Havn')).toBeTruthy()
    expect(screen.queryByText('Nothing along the track.')).toBeNull()
    cleanup()
    show({ ...way(), bridges: [], borders: [] })
    expect(screen.getByText('Nothing along the track.')).toBeTruthy()
  })
})
