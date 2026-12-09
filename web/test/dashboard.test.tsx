import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, Dashboard, Track, UserBoat } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { DashboardPage } from '../src/dashboard/DashboardPage.tsx'
import { arc, dialAngle, polar } from '../src/dashboard/WindDial.tsx'
import { applyDashboardEvent } from '../src/live/useLiveDashboard.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAP_HOSTS } from '../src/map/mapStyle.ts'
import { NO_DETAILS } from './boat.ts'

// jsdom has no canvas: charts are replaced by a stand-in that shows what they were given.
vi.mock('../src/charts/TimeChart.tsx', () => ({
  TimeChart: (p: { series: Array<{ label: string }>; label: string; data: { x: number[] } }) => (
    <div data-testid="chart" role="img" aria-label={p.label} data-series={p.series.map((s) => s.label).join(',')} data-points={p.data.x.length} />
  ),
}))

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

/** Recorded values in the v2 shapes: a linear summary (avg, up to max), an angle's circular mean. */
const lin = (avg: number, max = avg, min = avg) => ({ avg, min, max, n: 300 })
const circ = (mean: number) => ({ mean, spread: 0.02, n: 300 })

const track: Track = {
  id: '42',
  start: { ts: '2026-06-01T08:30:00Z', position: { latitude: 54.3233, longitude: 10.1394 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false, home: false },
  end: { ts: '2026-06-01T09:35:00Z', position: { latitude: 54.42, longitude: 10.22 }, place: null, placeEdited: false, home: false },
  ended: false,
  locked: false,
  description: '',
  durationSeconds: 65 * 60,
  distance: 1852 * 5.4,
  avgSpeed: 4.9 * KN,
  maxSpeed: 6.2 * KN,
  trueWind: { min: 8 * KN, max: 14 * KN, gust: 18 * KN },
  pointCount: 14,
  geometry: { type: 'LineString', coordinates: [[10.1394, 54.3233], [10.18, 54.37], [10.22, 54.42]] }, engine: null,
}

const dashboard = (over: Partial<Dashboard> = {}): Dashboard => ({
  boat: BOAT,
  status: { state: 'sailing', lastSeenAt: new Date(Date.now() - 2 * 60_000).toISOString(), lastRecordAt: '2026-06-01T09:35:00Z' },
  latest: {
    ts: '2026-06-01T09:35:00Z',
    intervalSeconds: 300,
    values: {
      'navigation.position': { latitude: 54.42, longitude: 10.22 },
      'navigation.speedOverGround': lin(5.2 * KN, 6.1 * KN),
      'navigation.headingTrue': circ(rad(45)),
      'navigation.courseOverGroundTrue': circ(rad(48)),
      'environment.wind.angleApparent': circ(rad(-35)),
      'environment.wind.speedApparent': lin(14 * KN, 17 * KN),
      'environment.wind.speedTrue': lin(11 * KN, 15.7 * KN, 8 * KN), // gusts 15.7 kn
      'environment.wind.directionTrue': circ(rad(10)),
      'environment.depth.belowSurface': lin(12.3, 12.9, 11.8),
      'navigation.attitude.roll': lin(rad(-12), rad(-5), rad(-18)),
      'electrical.batteries.house.capacity.stateOfCharge': lin(0.87),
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

/** Speed and wind for the history charts: 10 snapshots, 5 minutes apart, no STW. */
let seriesRequests: URL[] = []
const SERIES = {
  from: '2026-06-01T08:30:00Z',
  to: '2026-06-01T09:35:00Z',
  bucketSeconds: 0,
  ts: Array.from({ length: 10 }, (_, i) => new Date(Date.parse('2026-06-01T08:50:00Z') + i * 300_000).toISOString()),
  values: {
    'navigation.speedOverGround': Array.from({ length: 10 }, (_, i) => (4 + i * 0.2) * KN),
    'navigation.speedThroughWater': Array.from({ length: 10 }, () => null),
    'environment.wind.speedApparent': Array.from({ length: 10 }, () => 14 * KN),
    'environment.wind.speedTrue': Array.from({ length: 10 }, () => 11 * KN),
  },
  min: {
    'navigation.speedOverGround': Array.from({ length: 10 }, (_, i) => (3.5 + i * 0.2) * KN),
    'navigation.speedThroughWater': Array.from({ length: 10 }, () => null),
    'environment.wind.speedApparent': Array.from({ length: 10 }, () => 12 * KN),
    'environment.wind.speedTrue': Array.from({ length: 10 }, () => 9 * KN),
  },
  max: {
    'navigation.speedOverGround': Array.from({ length: 10 }, (_, i) => (4 + i * 0.2) * KN), // steady: highest = average
    'navigation.speedThroughWater': Array.from({ length: 10 }, () => null),
    'environment.wind.speedApparent': Array.from({ length: 10 }, () => 16 * KN),
    'environment.wind.speedTrue': Array.from({ length: 10 }, () => 15.2 * KN),
  },
}

/** Stands in for the track page: shows where its back link would lead. */
function TrackProbe() {
  const state = useLocation().state as { back?: { to: string; label: string } } | null
  return <p data-testid="back">{state?.back ? `${state.back.label} → ${state.back.to}` : 'none'}</p>
}

function renderDashboard(data: Dashboard | (() => Response), boat: Boat | UserBoat = BOAT) {
  seriesRequests = []
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/records')) {
        seriesRequests.push(url)
        return json(SERIES)
      }
      return typeof data === 'function' ? data() : json(data)
    }),
  )
  const router = createMemoryRouter(
    [
      {
        path: '/boats/:boatId',
        element: <Outlet context={{ ...NO_DETAILS, ...boat }} />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'tracks/:trackId', element: <TrackProbe /> },
        ],
      },
    ],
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
    expect(conditions).toHaveTextContent('11.0 kn')
    expect(conditions).toHaveTextContent('12.3 m')
    // "Depth" like on board; which depth it is in the tooltip and for screen readers
    expect(within(conditions).getByTitle('Depth below surface')).toHaveTextContent('Depth')
    expect(within(conditions).getByRole('img', { name: 'Wind from 010°' })).toBeInTheDocument()
    expect(conditions).not.toHaveTextContent('Gusts') // the top row stays calm
    // gusts: the interval's highest true wind, with the instruments
    expect(screen.getByRole('region', { name: 'Boat values' })).toHaveTextContent(/15\.7\s*knGUSTGusts/) // short name shown, full name for screen readers
    expect(within(conditions).getByRole('img', { name: 'scattered clouds' })).toHaveAttribute('data-kind', 'scattered')

    const summary = screen.getByRole('region', { name: 'Current track' })
    expect(summary).toHaveTextContent('1 h 05 min')
    expect(summary).toHaveTextContent('5.4 nm')
    expect(summary).toHaveTextContent('4.9 kn')
    expect(summary).toHaveTextContent('Kiel, Germany')
    expect(summary).toHaveTextContent('Under way')

    const instruments = screen.getByRole('region', { name: 'Instruments' })
    expect(instruments).toHaveTextContent('5.2')
    expect(instruments).toHaveTextContent('045°')
    expect(within(instruments).getByRole('img', { name: 'Apparent wind 35° port, 14.0 kn' })).toBeInTheDocument()

    const tiles = screen.getByRole('region', { name: 'Boat values' })
    expect(tiles).toHaveTextContent('Heel')
    expect(tiles).toHaveTextContent('12°')
    expect(tiles).not.toHaveTextContent('battery') // batteries have their own section
    expect(screen.getByRole('region', { name: 'Batteries' })).toHaveTextContent('House87 %')
    expect(tiles).not.toHaveTextContent('Top speed') // not on the dashboard (the track page has it)
    expect(within(tiles).getByTitle('Speed through water')).toHaveTextContent('STW') // short name, the full one as tooltip
    expect(tiles).toHaveTextContent('— knSTWSpeed through water') // no value: the tile stays, with a dash, so sailing and moored show the same tiles

    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    const weather = screen.getByRole('region', { name: 'Weather' })
    expect(weather).toHaveTextContent('scattered clouds')
    expect(weather.querySelector('svg.weather-icon')).toHaveAttribute('data-kind', 'scattered')
    expect(weather).toHaveTextContent('1,013 hPa')
    expect(weather).toHaveTextContent('9.7 kn from 250°')
    expect(weather).not.toHaveTextContent('Rain')
    expect(weather).toHaveTextContent('OpenWeatherMap at the boat’s position')

    const map = screen.getByTestId('map')
    expect(map).toHaveAttribute('data-points', '3')
    expect(map).toHaveAttribute('data-boat', 'yes')
    expect(map).toHaveAttribute('data-end', 'no') // no end pin while under way
  })

  it('history: speed and wind charts over the track; series without values are left out', async () => {
    renderDashboard(dashboard())
    await userEvent.click(await screen.findByRole('tab', { name: 'History' }))
    const history = await screen.findByRole('region', { name: 'History' })
    const charts = await within(history).findAllByTestId('chart')
    expect(charts.map((c) => c.dataset.series)).toEqual(['SOG', 'AWS,TWS']) // no STW values → no STW line
    expect(charts[0]).toHaveAttribute('data-points', '10')
    expect(charts[0]).toHaveAccessibleName('Speed: SOG average 4.9 kn, highest 5.8 kn')
    // legend: newest values with their interval's highest, for every series (also when it equals the average)
    expect(history).toHaveTextContent('5.8 kn↑5.8SOG')
    expect(history).toHaveTextContent('14.0 kn↑16.0AWS')
    expect(history).toHaveTextContent('11.0 kn↑15.2TWS')
    // the request: the track's window, all four paths, at most 300 points
    const q = seriesRequests[0]!.searchParams
    expect(q.get('paths')).toBe('navigation.speedOverGround,navigation.speedThroughWater,environment.wind.speedApparent,environment.wind.speedTrue')
    expect(q.get('from')).toBe('2026-06-01T08:30:00.000Z')
    expect(q.get('maxPoints')).toBe('300')

    await userEvent.click(within(history).getByRole('button', { name: '6 h' }))
    expect(within(history).getByRole('button', { name: '6 h' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(seriesRequests.length).toBe(2))
    const span = Date.parse(seriesRequests[1]!.searchParams.get('to')!) - Date.parse(seriesRequests[1]!.searchParams.get('from')!)
    expect(span / 3_600_000).toBeCloseTo(6, 1)
  })

  it('live: the stream replaces sections as they change', async () => {
    renderDashboard(dashboard())
    await screen.findByRole('heading', { name: 'Blue Haven' })
    const source = FakeEventSource.instances[0]!
    expect(source.url).toBe('/api/v1/boats/7/events')
    // the connection itself shows nothing while it works (connecting, connected)
    expect(screen.queryByText('Connecting…')).toBeNull()
    act(() => source.emit('open'))
    expect(screen.queryByText('Live')).toBeNull()
    expect(screen.queryByText('Reconnecting…')).toBeNull()

    // the query cache tells components about changes on the next tick: wait for it
    const d = dashboard()
    act(() =>
      source.emit('latest', {
        ...d.latest!,
        values: { ...d.latest!.values, 'navigation.speedOverGround': lin(7.1 * KN), 'environment.wind.angleApparent': circ(rad(50)) },
      }),
    )
    const instruments = screen.getByRole('region', { name: 'Instruments' })
    await waitFor(() => expect(instruments).toHaveTextContent('7.1'))
    expect(within(instruments).getByRole('img', { name: 'Apparent wind 50° starboard, 14.0 kn' })).toBeInTheDocument()

    act(() => source.emit('status', { ...d.status, state: 'moored' }))
    expect(await screen.findByText('Moored')).toBeInTheDocument()
    act(() => source.emit('track', { ...track, ended: true, end: { ...track.end, place: { name: 'Laboe', country: 'DE' } } }))
    expect(await screen.findByRole('region', { name: 'Last track' })).toHaveTextContent('Laboe, Germany')
    expect(screen.getByTestId('map')).toHaveAttribute('data-end', 'yes')
  })

  it('tabs: instruments first, then the one chosen last; arrow keys; the weather tab stays without weather', async () => {
    renderDashboard(dashboard())
    const instruments = await screen.findByRole('tab', { name: 'Instruments' })
    expect(instruments).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Instruments')
    // conditions and track stay visible whatever the tab
    expect(screen.getByRole('region', { name: 'Conditions' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Current track' })).toBeInTheDocument()

    instruments.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'History' })).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: 'Weather' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Instruments' })).toBeNull() // hidden tabs aren't rendered
    expect(localStorage.getItem('tellwind.dashboardTab')).toBe('weather')
    cleanup()

    // next visit, a boat without weather: the tab is still there, with a short note
    renderDashboard(dashboard({ weather: null }))
    expect(await screen.findByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Weather not available')
  })

  it('batteries: one row each, house and starter first; charge bar; low charge in words; current direction', async () => {
    const d = dashboard()
    renderDashboard({
      ...d,
      latest: {
        ...d.latest!,
        values: {
          ...d.latest!.values,
          'electrical.batteries.house.capacity.stateOfCharge': lin(0.22),
          'electrical.batteries.house.voltage': lin(12.31),
          'electrical.batteries.house.current': lin(-6.4),
          'electrical.batteries.starter.voltage': lin(12.7),
          'electrical.batteries.starter.current': lin(0.03),
          'electrical.batteries.bow.capacity.stateOfCharge': lin(0.1),
          'electrical.batteries.bow.current': lin(2.5),
          'electrical.batteries.solar.voltage': null,
        },
      },
    })
    const section = await screen.findByRole('region', { name: 'Batteries' })
    const rows = within(section).getAllByRole('listitem')
    expect(rows.map((r) => r.querySelector('.battery-name')!.textContent)).toEqual(['House', 'Starter', 'Bow']) // solar: no values
    expect(rows[0]).toHaveTextContent('22 %low')
    expect(rows[0]).toHaveTextContent('12.3 V')
    expect(rows[0]).toHaveTextContent('6.4 A discharging')
    expect(within(rows[0]!).getByRole('meter', { name: 'House battery state of charge' })).toHaveAttribute('aria-valuenow', '22')
    expect(rows[1]).toHaveTextContent('12.7 V')
    expect(rows[1]).not.toHaveTextContent('charging') // 0.03 A: no direction
    expect(within(rows[1]!).queryByRole('meter')).toBeNull() // no state of charge
    expect(rows[2]).toHaveTextContent('10 %very low')
    expect(rows[2]).toHaveTextContent('2.5 A charging')
  })

  it('motoring: the status says so, and the battery that shows the engine says it runs', async () => {
    const d = dashboard()
    const values = (starter: number) => ({ ...d.latest!.values, 'electrical.batteries.starter.voltage': lin(starter) })
    const boat: UserBoat = { ...BOAT, source: 'signalk', role: 'owner', owner: 'skipper', engine: { battery: 'starter', threshold: 13.3 }, ...NO_DETAILS }
    renderDashboard({ ...d, status: { ...d.status, state: 'motoring' }, latest: { ...d.latest!, values: values(14.1) } }, boat)
    expect(await screen.findByText('Motoring')).toHaveClass('status-motoring')
    const rows = within(screen.getByRole('region', { name: 'Batteries' })).getAllByRole('listitem')
    expect(within(rows[0]!).queryByText(/^Engine/)).toBeNull() // house: not the engine's battery
    expect(within(rows[1]!).getByText('Engine on')).toHaveAttribute('title', expect.stringContaining('13.3 V'))
    cleanup()
    renderDashboard({ ...d, latest: { ...d.latest!, values: values(12.8) } }, boat)
    const starter = within(await screen.findByRole('region', { name: 'Batteries' })).getAllByRole('listitem')[1]!
    expect(within(starter).getByText('Engine off')).toBeInTheDocument()
    cleanup()
    renderDashboard({ ...d, latest: { ...d.latest!, values: values(14.1) } }) // no engine detection
    expect(within(await screen.findByRole('region', { name: 'Batteries' })).queryByText(/^Engine/)).toBeNull()
  })

  it('no battery values: no battery section', async () => {
    const d = dashboard()
    const values = Object.fromEntries(Object.entries(d.latest!.values).filter(([k]) => !k.startsWith('electrical.')))
    renderDashboard({ ...d, latest: { ...d.latest!, values } })
    await screen.findByRole('region', { name: 'Instruments' })
    expect(screen.queryByRole('region', { name: 'Batteries' })).toBeNull()
  })

  it('offline: says how old the values are', async () => {
    renderDashboard(dashboard({ status: { state: 'offline', lastSeenAt: '2026-06-01T10:00:00Z', lastRecordAt: '2026-06-01T09:35:00Z' } }))
    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/^The boat is offline\. Values from/)).toBeInTheDocument()
  })

  it('simulated weather says so', async () => {
    renderDashboard(dashboard({ weather: { ...dashboard().weather!, simulated: true } }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Weather' }))
    expect(await screen.findByRole('region', { name: 'Weather' })).toHaveTextContent('Simulated weather (test data from a development server)')
  })

  it('without weather (no OpenWeatherMap key): no air temperature, no weather card', async () => {
    renderDashboard(dashboard({ weather: null }))
    const conditions = await screen.findByRole('region', { name: 'Conditions' })
    expect(conditions).not.toHaveTextContent('Air')
    expect(screen.queryByRole('region', { name: 'Weather' })).toBeNull()
  })

  it("the boat's model and year next to its name, ⓘ with every detail (MMSI too); a start at home says so", async () => {
    const d = dashboard()
    const boat: UserBoat = {
      ...BOAT,
      source: 'signalk',
      role: 'owner',
      owner: 'skipper',
      engine: null,
      ...NO_DETAILS,
      details: { ...NO_DETAILS.details, model: 'Hallberg-Rassy 31', yearBuilt: 1985, mmsi: '211234560' },
    }
    renderDashboard({ ...d, track: { ...d.track!, start: { ...d.track!.start, home: true } } }, boat)
    expect(await screen.findByText('Hallberg-Rassy 31 (1985)')).toBeInTheDocument()
    expect(screen.getByText(/· home harbour/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'About Blue Haven' }))
    expect(within(screen.getByRole('dialog', { name: 'Blue Haven' })).getByText('211234560')).toBeInTheDocument()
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
      act(() => FakeEventSource.instances[1]!.emit('open'))
      expect(screen.queryByText('Reconnecting…')).toBeNull() // back: the note goes away
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('track details link', () => {
  it("tells the track page to lead back to the dashboard", async () => {
    renderDashboard(dashboard())
    await userEvent.click(await screen.findByRole('link', { name: /Details/ }))
    expect(await screen.findByTestId('back')).toHaveTextContent('Dashboard → /boats/7')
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

describe('depth', () => {
  it('below surface, else below transducer, else below keel', async () => {
    const { depthOf } = await import('../src/dashboard/values.ts')
    const lin = (avg: number) => ({ avg, min: avg, max: avg, n: 300 })
    const latest = (values: Record<string, unknown>) => ({ ts: '2026-06-01T10:00:00Z', values }) as never
    expect(depthOf(latest({ 'environment.depth.belowKeel': lin(2), 'environment.depth.belowTransducer': lin(3), 'environment.depth.belowSurface': lin(3.5) }))).toEqual({ value: 3.5, kind: 'surface' })
    expect(depthOf(latest({ 'environment.depth.belowKeel': lin(2), 'environment.depth.belowTransducer': lin(3) }))).toEqual({ value: 3, kind: 'transducer' })
    expect(depthOf(latest({ 'environment.depth.belowKeel': lin(2) }))).toEqual({ value: 2, kind: 'keel' })
    expect(depthOf(latest({}))).toBeNull()
  })
})
