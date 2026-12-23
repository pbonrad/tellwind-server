import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, Dashboard, Track, UserBoat, WeatherNow } from '../src/api/schema.gen.ts'
import { useConnection } from '../src/app/connection.ts'
import { createQueryClient } from '../src/app/session.ts'
import { DashboardPage, Instruments } from '../src/dashboard/DashboardPage.tsx'
import { boatAtIndex, SpeedWindCharts } from '../src/dashboard/HistoryCharts.tsx'
import { arc, dialAngle, polar } from '../src/dashboard/WindDial.tsx'
import { applyDashboardEvent } from '../src/live/useLiveDashboard.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAP_HOSTS } from '../src/map/mapStyle.ts'
import { NO_DETAILS } from './boat.ts'

// jsdom has no canvas: charts are replaced by a stand-in that shows what they were given.
vi.mock('../src/charts/TimeChart.tsx', () => ({
  TimeChart: (p: { series: Array<{ label: string }>; label: string; data: { x: number[] }; onHover?: (i: number | null) => void }) => (
    <>
      <div data-testid="chart" role="img" aria-label={p.label} data-series={p.series.map((s) => s.label).join(',')} data-points={p.data.x.length} />
      {/* stands in for pointing at the chart's fourth point, and leaving it */}
      <button type="button" data-testid="point" onClick={() => p.onHover?.(3)} />
      <button type="button" data-testid="leave" onClick={() => p.onHover?.(null)} />
    </>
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
  start: { ts: '2026-06-01T08:30:00Z', position: { latitude: 54.3233, longitude: 10.1394 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false, home: false, harbour: null },
  end: { ts: '2026-06-01T09:35:00Z', position: { latitude: 54.42, longitude: 10.22 }, place: null, placeEdited: false, home: false, harbour: null },
  ended: false,
  locked: false,
  description: '',
  durationSeconds: 65 * 60,
  distance: 1852 * 5.4,
  avgSpeed: 4.9 * KN,
  maxSpeed: 6.2 * KN,
  trueWind: { min: 8 * KN, max: 14 * KN, gust: 18 * KN },
  level: null,
  sailIndex: null,
  pointCount: 14,
  geometry: { type: 'LineString', coordinates: [[10.1394, 54.3233], [10.18, 54.37], [10.22, 54.42]] }, engine: null,
}

const dashboard = (over: Partial<Dashboard> = {}): Dashboard => ({
  boat: BOAT,
  status: { state: 'sailing', online: true, activity: 'sailing', lastSeenAt: new Date(Date.now() - 2 * 60_000).toISOString(), lastRecordAt: '2026-06-01T09:35:00Z' },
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
    waves: null,
    seaTemperature: null,
    waterCurrent: null,
    seaLevel: null,
    source: 'open-meteo',
    kind: 'live',
    simulated: false,
  },
  track,
  trackWeather: [],
  motoring: null,
  mooring: null,
  destination: null,
  course: null,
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
  positions: Array.from({ length: 10 }, (_, i) => [54.3 + i * 0.01, 10.1] as [number, number]),
}

/** Stands in for the track page: shows where its back link would lead. */
function TrackProbe() {
  const state = useLocation().state as { back?: { to: string; label: string } } | null
  return <p data-testid="back">{state?.back ? `${state.back.label} → ${state.back.to}` : 'none'}</p>
}

/** Weather where the boat lies (mooring mode): now and the next 5 days, from an hour ago on. */
const weatherNow = (): WeatherNow => {
  const first = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000
  return {
    position: { latitude: 54.42, longitude: 10.22 },
    current: {
      ...dashboard().weather!,
      observedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      waves: { height: 0.6, direction: rad(270), period: 3.5, swellHeight: 0.2, swellDirection: null, swellPeriod: 6.6 },
      seaTemperature: 287.15,
      waterCurrent: { drift: 0.4, set: rad(120) },
      seaLevel: 0.42,
    },
    sun: { rise: '2026-06-01T02:50:00Z', set: '2026-06-01T19:40:00Z' },
    pressureTrend: { change: -250, basis: 'observed' },
    tide: { trend: 'rising', high: { ts: new Date(Date.now() + 2 * 3_600_000).toISOString(), height: 0.6 }, low: null },
    source: 'open-meteo',
    forecast: Array.from({ length: 40 }, (_, i) => ({
      ts: new Date(first + i * 3 * 3_600_000).toISOString(),
      temperature: 285 + (i % 8),
      windSpeed: 5 + (i % 5),
      windDirection: rad(240),
      windGust: 8 + (i % 5),
      pressure: 101_300,
      humidity: 0.7,
      clouds: 0.4,
      precipitation: i === 2 ? 0.6 : 0,
      rain3h: null,
      snow3h: null,
      conditionId: 802,
      condition: 'Clouds',
      description: 'scattered clouds',
      icon: '03d',
      waveHeight: i < 4 ? 0.6 : null, waveDirection: null, wavePeriod: null,
    })),
    simulated: false,
  }
}

/** Requests besides the dashboard's: method and path. */
let otherRequests: string[] = []

function renderDashboard(data: Dashboard | (() => Response), boat: Boat | UserBoat = BOAT, opts: { weatherNow?: WeatherNow | 'unavailable'; url?: string } = {}) {
  seriesRequests = []
  otherRequests = []
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/records')) {
        seriesRequests.push(url)
        return json(SERIES)
      }
      if (url.pathname.endsWith('/weather/now')) {
        const w = opts.weatherNow ?? weatherNow()
        return w === 'unavailable'
          ? new Response(JSON.stringify({ error: 'unavailable', message: 'Weather is not available' }), { status: 503, headers: { 'Retry-After': '60' } })
          : json(w)
      }
      if (url.pathname.endsWith('/moored')) {
        otherRequests.push(`${init?.method ?? 'GET'} ${url.pathname}`)
        return new Response(null, { status: 204 })
      }
      if (url.pathname.includes('/tracks')) return json({ tracks: [] })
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
    { initialEntries: [opts.url ?? '/boats/7'] },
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
  it('without the boat\'s true wind the corner shows the forecast\'s, named as such (sailor review S1)', () => {
    const d = dashboard()
    const values = { ...d.latest!.values, 'environment.wind.speedTrue': null }
    const { unmount } = render(<Instruments d={{ ...d, latest: { ...d.latest!, values } }} />)
    const instruments = screen.getByRole('region', { name: 'Instruments' })
    expect(instruments).toHaveTextContent('not measured on board9.7 kn') // the weather's wind, never "TWS" (label above the number)
    expect(within(instruments).getByTitle('Wind from the weather forecast, not measured on board')).toHaveTextContent('Forecast')
    expect(within(instruments).queryByText('TWS')).toBeNull()
    unmount()
    // share pages: the everyday word, then "forecast" where the abbreviation stands
    render(<Instruments d={{ ...d, latest: { ...d.latest!, values } }} plain />)
    expect(screen.getByRole('region', { name: 'Instruments' })).toHaveTextContent('Wind · ForecastWind from the weather forecast, not measured on board9.7 kn')
  })

  it('shows the speed through the water when the boat has a log, else over ground', () => {
    const d = dashboard()
    const values = { ...d.latest!.values, 'navigation.speedThroughWater': lin(4.8 * KN) }
    render(<Instruments d={{ ...d, latest: { ...d.latest!, values } }} />)
    const instruments = screen.getByRole('region', { name: 'Instruments' })
    expect(instruments).toHaveTextContent('STWSpeed through water4.8 kn')
    expect(within(instruments).queryByText('SOG')).toBeNull()
  })

  it('shows status, the track like the track page, the instruments around the dial and weather', async () => {
    renderDashboard(dashboard({ trackWeather: [{ ...dashboard().weather!, recordTs: '2026-06-01T09:00:00Z', temperature: 290.15 }] }))
    expect(await screen.findByRole('heading', { name: 'Blue Haven' })).toBeInTheDocument()
    expect(screen.getByText('Sailing')).toBeInTheDocument()
    expect(screen.getByText('Online')).toBeInTheDocument()
    expect(screen.getByText('last seen 2 minutes ago')).toBeInTheDocument()
    // no row of conditions and no tiles any more: the dial carries depth and true wind
    expect(screen.queryByRole('region', { name: 'Conditions' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Boat values' })).toBeNull()

    const summary = screen.getByRole('region', { name: 'Current track' })
    expect(summary).toHaveTextContent('1 h 05 min')
    expect(summary).toHaveTextContent('5.4 nm')
    expect(summary).toHaveTextContent('4.9 kn')
    expect(summary).toHaveTextContent('6.2 knTop speed')
    expect(summary).toHaveTextContent('gusts up to 18.0 kn')
    expect(summary).toHaveTextContent('Start: Kiel, Germany')
    expect(summary).toHaveTextContent('Under way')
    expect(within(summary).getByRole('button', { name: 'Correct name: Start' })).toBeInTheDocument()

    const instruments = screen.getByRole('region', { name: 'Instruments' })
    expect(instruments).toHaveTextContent('SOGSpeed5.2 kn')
    expect(instruments).toHaveTextContent('HDGHeading045°')
    expect(instruments).toHaveTextContent('12.3 m')
    expect(instruments).toHaveTextContent('TWSTrue wind speed11.0 kn')
    // short names on screen; which depth it is in the tooltip and for screen readers
    expect(within(instruments).getByTitle('Depth below surface')).toHaveTextContent('DEPTH')
    expect(within(instruments).getByTitle('True wind speed')).toHaveTextContent('TWS')
    expect(within(instruments).getByRole('img', { name: 'Apparent wind 35° port, 14.0 kn' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Batteries' })).toHaveTextContent('House87 %')

    // under way too: the weather where the boat is now, with waves, and the forecast (0.13)
    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    const weather = await screen.findByRole('region', { name: 'Weather' })
    expect(weather).toHaveTextContent('scattered clouds')
    expect(weather.querySelector('svg.weather-icon')).toHaveAttribute('data-kind', 'scattered')
    // air, sea and tide below the forecast (0.27, owner's wish)
    const more = document.querySelector('details.weather-more') as HTMLDetailsElement
    expect(weather).not.toContainElement(more)
    expect(screen.getByRole('region', { name: 'Forecast' }).compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(more).toHaveTextContent('1,013 hPa')
    expect(weather).toHaveTextContent('9.7 kn from 250°')
    expect(weather).toHaveTextContent('Waves0.6 m from 270°every 4 s')
    expect(more).toHaveTextContent(/Swell0.2 m( from [0-9]+°)?every 7 s/)
    expect(more).toHaveTextContent('Water14.0 °C')
    // the current flows to 120° (its arrow points there), the tide rises, high water in 2 hours (0.13.1)
    expect(more).toHaveTextContent('Current0.8 kn flowing to 120°')
    expect(more).toHaveTextContent('Rising+0.4 m')
    expect(within(more).getByText('High')).toBeInTheDocument()
    expect(within(more).queryByText('Low')).toBeNull()
    // wind, waves and rain as readings at the top, then the rest in groups (0.15.1, owner's wish: less dense)
    const dts = (selector: string, within: Element = weather) => [...within.querySelectorAll(selector)].map((dt) => dt.textContent)
    expect(dts('.weather-tile > dt')).toEqual(['Wind', 'Waves', 'Rain'])
    expect(dts('.weather-group > dt', more)).toEqual(['Air', 'Sea', 'Tide'])
    // the groups behind a plain disclosure, closed at first (0.17, owner's decision)
    expect(more.open).toBe(false)
    expect(more.querySelector('summary')).toHaveTextContent(/^Air · Sea · Tide$/)
    expect(weather).toHaveTextContent('gusts')
    // the source and credit below the forecast, not in the card
    expect(weather).not.toHaveTextContent('At the boat, ')
    expect(screen.getByText(/^At the boat, /)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Weather data by Open-Meteo.com' })[0]).toHaveAttribute('href', 'https://open-meteo.com/')
    expect(within(screen.getByRole('region', { name: 'Forecast' })).getByRole('button', { name: 'Waves' })).toBeInTheDocument()
    // below it the weather along the track: the table only (0.17), newest first
    const along = screen.getByRole('region', { name: 'Along the track' })
    expect(within(along).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Time', 'Weather', 'Windkn'])
    expect(along.querySelector('tbody tr:not(.route-weather-day)')).toHaveTextContent('17')
    expect(screen.queryByLabelText('The weather on this track at a glance')).toBeNull()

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
    expect(charts.map((c) => c.dataset.series)).toEqual(['SOG', 'AWS,TWS']) // no STW values → no STW line; no roll → no heel chart
    expect(charts[0]).toHaveAttribute('data-points', '10')
    expect(charts[0]).toHaveAccessibleName('Speed: SOG average 4.9 kn, highest 5.8 kn')
    // legend: newest values with their interval's highest, for every series (also when it equals the average)
    expect(history).toHaveTextContent('5.8 knmax 5.8SOG')
    expect(history).toHaveTextContent('14.0 knmax 16.0AWS')
    expect(history).toHaveTextContent('11.0 knmax 15.2TWS')
    // the request: the track's window, all five paths, at most 300 points
    const q = seriesRequests[0]!.searchParams
    expect(q.get('paths')).toBe(
      'navigation.speedOverGround,navigation.speedThroughWater,environment.wind.speedApparent,environment.wind.speedTrue,environment.wind.angleTrueWater,navigation.attitude.roll',
    )
    expect(q.get('from')).toBe('2026-06-01T08:30:00.000Z')
    expect(q.get('maxPoints')).toBe('300')

    await userEvent.click(within(history).getByRole('button', { name: '6 h' }))
    expect(within(history).getByRole('button', { name: '6 h' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(seriesRequests.length).toBe(2))
    const span = Date.parse(seriesRequests[1]!.searchParams.get('to')!) - Date.parse(seriesRequests[1]!.searchParams.get('from')!)
    expect(span / 3_600_000).toBeCloseTo(6, 1)
  })

  it('history of a finished track: the legend shows the average and top over the whole track', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(SERIES), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SpeedWindCharts source={{ boatId: '1' }} from={new Date('2026-06-01T08:30:00Z')} to={new Date('2026-06-01T10:00:00Z')} whole />
      </QueryClientProvider>,
    )
    const chart = (await screen.findAllByTestId('chart'))[0]!
    expect(chart).toHaveAccessibleName('Speed: SOG average 4.9 kn, highest 5.8 kn')
    // not the last interval's value (5.8): the average over the window, and its highest value
    expect(document.body).toHaveTextContent(/4\.9 knmax 5\.\dSOG/)
  })

  it('history: the true wind angle as its size, side and band (0.17)', async () => {
    const deg = (d: number) => (d * Math.PI) / 180
    const withAngle = {
      ...SERIES,
      values: { ...SERIES.values, 'environment.wind.angleTrueWater': SERIES.ts.map((_, i) => (i < 5 ? deg(-45) : deg(100))) },
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(withAngle), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SpeedWindCharts source={{ boatId: '1' }} from={new Date('2026-06-01T08:30:00Z')} to={new Date('2026-06-01T10:00:00Z')} />
      </QueryClientProvider>,
    )
    const charts = await screen.findAllByTestId('chart')
    expect(charts.map((c) => c.getAttribute('data-series'))).toEqual(['SOG', 'AWS,TWS', 'Port,Starboard']) // the wind angle: one line per side
    // at rest the newest: 100° on starboard, reaching; pointing at the fourth: 45° on port, upwind
    expect(document.body).toHaveTextContent('100° starboard · reaching')
    await userEvent.click(screen.getAllByTestId('point')[0]!)
    expect(document.body).toHaveTextContent('45° port · upwind')
  })

  it('history: pointing at a chart tells where the boat was, for the map (0.17)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(SERIES), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const onPosition = vi.fn()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SpeedWindCharts source={{ boatId: '1' }} from={new Date('2026-06-01T08:30:00Z')} to={new Date('2026-06-01T10:00:00Z')} whole onPosition={onPosition} />
      </QueryClientProvider>,
    )
    await screen.findAllByTestId('chart')
    await userEvent.click(screen.getAllByTestId('point')[0]!)
    // heading north to the next fix; no wind without the boat's TWA
    await waitFor(() => expect(onPosition).toHaveBeenLastCalledWith({ position: { latitude: 54.33, longitude: 10.1 }, direction: 0, wind: null }))
    await userEvent.click(screen.getAllByTestId('leave')[0]!)
    await waitFor(() => expect(onPosition).toHaveBeenLastCalledWith(null)) // after the short delay for crossing to the next chart
  })

  it('history: the boat on the map gets its measured wind, from = course + TWA, and the wind angle (0.17)', () => {
    const data = {
      x: [0, 300, 600],
      y: { 'environment.wind.speedTrue': [10, 10, 10], 'environment.wind.angleTrueWater': [-50, -50, 120] },
      positions: [[54.3, 10.1], [54.31, 10.1], null] as Array<[number, number] | null>,
    }
    const first = boatAtIndex(data, 0)!
    expect(first.direction).toBeCloseTo(0, 6) // north
    expect((first.wind!.from * 180) / Math.PI).toBeCloseTo(310, 6) // 50° on port: from the north-west
    expect(first.wind!.speed).toBeCloseTo(10 * KN, 6) // shown in kn, handed over in m/s
    expect(first.wind!.angle).toMatchObject({ side: 'port', band: 'upwind' })
    expect(first.wind!.measured).toBe(true)
    expect(boatAtIndex(data, 1)!.direction).toBeCloseTo(0, 6) // at the end: from the fix before
    expect(boatAtIndex(data, 2)).toBeNull() // no fix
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

    act(() => source.emit('status', { ...d.status, state: 'moored', activity: 'moored' }))
    expect(await screen.findByText('Moored')).toBeInTheDocument()
    act(() => source.emit('track', { ...track, ended: true, end: { ...track.end, place: { name: 'Laboe', country: 'DE' } } }))
    expect(await screen.findByRole('region', { name: 'Last track' })).toHaveTextContent('End: Laboe, Germany')
    expect(screen.getByTestId('map')).toHaveAttribute('data-end', 'yes')
  })

  it('tabs: instruments first, then the one chosen last; arrow keys; the weather tab stays without weather', async () => {
    renderDashboard(dashboard())
    const instruments = await screen.findByRole('tab', { name: 'Instruments' })
    expect(instruments).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Instruments')
    // the track stays visible whatever the tab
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
    renderDashboard(dashboard({ weather: null }), BOAT, { weatherNow: 'unavailable' })
    expect(await screen.findByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(await within(screen.getByRole('tabpanel')).findByText('Weather not available')).toBeInTheDocument()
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
    renderDashboard({ ...d, status: { ...d.status, state: 'motoring', activity: 'motoring' }, latest: { ...d.latest!, values: values(14.1) } }, boat)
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
    renderDashboard(dashboard({ status: { state: 'offline', online: false, activity: 'underway', lastSeenAt: '2026-06-01T10:00:00Z', lastRecordAt: '2026-06-01T09:35:00Z' } }))
    // went silent under way: the pill says so, Offline on its own
    expect(await screen.findByText('Under way')).toBeInTheDocument()
    expect(screen.getByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/^The boat is offline\. Values from/)).toBeInTheDocument()
  })

  it('simulated weather says so', async () => {
    renderDashboard(dashboard(), BOAT, { weatherNow: { ...weatherNow(), source: 'simulated', simulated: true } })
    await userEvent.click(await screen.findByRole('tab', { name: 'Weather' }))
    await screen.findByRole('region', { name: 'Weather' })
    // the source line at the very bottom, after the forecast (owner's wish)
    const line = screen.getByText(/^Simulated weather \(test data from a development server\)/)
    expect(screen.getByRole('region', { name: 'Forecast' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('without weather (WEATHER_SERVICE=off): no weather card, no connection banner; true wind only from the boat', async () => {
    const d = dashboard({ weather: null })
    renderDashboard(d, BOAT, { weatherNow: 'unavailable' })
    await userEvent.click(await screen.findByRole('tab', { name: 'Weather' }))
    expect(await within(screen.getByRole('tabpanel')).findByText('Weather not available')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Weather' })).toBeNull()
    expect(renderHook(() => useConnection()).result.current).toBe('ok') // the server is there, only the weather is not
  })

  it("the boat's model and year next to its name, ⓘ with every detail (MMSI too); a start at home: its pin, the words only for screen readers", async () => {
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
    expect(screen.queryByText(/· home harbour/)).toBeNull()
    expect(screen.getByRole('region', { name: 'Current track' })).toHaveTextContent('Kiel, Germany, home harbour')
    await userEvent.click(screen.getByRole('button', { name: 'About Blue Haven' }))
    expect(within(screen.getByRole('dialog', { name: 'Blue Haven' })).getByText('211234560')).toBeInTheDocument()
  })

  it('no data yet: explains what will appear', async () => {
    renderDashboard(dashboard({ latest: null, track: null, weather: null, status: { state: 'offline', online: false, activity: null, lastSeenAt: null, lastRecordAt: null } }))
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

describe('track link', () => {
  it('the label "Current track" opens the track page, which leads back to the dashboard', async () => {
    renderDashboard(dashboard())
    await userEvent.click(await screen.findByRole('link', { name: 'Current track' }))
    expect(await screen.findByTestId('back')).toHaveTextContent('Dashboard → /boats/7')
  })
})

describe('applyDashboardEvent', () => {
  it('dashboard replaces everything; sections replace their part; unknown events change nothing', () => {
    const d = dashboard()
    expect(applyDashboardEvent(undefined, 'dashboard', d)).toBe(d)
    expect(applyDashboardEvent(undefined, 'status', d.status)).toBeUndefined()
    const moored = applyDashboardEvent(d, 'status', { ...d.status, state: 'moored', activity: 'moored' })!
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

describe('mooring mode', () => {
  const moored = (over: Partial<Dashboard> = {}) =>
    dashboard({
      status: { state: 'offline', online: false, activity: 'moored', lastSeenAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), lastRecordAt: '2026-06-01T09:35:00Z' },
      track: { ...track, ended: true, end: { ...track.end, place: { name: 'Strande', country: 'DE' } } },
      mooring: {
        position: { latitude: 54.42, longitude: 10.22, ts: '2026-06-01T09:35:00Z' },
        place: { name: 'Strande', country: 'DE' },
        home: false,
        arrivedAt: '2026-06-01T09:35:00Z',
        lastTrackId: '42',
        marked: false,
      },
      ...over,
    })

  it.each(['under way', 'moored'])('the course is the first section in Instruments, %s', async (mode) => {
    const course: Dashboard['course'] = {
      control: true, reachable: true, pilotInTrackMode: false, pilotModeUnknown: false, pending: null, problem: null,
      following: { source: 'signalk', routeId: null, reverse: false, point: 2, pointTotal: 4, name: null, position: null, distance: 1852, timeToGo: null, asOf: new Date().toISOString() },
    }
    renderDashboard(mode === 'moored' ? moored({ course }) : dashboard({ course }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Instruments' }))
    const panel = screen.getByRole('tabpanel')
    const section = within(panel).getByRole('region', { name: 'Course on the instruments' })
    expect(section.textContent).toContain('Next waypoint 2 of 4')
    expect(section.compareDocumentPosition(panel.querySelector('.instruments')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    expect(screen.queryByRole('region', { name: 'Course on the instruments' })).toBeNull()
  })

  it('where the boat lies, since when and the weather there instead of the track', async () => {
    renderDashboard(moored())
    const where = await screen.findByRole('region', { name: 'Moored at' })
    // moored, also while offline; the line beside it says offline
    expect(screen.getByText('Moored')).toBeInTheDocument()
    expect(screen.getByText('Offline')).toBeInTheDocument()
    expect(screen.getByText('last seen 3 hours ago')).toBeInTheDocument()
    expect(where).toHaveTextContent('Strande, Germany')
    expect(where).toHaveTextContent(/Arrived .*2026/)
    // no track summary; tabs as under way without History, same order, Weather first while moored (0.17)
    expect(screen.queryByRole('region', { name: 'Last track' })).toBeNull()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Instruments', 'Weather'])
    expect(screen.getByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('region', { name: 'Batteries' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark as moored' })).toBeNull()

    const weather = await screen.findByRole('region', { name: 'Weather' })
    expect(weather).toHaveTextContent('scattered clouds')
    // sunrise and sunset under the description; the wind has an arrow, its direction in words for screen readers
    expect(weather.querySelector('.weather-headline .sun-times')).not.toBeNull()
    expect(weather).toHaveTextContent('Sunrise')
    expect(weather).toHaveTextContent('Sunset')
    expect(weather.querySelector('.weather-tile-value .wind-arrow')).not.toBeNull()
    // the pressure's tendency as an arrow with words; the chance of rain instead of the cloud cover
    expect(document.querySelector('.weather-more')).toHaveTextContent('falling, 2.5 hPa in the last 3 hours')
    expect(weather).toHaveTextContent('Rain')
    expect(weather).toHaveTextContent('next 3 hours')
    expect(screen.queryByText('Clouds')).toBeNull()
    const forecast = screen.getByRole('region', { name: 'Forecast' })
    const hours = within(forecast).getByRole('list', { name: 'Next 24 hours' })
    expect(within(hours).getAllByRole('listitem').length).toBeGreaterThanOrEqual(7)
    expect(hours).toHaveTextContent('Chance of rain: 60 %')
    expect(within(within(forecast).getByRole('list', { name: 'Next days' })).getAllByRole('listitem').length).toBeGreaterThanOrEqual(3)

    const map = screen.getByTestId('map')
    expect(map).toHaveAttribute('data-points', '0') // the boat alone
    expect(map).toHaveAttribute('data-boat', 'yes')

    // the instruments and batteries one tab away, with their age while offline; the choice kept for moored mode
    await userEvent.click(screen.getByRole('tab', { name: 'Instruments' }))
    expect(screen.getByText(/The boat is offline. Values from/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Instruments' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Batteries' })).toHaveTextContent('House87 %')
    expect(localStorage.getItem('tellwind.mooredTab')).toBe('instruments')
    expect(localStorage.getItem('tellwind.dashboardTab')).toBeNull()

    // the last track's page, with the way back
    await userEvent.click(within(where).getByRole('link', { name: 'Last track' }))
    expect(await screen.findByTestId('back')).toHaveTextContent('Dashboard → /boats/7')
  })

  it('online: the instruments without their age; a remembered History tab under way opens Weather moored', async () => {
    localStorage.setItem('tellwind.dashboardTab', 'history')
    localStorage.setItem('tellwind.mooredTab', 'instruments')
    renderDashboard(moored({ status: { state: 'moored', online: true, activity: 'moored', lastSeenAt: new Date().toISOString(), lastRecordAt: '2026-06-01T09:35:00Z' } }))
    expect(await screen.findByRole('tab', { name: 'Instruments' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: 'Batteries' })).toHaveTextContent('House87 %')
    expect(screen.queryByText(/The boat is offline/)).toBeNull()
  })

  it('?tab=history while moored opens the Weather tab', async () => {
    renderDashboard(moored(), BOAT, { url: '/boats/7?tab=history' })
    expect(await screen.findByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
  })

  it('weather not available: says so and why, the rest stays; "Try again" asks again (0.17)', async () => {
    renderDashboard(moored())
    let answering = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/weather/now')
          ? answering
            ? new Response(JSON.stringify(weatherNow()), { status: 200, headers: { 'Content-Type': 'application/json' } })
            : new Response(JSON.stringify({ error: 'unavailable', message: 'Weather is not available' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify(moored()), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      ),
    )
    expect(await screen.findByRole('region', { name: 'Moored at' })).toBeInTheDocument()
    // after one retry
    expect(await screen.findByText('Weather not available', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByText('The weather service isn’t answering right now.')).toBeInTheDocument()
    answering = true
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Weather now' })).toBeInTheDocument()
  })

  it('"Mark as moored" while under way, after a confirmation; a mark set by hand can be taken back', async () => {
    renderDashboard(dashboard())
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as moored' }))
    const dialog = screen.getByRole('dialog', { name: 'Mark the boat as moored?' })
    expect(dialog).toHaveTextContent('The current track ends where the boat stopped moving')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as moored' }))
    await waitFor(() => expect(otherRequests).toEqual(['POST /api/v1/boats/7/moored']))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    cleanup()

    renderDashboard(moored({ mooring: { ...moored().mooring!, marked: true } }))
    expect(await screen.findByText('Marked as moored by hand.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Under way again' }))
    await waitFor(() => expect(otherRequests).toEqual(['DELETE /api/v1/boats/7/moored']))
  })

  it('the stream switches between the layouts', () => {
    const m = moored().mooring
    expect(applyDashboardEvent(dashboard(), 'mooring', m)?.mooring).toEqual(m)
    expect(applyDashboardEvent(moored(), 'mooring', null)?.mooring).toBeNull()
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
