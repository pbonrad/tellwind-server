import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, Dashboard, Track } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { DashboardPage } from '../src/dashboard/DashboardPage.tsx'
import { arc, dialAngle, polar } from '../src/dashboard/WindDial.tsx'
import { applyDashboardEvent } from '../src/live/useLiveDashboard.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAP_HOSTS } from '../src/map/mapStyle.ts'

// jsdom has no WebGL: the map is replaced by a stand-in that shows what it was given.
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (p: { track: { coordinates: number[][] } | null; boat: unknown; end: unknown }) => (
    <div data-testid="map" data-points={p.track?.coordinates.length ?? 0} data-boat={p.boat ? 'yes' : 'no'} data-end={p.end ? 'yes' : 'no'} />
  ),
}))

/** Stand-in for the browser's EventSource: tests push server events by hand. */
class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static instances: FakeEventSource[] = []
  readyState = FakeEventSource.CONNECTING
  listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>()
  url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.readyState = FakeEventSource.CLOSED
  }
  emit(type: string, data?: unknown) {
    if (type === 'open') this.readyState = FakeEventSource.OPEN
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data ?? null) }))
  }
}

const KN = 1852 / 3600 // m/s per knot
const rad = (deg: number) => (deg * Math.PI) / 180
const BOAT: Boat = { id: '7', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:7' }

const track: Track = {
  id: '42',
  start: { ts: '2026-06-01T08:30:00Z', position: { latitude: 54.3233, longitude: 10.1394 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false },
  end: { ts: '2026-06-01T09:35:00Z', position: { latitude: 54.42, longitude: 10.22 }, place: null, placeEdited: false },
  ended: false,
  locked: false,
  durationSeconds: 65 * 60,
  distance: 1852 * 5.4,
  avgSpeed: 4.9 * KN,
  maxSpeed: 6.2 * KN,
  pointCount: 14,
  geometry: { type: 'LineString', coordinates: [[10.1394, 54.3233], [10.18, 54.37], [10.22, 54.42]] },
}

const dashboard = (over: Partial<Dashboard> = {}): Dashboard => ({
  boat: BOAT,
  status: { state: 'sailing', lastSeenAt: new Date(Date.now() - 2 * 60_000).toISOString(), lastRecordAt: '2026-06-01T09:35:00Z' },
  latest: {
    ts: '2026-06-01T09:35:00Z',
    values: {
      'navigation.position': { latitude: 54.42, longitude: 10.22 },
      'navigation.speedOverGround': 5.2 * KN,
      'navigation.headingTrue': rad(45),
      'navigation.courseOverGroundTrue': rad(48),
      'environment.wind.angleApparent': rad(-35),
      'environment.wind.speedApparent': 14 * KN,
      'environment.wind.speedTrue': 11 * KN,
      'environment.wind.directionTrue': rad(10),
      'environment.depth.belowSurface': 12.3,
      'navigation.attitude.roll': rad(-12),
      'electrical.batteries.house.capacity.stateOfCharge': 0.87,
      'navigation.speedThroughWater': null,
    },
    position: { latitude: 54.42, longitude: 10.22, ts: '2026-06-01T09:35:00Z' },
  },
  weather: {
    recordTs: '2026-06-01T09:30:00Z',
    observedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    position: { latitude: 54.4, longitude: 10.2 },
    temperature: 291.55,
    feelsLike: 290.15,
    pressure: 101_300,
    humidity: 0.7,
    windSpeed: 5,
    windDirection: rad(250),
    windGust: 8,
    clouds: 0.4,
    visibility: 10_000,
    rain1h: null,
    snow1h: null,
    conditionId: 802,
    condition: 'Clouds',
    description: 'scattered clouds',
    icon: '03d',
    simulated: false,
  },
  track,
  ...over,
})

function renderDashboard(data: Dashboard | (() => Response)) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      typeof data === 'function' ? data() : new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
  )
  const router = createMemoryRouter(
    [{ path: '/boats/:boatId', element: <Outlet context={BOAT} />, children: [{ index: true, element: <DashboardPage /> }] }],
    { initialEntries: ['/boats/7'] },
  )
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
})
afterEach(() => vi.unstubAllGlobals())

describe('dashboard', () => {
  it('shows status, conditions, track, instruments, tiles and weather', async () => {
    renderDashboard(dashboard())
    expect(await screen.findByRole('heading', { name: 'Blue Haven' })).toBeInTheDocument()
    expect(screen.getByText('Sailing')).toBeInTheDocument()
    expect(screen.getByText('last seen 2 minutes ago')).toBeInTheDocument()

    const conditions = screen.getByRole('region', { name: 'Conditions' })
    expect(conditions).toHaveTextContent('18.4°C')
    expect(conditions).toHaveTextContent('11 kn')
    expect(conditions).toHaveTextContent('12.3 m')
    expect(within(conditions).getByRole('img', { name: 'Wind from 010°' })).toBeInTheDocument()
    expect(within(conditions).getByRole('img', { name: 'scattered clouds' })).toHaveAttribute('data-kind', 'scattered')

    const summary = screen.getByRole('region', { name: 'Current track' })
    expect(summary).toHaveTextContent('1 h 05 min')
    expect(summary).toHaveTextContent('5.4 nm')
    expect(summary).toHaveTextContent('4.9 kn')
    expect(summary).toHaveTextContent('Kiel, DE')
    expect(summary).toHaveTextContent('Under way')

    const instruments = screen.getByRole('region', { name: 'Instruments' })
    expect(instruments).toHaveTextContent('5.2')
    expect(instruments).toHaveTextContent('045°')
    expect(within(instruments).getByRole('img', { name: 'Apparent wind 35° port, 14 kn' })).toBeInTheDocument()

    const tiles = screen.getByRole('region', { name: 'Boat values' })
    expect(tiles).toHaveTextContent('Heel')
    expect(tiles).toHaveTextContent('12°')
    expect(tiles).toHaveTextContent('87 %')
    expect(tiles).toHaveTextContent('6.2 kn') // top speed of the track
    expect(tiles).not.toHaveTextContent('Speed through water') // null → no tile

    const weather = screen.getByRole('region', { name: 'Weather' })
    expect(weather).toHaveTextContent('scattered clouds')
    expect(weather.querySelector('svg.weather-icon')).toHaveAttribute('data-kind', 'scattered')
    expect(weather).toHaveTextContent('1,013 hPa')
    expect(weather).toHaveTextContent('10 kn from 250°')
    expect(weather).not.toHaveTextContent('Rain')
    expect(weather).toHaveTextContent('OpenWeatherMap at the boat’s position')

    const map = screen.getByTestId('map')
    expect(map).toHaveAttribute('data-points', '3')
    expect(map).toHaveAttribute('data-boat', 'yes')
    expect(map).toHaveAttribute('data-end', 'no') // no end pin while under way
  })

  it('live: the stream replaces sections as they change', async () => {
    renderDashboard(dashboard())
    await screen.findByRole('heading', { name: 'Blue Haven' })
    const source = FakeEventSource.instances[0]!
    expect(source.url).toBe('/api/v1/boats/7/events')
    expect(screen.getByText('Connecting…')).toBeInTheDocument()

    act(() => source.emit('open'))
    expect(screen.getByText('Live')).toBeInTheDocument()

    // the query cache tells components about changes on the next tick: wait for it
    const d = dashboard()
    act(() =>
      source.emit('latest', {
        ...d.latest!,
        values: { ...d.latest!.values, 'navigation.speedOverGround': 7.1 * KN, 'environment.wind.angleApparent': rad(50) },
      }),
    )
    const instruments = screen.getByRole('region', { name: 'Instruments' })
    await waitFor(() => expect(instruments).toHaveTextContent('7.1'))
    expect(within(instruments).getByRole('img', { name: 'Apparent wind 50° starboard, 14 kn' })).toBeInTheDocument()

    act(() => source.emit('status', { ...d.status, state: 'moored' }))
    expect(await screen.findByText('Moored')).toBeInTheDocument()
    act(() => source.emit('track', { ...track, ended: true, end: { ...track.end, place: { name: 'Laboe', country: 'DE' } } }))
    expect(await screen.findByRole('region', { name: 'Last track' })).toHaveTextContent('Laboe, DE')
    expect(screen.getByTestId('map')).toHaveAttribute('data-end', 'yes')
  })

  it('offline: says how old the values are', async () => {
    renderDashboard(dashboard({ status: { state: 'offline', lastSeenAt: '2026-06-01T10:00:00Z', lastRecordAt: '2026-06-01T09:35:00Z' } }))
    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/^The boat is offline\. Values from/)).toBeInTheDocument()
  })

  it('simulated weather says so', async () => {
    renderDashboard(dashboard({ weather: { ...dashboard().weather!, simulated: true } }))
    expect(await screen.findByRole('region', { name: 'Weather' })).toHaveTextContent('Simulated weather (test data from a development server)')
  })

  it('without weather (no OpenWeatherMap key): no air temperature, no weather card', async () => {
    renderDashboard(dashboard({ weather: null }))
    const conditions = await screen.findByRole('region', { name: 'Conditions' })
    expect(conditions).not.toHaveTextContent('Air')
    expect(screen.queryByRole('region', { name: 'Weather' })).toBeNull()
  })

  it('no data yet: explains what will appear', async () => {
    renderDashboard(dashboard({ latest: null, track: null, weather: null, status: { state: 'offline', lastSeenAt: null, lastRecordAt: null } }))
    expect(await screen.findByRole('heading', { name: 'No data from the boat yet' })).toBeInTheDocument()
    expect(screen.getByText('no data received yet')).toBeInTheDocument()
    expect(screen.queryByTestId('map')).toBeNull()
  })

  it('a refused stream is retried with a delay', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderDashboard(dashboard())
      await screen.findByRole('heading', { name: 'Blue Haven' })
      const first = FakeEventSource.instances[0]!
      act(() => {
        first.readyState = FakeEventSource.CLOSED
        first.emit('error')
      })
      expect(screen.getByText('Reconnecting…')).toBeInTheDocument()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      expect(FakeEventSource.instances).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('applyDashboardEvent', () => {
  it('dashboard replaces everything; sections replace their part; unknown events change nothing', () => {
    const d = dashboard()
    expect(applyDashboardEvent(undefined, 'dashboard', d)).toBe(d)
    expect(applyDashboardEvent(undefined, 'status', d.status)).toBeUndefined()
    const moored = applyDashboardEvent(d, 'status', { ...d.status, state: 'moored' })!
    expect(moored.status.state).toBe('moored')
    expect(moored.track).toBe(d.track)
    expect(applyDashboardEvent(d, 'boat', { id: 'x' })).toBe(d)
  })
})

describe('wind dial geometry', () => {
  it('angles clockwise from the bow; Signal K port angles are negative', () => {
    expect(polar(0, 100)).toEqual({ x: 0, y: -100 })
    expect(polar(90, 100)).toEqual({ x: 100, y: 0 })
    expect(polar(-90, 100)).toEqual({ x: -100, y: 0 })
    expect(dialAngle(rad(-35))).toBeCloseTo(-35)
    expect(dialAngle(rad(200))).toBeCloseTo(-160)
    expect(arc(20, 60, 100)).toMatch(/^M 34\.202 -93\.969 A 100 100 0 0 1 86\.603 -50$/)
  })
})

describe('map hosts', () => {
  it('the server allows exactly the hosts the map loads from (Content-Security-Policy)', () => {
    const server = readFileSync(join(process.cwd(), '../server/src/web/routes.ts'), 'utf8')
    const line = /export const MAP_HOSTS = (\[[^\]]*\])/.exec(server)?.[1]
    expect(JSON.parse(line!.replace(/'/g, '"'))).toEqual([...MAP_HOSTS])
  })
})
