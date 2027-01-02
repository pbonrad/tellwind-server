import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, Dashboard, Destination, DestinationWeather, OnTheWay, PlannedRoute, RouteCurrent, RouteDepartures, RouteWeather, Track, TrackWeather, UserBoat, WeatherNow, RouteWater } from '../src/api/schema.gen.ts'
import { useConnection } from '../src/app/connection.ts'
import { createQueryClient } from '../src/app/session.ts'
import { DashboardPage, Instruments } from '../src/dashboard/DashboardPage.tsx'
import { arc, dialAngle, polar } from '../src/dashboard/WindDial.tsx'
import { applyDashboardEvent } from '../src/live/useLiveDashboard.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAP_HOSTS } from '../src/map/mapStyle.ts'
import { NO_DETAILS } from './boat.ts'

// jsdom has no canvas: charts are replaced by a stand-in that shows what they were given.
vi.mock('../src/charts/TimeChart.tsx', async (original) => ({
  ...(await original<typeof import('../src/charts/TimeChart.tsx')>()),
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
  BoatMap: (p: {
    track: { coordinates: number[][] } | null
    boat: unknown
    end: unknown
    motoring?: unknown
    levels?: Array<{ properties: { level: number; ahead?: boolean }; geometry: { coordinates: number[][] } }> | null
    way?: { items: Array<{ id: string; pin?: string }> } | null
    wind?: { hours?: number }
  }) => (
    <div
      data-levels={p.levels?.map((l) => `${l.properties.level}${l.properties.ahead ? ' ahead' : ''}`).join(',') ?? ''}
      data-from={p.levels?.[0]?.geometry.coordinates[0]?.map((x) => x.toFixed(2)).join() ?? ''}
      data-way={p.way?.items.map((i) => i.id + (i.pin ? `@${i.pin}` : '')).join() ?? ''}
      data-wind-hours={p.wind?.hours ?? ''}
      data-testid="map" data-points={p.track?.coordinates.length ?? 0} data-boat={p.boat ? 'yes' : 'no'} data-end={p.end ? 'yes' : 'no'} />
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
    earlier: [],
    simulated: false,
  }
}

/** A route due north, 10 nm, with a bridge every other mile or so; the boat is 4 nm along it. */
const NM = 1852
const north = (nm: number) => ({ latitude: 54 + nm / 60, longitude: 10 })
const bridge = (id: string, nm: number, tooLow = false): OnTheWay['bridges'][number] => ({
  id, name: `Bridge ${id}`, mappedName: `Bridge ${id}`, position: north(nm), distance: nm * NM, osmId: Number(id), osmType: 'node', category: 'fixed', opens: false,
  clearance: tooLow ? 5 : 30, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, phone: null, openingAside: null, closure: null, verdict: tooLow ? 'tooLow' : 'fits',
})
const routeEnd = (name: string, nm: number) => ({ place: { name, country: 'DE' }, placeEdited: false, home: false, position: north(nm) })
const plannedRoute = (way: Partial<OnTheWay> = {}): PlannedRoute =>
  ({
    id: '9', creator: null, createdAt: '2026-05-01T00:00:00Z', updatedAt: '2026-05-01T00:00:00Z', distance: 10 * NM, pointCount: 2, onBoard: false,
    start: routeEnd('Southport', 0), end: routeEnd('Northport', 10),
    geometry: { type: 'LineString', coordinates: [[10, 54], [10, 54 + 10 / 60]] },
    onTheWay: {
      status: 'ready', tooLow: 2, bridges: [bridge('1', 2, true), bridge('2', 7, true)], locks: [],
      harbours: [
        { id: '3', name: 'Southport', category: 'marina', end: 'start', position: north(0), distance: 0, osmId: 3, osmType: 'node' },
        { id: '4', name: 'Northport', category: 'marina', end: 'end', position: north(10), distance: 10 * NM, osmId: 4, osmType: 'node' },
      ],
      borders: [], removed: [], ...way,
    },
  }) as PlannedRoute
const bound = (over: Partial<Destination> = {}): Destination => ({
  routeId: '9', reverse: false, setAt: '2026-06-01T08:00:00Z', place: { name: 'Northport', country: 'DE' }, position: north(10), home: false,
  along: 4 * NM, distance: 6 * NM, eta: '2026-06-01T10:47:00Z', asOf: '2026-06-01T09:35:00Z', stops: [], speed: 6 * NM / 4320, closed: null,
  line: { type: 'LineString', coordinates: [[10, 54 + 4 / 60], [10, 54 + 10 / 60]] }, ...over,
})
const forecastAt = (i: number, level: number) => {
  const ts = new Date(Date.parse('2026-06-01T09:35:00Z') + i * 1_200_000).toISOString()
  return {
    ts, along: i * 2 * NM, direction: 0, position: north(4 + i * 2), level,
    weather: {
      ts, temperature: 288, feelsLike: 287, windSpeed: 6, windDirection: 4, windGust: 9, precipitation: 0.2, rain1h: null, conditionId: 802, description: null, icon: '03d',
      visibility: 10_000, waveHeight: 0.6, waveDirection: 4, wavePeriod: 3, wavePeakPeriod: 4, currentDrift: null, currentSet: null, seaLevel: null,
    },
  }
}
const routeWeather = (): RouteWeather => {
  const points = [2, 2, 3, 3].map((level, i) => forecastAt(i, level))
  return {
    reverse: false, from: 0, depart: points[0]!.ts, arrive: points[3]!.ts, speed: 3, distance: 6 * NM, forecastEnd: '2026-06-08T09:00:00Z', settings: { gustKn: 26, thunder: true },
    points, timeline: points.map(({ level: _level, ...p }) => ({ ...p, phase: 'passage' as const })), harbourTides: { departure: null, arrival: null },
    rating: {
      level: 3, setBy: null, windLevel: 2, seaLevel: 3, broken: false, coveredUntil: null,
      warnings: [
        { kind: 'gusts', from: points[1]!.ts, to: points[1]!.ts, fromAlong: 2 * NM, toAlong: 2 * NM, peak: 14, peakAt: points[1]!.ts, counts: true },
        { kind: 'thunder', from: points[2]!.ts, to: points[2]!.ts, fromAlong: 4 * NM, toAlong: 4 * NM, peak: null, peakAt: points[2]!.ts, counts: true },
      ],
    },
    sailIndex: { sailIndex: 0.8, upwind: 0, lightWind: NM },
    pace: { current: 0, currentKnown: 0, currentRough: false, locks: { count: 0, seconds: 0 }, bridges: { count: 0, seconds: 0 }, stops: [], way: 'ready', airHeight: true }, source: 'open-meteo', simulated: false,
  }
}
const aheadWeather = (over: Partial<DestinationWeather> = {}): DestinationWeather => ({ ...routeWeather(), routeId: '9', asOf: '2026-06-01T09:35:00Z', ownSpeed: true, from: 4 * NM, ...over })
const departures = (): RouteDepartures => {
  const one = (depart: string, arrive: string) => ({ depart, arrive, level: 1, dark: 'day' as const, departDark: false, departLight: 'day' as const, broken: false, water: null, mostWater: null, current: null, wait: 0, closed: null, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null })
  return {
    reverse: false, speed: 3, daylightOnly: true, departDaylight: false, enoughWater: false, settledFor: null, withCurrent: false, noneWithCurrent: false, forecastEnd: '2026-06-08T09:00:00Z', source: 'open-meteo', simulated: false,
    departures: [one('2026-06-02T06:00:00Z', '2026-06-02T08:00:00Z'), one('2026-06-02T07:00:00Z', '2026-06-02T09:00:00Z')],
    best: [{ from: '2026-06-02T06:00:00Z', to: '2026-06-02T07:00:00Z', best: '2026-06-02T06:00:00Z' }],
  }
}
const trackWeather = (): TrackWeather => {
  const w = routeWeather()
  return {
    depart: w.depart, arrive: w.arrive, distance: w.distance, harbourTides: w.harbourTides, rating: { ...w.rating, warnings: [] }, sailIndex: null, sources: ['open-meteo'], simulated: false,
    timeline: w.points.map((p) => ({ ...p, phase: 'passage' as const, twa: null, windSource: 'model' as const, model: null })),
  } as unknown as TrackWeather
}

/** Requests besides the dashboard's: method and path. */
let otherRequests: string[] = []

function renderDashboard(
  data: Dashboard | (() => Response),
  boat: Boat | UserBoat = BOAT,
  opts: { weatherNow?: WeatherNow | 'unavailable'; url?: string; route?: PlannedRoute; current?: () => RouteCurrent; water?: (from: string) => RouteWater; ahead?: DestinationWeather | 'not_underway' } = {},
) {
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
      if (url.pathname.endsWith('/destination/weather')) {
        otherRequests.push(`GET ${url.pathname}`)
        return opts.ahead && opts.ahead !== 'not_underway'
          ? json(opts.ahead)
          : new Response(JSON.stringify({ error: 'not_underway', message: 'The boat is not under way on its route' }), { status: 409 })
      }
      if (/\/routes\/[^/]+\/(weather|departures)$/.test(url.pathname)) {
        otherRequests.push(`GET ${url.pathname}${url.search}`)
        return json(url.pathname.endsWith('/weather') ? routeWeather() : departures())
      }
      if (/\/routes\/[^/]+\/current$/.test(url.pathname)) return json(opts.current?.() ?? { reverse: false, speed: 2.5, from: null, longer: [], lock: null, windows: [] })
      if (/\/routes\/[^/]+\/water$/.test(url.pathname) && opts.water) {
        otherRequests.push(`GET ${url.pathname}${url.search}`)
        return json(opts.water(url.searchParams.get('depart')!))
      }
      if (/\/routes\/[^/]+$/.test(url.pathname) && opts.route) return json(opts.route)
      if (/\/tracks\/[^/]+\/weather$/.test(url.pathname)) return json(trackWeather())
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
  return { router }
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
    renderDashboard(dashboard())
    expect(await screen.findByRole('heading', { name: 'Blue Haven' })).toBeInTheDocument()
    expect(screen.getByText('Sailing')).toBeInTheDocument()
    expect(screen.getByText('Online')).toBeInTheDocument()
    expect(screen.getByText('last seen 2 minutes ago')).toBeInTheDocument()
    // no row of conditions and no tiles any more: the dial carries depth and true wind
    expect(screen.queryByRole('region', { name: 'Conditions' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Boat values' })).toBeNull()

    // above the tabs the track in a line only (0.28, room for the tabs); the rest is in the Boat tab
    expect(screen.getByRole('region', { name: 'Current track' })).toHaveTextContent(/^Current track1 h 05 min · 5\.4 nm/)
    expect(screen.queryByRole('region', { name: 'Summary' })).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Boat' }))
    // only how she sails: nothing said elsewhere, the start in Passage, the description on the track's page
    const tab = screen.getByRole('tabpanel')
    expect(await within(tab).findByText('4.9 kn')).toBeInTheDocument()
    for (const elsewhere of ['1 h 05 min', '5.4 nm', 'gusts', 'Kiel', 'Under way', 'description']) expect(tab).not.toHaveTextContent(elsewhere)
    await userEvent.click(screen.getByRole('tab', { name: 'Instruments' }))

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
    // the passage has a tab of its own (0.28): the weather on the track so far, like on its page; no destination: no switch
    expect(screen.queryByLabelText('The weather on this track at a glance')).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Passage' }))
    expect(screen.getByRole('tabpanel')).toHaveTextContent('So far')
    const places = screen.getByRole('list', { name: 'Start and end' })
    expect(within(places).getAllByRole('listitem')).toHaveLength(1) // under way: no end
    expect(places).toHaveTextContent(/^FromKiel, Germany/)
    expect(screen.queryByRole('button', { name: 'Ahead' })).toBeNull()
    expect(await screen.findByLabelText('The weather on this track at a glance')).toBeInTheDocument()

    const map = screen.getByTestId('map')
    expect(map).toHaveAttribute('data-points', '3')
    expect(map).toHaveAttribute('data-boat', 'yes')
    expect(map).toHaveAttribute('data-end', 'no') // no end pin while under way
  })

  it('Boat: the track so far like on its page (0.28, in place of History); a remembered or linked History opens it', async () => {
    localStorage.setItem('tellwind.dashboardTab', 'history')
    renderDashboard(dashboard())
    expect(await screen.findByRole('tab', { name: 'Boat' })).toHaveAttribute('aria-selected', 'true')
    const tab = await screen.findByRole('region', { name: 'The boat on the way' })
    const chart = await within(tab).findByTestId('chart')
    expect(chart).toHaveAttribute('data-series', 'SOG') // no STW values: no STW line
    expect(chart).toHaveAccessibleName('Speed: SOG average 4.9 kn, highest 5.8 kn')
    expect(tab).toHaveTextContent('5.8 knmax 5.8SOG') // under way: the newest value
    expect(within(tab).getByRole('button', { name: /^Heel/ })).toBeDisabled() // no roll
    const q = seriesRequests[0]!.searchParams
    expect(q.get('paths')).toBe('navigation.speedOverGround,navigation.speedThroughWater,navigation.attitude.roll')
    expect(q.get('from')).toBe('2026-06-01T08:30:00.000Z')
    cleanup()
    localStorage.clear()
    renderDashboard(dashboard(), BOAT, { url: '/boats/7?tab=history' })
    expect(await screen.findByRole('tab', { name: 'Boat' })).toHaveAttribute('aria-selected', 'true')
  })

  it('Boat: sailed and motored as a bar, in a word when it was all one; an ended track has its end in Passage', async () => {
    localStorage.setItem('tellwind.dashboardTab', 'boat')
    const engine = { sailDistance: 1852 * 4, motorDistance: 1852, sailSeconds: 3000, motorSeconds: 900 }
    renderDashboard(dashboard({ track: { ...track, engine } }))
    expect(await screen.findByRole('img', { name: '80 % sailed, 20 % motored' })).toBeInTheDocument()
    cleanup()
    renderDashboard(dashboard({ track: { ...track, ended: true, engine: { ...engine, sailDistance: 0, sailSeconds: 0 } } }))
    expect(await screen.findByText('All under engine')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /motored$/ })).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Passage' }))
    expect(within(screen.getByRole('list', { name: 'Start and end' })).getAllByRole('listitem')).toHaveLength(2)
    localStorage.clear()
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
    expect(await screen.findByRole('region', { name: 'Last track' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Passage' }))
    expect(screen.getByRole('list', { name: 'Start and end' })).toHaveTextContent(/ToLaboe, Germany/)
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
    expect(screen.getByRole('tab', { name: 'Boat' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Boat' })).toHaveFocus()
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

  it('waiting at a lock or bridge: the status says so, and the track is still the current one', async () => {
    const d = dashboard()
    renderDashboard({ ...d, status: { ...d.status, state: 'waiting', activity: 'waiting' }, track: { ...d.track!, ended: false } })
    expect(await screen.findByText('Waiting')).toHaveClass('status-waiting')
    expect(screen.getByRole('region', { name: 'Current track' })).toBeInTheDocument()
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
    await userEvent.click(screen.getByRole('tab', { name: 'Passage' }))
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Kiel, Germany, home harbour')
    await userEvent.click(screen.getByRole('button', { name: 'About Blue Haven' }))
    expect(within(screen.getByRole('dialog', { name: 'Blue Haven' })).getByText('211234560')).toBeInTheDocument()
  })

  it('no data yet: explains what will appear', async () => {
    renderDashboard(dashboard({ latest: null, track: null, weather: null, status: { state: 'offline', online: false, activity: null, lastSeenAt: null, lastRecordAt: null } }))
    expect(await screen.findByRole('heading', { name: 'No data from the boat yet' })).toBeInTheDocument()
    expect(screen.getByText('no data received yet')).toBeInTheDocument()
    expect(screen.queryByTestId('map')).toBeNull()
  })

  it('no data yet: the owner gets the way to the steps, crew learns who connects the boat, with phones anyone can', async () => {
    const empty = dashboard({ latest: null, track: null, weather: null, status: { state: 'offline', online: false, activity: null, lastSeenAt: null, lastRecordAt: null } })
    const as = (role: 'owner' | 'crew', source: 'signalk' | 'phone') => ({ ...BOAT, ...NO_DETAILS, role, source, owner: 'skipper', engine: null }) as UserBoat
    renderDashboard(empty, as('owner', 'signalk'))
    expect(await screen.findByRole('link', { name: 'Connect the boat' })).toHaveAttribute('href', '/settings?tab=connections')
    cleanup()
    renderDashboard(empty, as('crew', 'signalk'))
    expect(await screen.findByText('skipper connects the boat in the settings.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^Connect/ })).toBeNull()
    cleanup()
    renderDashboard(empty, as('crew', 'phone'))
    expect(await screen.findByRole('link', { name: 'Connect a phone' })).toBeInTheDocument()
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

describe('the way ahead (0.28)', () => {
  it('Passage: ahead first, rated like a route, the dashed way ahead by level from the boat on; then so far', async () => {
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute(), ahead: aheadWeather(), url: '/boats/7?tab=passage' })
    const ahead = await screen.findByRole('region', { name: 'Weather ahead' })
    expect(ahead).toHaveTextContent(/^Level \d/) // the boat's own speed: nothing about it
    expect(ahead).not.toHaveTextContent('Arrives')
    expect(ahead).toHaveTextContent('Thunder')
    expect(within(ahead).queryByRole('table')).toBeNull() // the route page's
    expect(ahead).toHaveTextContent('not for navigation')
    const map = screen.getByTestId('map')
    await waitFor(() => expect(map).toHaveAttribute('data-levels', '2 ahead,3 ahead'))
    expect(map).toHaveAttribute('data-from', '10.00,54.07') // 4 nm along: where the boat is
    expect(map).toHaveAttribute('data-wind-hours', '168')

    await userEvent.click(screen.getByRole('button', { name: 'So far' }))
    expect(await screen.findByLabelText('The weather on this track at a glance')).toBeInTheDocument()
    await waitFor(() => expect(map).toHaveAttribute('data-levels', '2,3'))
    expect(within(screen.getByRole('tabpanel')).queryByRole('table')).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Instruments' }))
    await waitFor(() => expect(map).toHaveAttribute('data-levels', '')) // nothing left on the map
  })

  it('choosing a side drops the link\'s ?tab=, so a passage notification\'s link opens on Ahead again', async () => {
    const { router } = renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute(), ahead: aheadWeather(), url: '/boats/7?tab=passage' })
    expect(await screen.findByRole('button', { name: 'Ahead' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'So far' }))
    expect(screen.getByRole('button', { name: 'So far' })).toHaveAttribute('aria-pressed', 'true')
    expect(router.state.location.search).toBe('')
  })

  it('at the planning speed it says so; offline there is no weather ahead, the track only', async () => {
    renderDashboard(dashboard({ destination: bound({ eta: null }) }), BOAT, { route: plannedRoute(), ahead: aheadWeather({ ownSpeed: false }), url: '/boats/7?tab=passage' })
    expect(await screen.findByRole('region', { name: 'Weather ahead' })).toHaveTextContent(/^At your planning speed of 5\.8 kn/)
    cleanup()
    renderDashboard(dashboard({ destination: bound({ along: null, distance: null }) }), BOAT, { route: plannedRoute(), url: '/boats/7?tab=passage' })
    expect(await screen.findByLabelText('The weather on this track at a glance')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahead' })).toBeNull()
    expect(otherRequests.some((r) => r.includes('/destination/weather'))).toBe(false)
  })

  it('without alerts the passage says nothing about them, ahead and so far', async () => {
    const calm = aheadWeather()
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute(), ahead: { ...calm, rating: { ...calm.rating, warnings: [] } }, url: '/boats/7?tab=passage' })
    expect(await screen.findByRole('region', { name: 'Weather ahead' })).toHaveTextContent(/^Level \d/)
    expect(screen.queryByRole('region', { name: 'Alerts' })).toBeNull()
  })

  it('an answer for another destination is not drawn on this route', async () => {
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute(), ahead: aheadWeather({ routeId: '8' }), url: '/boats/7?tab=passage' })
    await waitFor(() => expect(otherRequests.some((r) => r.includes('/destination/weather'))).toBe(true))
    expect(await screen.findByText('Looking up the forecast for the way ahead…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Weather ahead/ })).toBeNull() // no level beside the ETA either
    expect(screen.getByTestId('map')).toHaveAttribute('data-levels', '')
  })

  it('On the way: what comes after a lock is later by the time it takes (0.37)', async () => {
    const lock = { id: '5', name: 'Sluis', mappedName: 'Sluis', position: north(6), distance: 6 * NM, osmId: 5, osmType: 'node', open: false, unused: false } as unknown as OnTheWay['locks'][number]
    // 6 nm in 60 min, and 20 at the lock 2 nm ahead: there after 20 min, at the bridge 3 nm ahead after 50
    const destination = bound({ eta: '2026-06-01T10:55:00Z', speed: NM / 600, stops: [{ kind: 'lock', along: 2 * NM, ts: '2026-06-01T09:55:00Z', seconds: 1200, wait: 0, closed: null, heldBy: null, onCall: [], ids: ['5'] }] })
    renderDashboard(dashboard({ destination }), BOAT, { route: plannedRoute({ bridges: [bridge('2', 7)], locks: [lock] }), url: '/boats/7?tab=passage' })
    await userEvent.click(await screen.findByRole('button', { name: 'On the way' }))
    const rows = within(await screen.findByRole('region', { name: 'On the way' })).getAllByRole('listitem')
    const minutes = (row: HTMLElement) => Number(/about (?:\w{3} )?(\d+):(\d\d)$/.exec(row.textContent!)![1]) * 60 + Number(/:(\d\d)$/.exec(row.textContent!)![1])
    expect(rows[0]).toHaveTextContent('20 min')
    expect((minutes(rows[1]!) - minutes(rows[0]!) + 1440) % 1440).toBe(30)
  })

  it('On the way: only what is ahead with the distance to go, its warning on every tab, the harbour at the destination pin', async () => {
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute() })
    expect(await screen.findByText('Bridge 2 in 3.0 nm is too low: 5.00 m.')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Instruments', 'Boat', 'Passage', 'Weather'])
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByRole('tab', { name: 'Passage' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: 'On the way' })).toHaveAttribute('aria-pressed', 'true')
    const rows = within(screen.getByRole('region', { name: 'On the way' })).getAllByRole('listitem')
    expect(rows.map((x) => x.textContent)).toEqual([expect.stringMatching(/^Bridge 2.*3\.0 nmabout Mon \d\d:11$/), expect.stringMatching(/^Northport.*6\.0 nm$/)])
    expect(screen.getByTestId('map')).toHaveAttribute('data-way', 'ahead-2,ahead-4@destination')
  })

  it('nothing on the way: only Ahead and So far; no passage at all: no tab, and a remembered one opens Instruments', async () => {
    localStorage.setItem('tellwind.dashboardTab', 'passage')
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute({ bridges: [bridge('1', 2, true)] }) })
    expect(await screen.findByRole('tab', { name: 'Passage' })).toHaveAttribute('aria-selected', 'true')
    expect(within(screen.getByRole('group', { name: 'Passage' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['So far', 'Ahead'])
    expect(screen.queryByText(/is too low/)).toBeNull()
    cleanup()
    renderDashboard(dashboard({ track: null }))
    expect(await screen.findByRole('tab', { name: 'Instruments' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: 'Passage' })).toBeNull()
  })

  it('the level beside the ETA on every tab; a tap opens the weather ahead', async () => {
    renderDashboard(dashboard({ destination: bound() }), BOAT, { route: plannedRoute(), ahead: aheadWeather() })
    const level = await screen.findByRole('button', { name: /^Weather ahead: ?Level \d/ })
    expect(screen.getByRole('region', { name: 'Current track' })).toContainElement(level)
    await userEvent.click(level)
    expect(await screen.findByRole('region', { name: 'Weather ahead' })).toBeInTheDocument()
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
    expect(screen.getByText(/^last seen (today|yesterday) \d\d:\d\d$/)).toBeInTheDocument()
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

  it('the next passage (0.28): leaving now, its alerts, the best window, a bridge too low, the way to plan it', async () => {
    const destination = bound({ along: 0, distance: 10 * NM, eta: null, line: null })
    renderDashboard(moored({ destination }), { ...BOAT, details: { ...NO_DETAILS.details, airHeight: 14.5 } }, { route: plannedRoute() })
    // Weather first, the level of leaving now beside the destination; a tap opens the Passage tab
    const level = await screen.findByRole('button', { name: /^Leaving now: ?Level \d/ })
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Instruments', 'Passage', 'Weather'])
    expect(screen.getByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('region', { name: 'Next passage' })).toBeNull()
    expect(await screen.findByText('Bridge 1 in 2.0 nm is too low: 5.00 m, the boat needs 14.50 m. And 1 more.')).toBeInTheDocument()
    expect(screen.getByTestId('map')).toHaveAttribute('data-way', '') // the boat close up
    await userEvent.click(level)
    const card = await screen.findByRole('region', { name: 'Next passage' })
    await waitFor(() => expect(card).toHaveTextContent('Best window'))
    expect(card).toHaveTextContent(/Leaving now.*Sustained/)
    expect(card).toHaveTextContent('Thunder')
    expect(card).toHaveTextContent(/Best window.*Easy.*arrives/)
    // below it what lies on the way, and the map shows the whole passage
    expect(within(screen.getByRole('region', { name: 'On the way' })).getAllByRole('listitem').length).toBeGreaterThan(1)
    expect(screen.getByTestId('map').getAttribute('data-way')).toContain('@destination')
    expect(within(card).getByRole('link', { name: 'Plan departure' })).toHaveAttribute('href', expect.stringMatching(/^\/boats\/7\/routes\/9\?plan=1&depart=20\d\d-/))
    expect(otherRequests.every((r) => !r.includes('from='))).toBe(true) // at the route's start: the whole route
    cleanup()
    // a bridge without a name on the map
    renderDashboard(moored({ destination }), BOAT, { route: plannedRoute({ bridges: [{ ...bridge('1', 2, true), name: null }] }) })
    expect(await screen.findByText('A fixed bridge in 2.0 nm is too low: 5.00 m.')).toBeInTheDocument()
    cleanup()
    // stopped on the way, sailing the route from its end: from there on, and the route page opens that way
    renderDashboard(moored({ destination: { ...destination, along: 4 * NM, reverse: true } }), BOAT, { route: plannedRoute(), url: '/boats/7?tab=passage' })
    const link = await screen.findByRole('link', { name: 'Plan departure' })
    expect(link).toHaveAttribute('href', expect.stringMatching(/^\/boats\/7\/routes\/9\?reverse=1&plan=1/))
    await waitFor(() => expect(otherRequests.filter((r) => r.includes('from=7408') && r.includes('reverse=true'))).toHaveLength(2))
  })

  it('too little water to leave now (0.36.0): beside the level on every tab, one line with when to leave on Passage', async () => {
    const destination = bound({ along: 0, distance: 10 * NM, eta: null, line: null })
    const draft = { ...BOAT, details: { ...NO_DETAILS.details, draft: 1.8 } }
    const deep = plannedRoute({ depths: { status: 'ready', tooShallow: 324, stretches: [], unknown: [] } as unknown as OnTheWay['depths'] })
    const later = (from: string, h: number) => new Date(Date.parse(from) + h * 3_600_000).toISOString()
    const spot = (kind: 'shallow' | 'tight', depth: number) => ({ id: 'd', kind, distance: 9.5 * NM, length: 324, depth, usual: depth, position: north(9.5), line: [[10, 54.15], [10, 54.16]] })
    const water = (kind: 'shallow' | 'tight' | 'enough') => (from: string): RouteWater => ({
      status: 'ready', reverse: false, speed: 2.5, current: true, from, to: later(from, 168), always: null, decides: null, atBest: null, most: [], windUntil: null,
      windows: [...(kind === 'shallow' ? [] : [{ from, to: later(from, 1), kind }]), { from: later(from, 48), to: later(from, 50), kind: 'enough' }],
      passing: { depart: from, tooShallow: 324, stretches: kind === 'enough' ? [] : [spot(kind, kind === 'shallow' ? 1.37 : 2)] },
    })
    renderDashboard(moored({ destination }), draft, { route: deep, water: water('shallow') })
    // on the Weather tab already; a tap opens Passage
    await userEvent.click(await screen.findByRole('button', { name: /^Leaving now: ?Too little water$/ }))
    const card = await screen.findByRole('region', { name: 'Next passage' })
    const link = await within(card).findByRole('link', { name: /^Leave \w{3},? .* for enough water$/ })
    const asked = new URL(otherRequests.find((r) => r.includes('/water'))!.slice(4), 'http://localhost').searchParams.get('depart')!
    expect(new URL(link.getAttribute('href')!, 'http://localhost').searchParams.get('depart')).toBe(later(asked, 48))
    cleanup()
    // just enough: only on Passage
    renderDashboard(moored({ destination }), draft, { route: deep, water: water('tight'), url: '/boats/7?tab=passage' })
    await waitFor(() => expect(screen.getByRole('region', { name: 'Next passage' })).toHaveTextContent('Just enough water'))
    expect(screen.queryByRole('button', { name: /enough water/ })).toBeNull()
    cleanup()
    // never enough all week: the next time with the most (owner 2026-12-26)
    const never = (from: string): RouteWater => ({ ...water('shallow')(from), windows: [], atBest: 1.62, most: [{ from: later(from, 48), to: later(from, 48.5), best: later(from, 48.25), depth: 1.62, depths: [1.6, 1.62, 1.6] }] })
    renderDashboard(moored({ destination }), draft, { route: deep, water: never, url: '/boats/7?tab=passage' })
    const most = await screen.findByRole('link', { name: 'Too little water all week' })
    const now = new URL(otherRequests.findLast((r) => r.includes('/water'))!.slice(4), 'http://localhost').searchParams.get('depart')!
    expect(new URL(most.getAttribute('href')!, 'http://localhost').searchParams.get('depart')).toBe(later(now, 48.25))
    cleanup()
    // enough: no word about it
    renderDashboard(moored({ destination }), draft, { route: deep, water: water('enough'), url: '/boats/7?tab=passage' })
    await waitFor(() => expect(otherRequests.some((r) => r.includes('/water'))).toBe(true))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Next passage' })).toHaveTextContent('Best window'))
    expect(screen.queryByText(/(enough|little) water/i)).toBeNull()
  })

  it('leaving now against the current (0.39): from when it is with the boat; with it no word', async () => {
    const destination = bound({ along: 0, distance: 10 * NM, eta: null, line: null })
    const quarter = Math.floor(Date.now() / 900_000) * 900_000
    const at = (h: number) => new Date(quarter + h * 3_600_000).toISOString()
    const flow = (longer: number, from: number) => (): RouteCurrent => ({ reverse: false, speed: 2.5, from: at(0), longer: Array.from({ length: 96 }, () => longer), lock: null, windows: [{ from: at(from), to: at(from + 3), atLock: null }] })
    renderDashboard(moored({ destination }), BOAT, { route: plannedRoute({}), current: flow(3600, 6), url: '/boats/7?tab=passage' })
    const card = await screen.findByRole('region', { name: 'Next passage' })
    await waitFor(() => expect(card).toHaveTextContent(/With the current from/))
    const link = within(card).getByRole('link', { name: /^With the current from / })
    expect(new URL(link.getAttribute('href')!, 'http://localhost').searchParams.get('depart')).toBe(at(6))
    cleanup()
    renderDashboard(moored({ destination }), BOAT, { route: plannedRoute({}), current: flow(0, 0), url: '/boats/7?tab=passage' })
    await waitFor(() => expect(screen.getByRole('region', { name: 'Next passage' })).toHaveTextContent('Best window'))
    expect(screen.queryByText(/the current/)).toBeNull()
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

describe('live on board', () => {
  class BoatSocket {
    static last: BoatSocket
    onopen?: () => void
    onmessage?: (e: { data: string }) => void
    onclose?: () => void
    constructor() {
      BoatSocket.last = this
    }
    send() {}
    close() {}
  }
  afterEach(() => {
    document.cookie = 'tellwind_on_board=; Max-Age=0'
  })
  it('the mark in place of Offline, and the values straight from Signal K', async () => {
    document.cookie = `tellwind_on_board=${encodeURIComponent('https://boat.local:3443')}`
    vi.stubGlobal('WebSocket', BoatSocket)
    renderDashboard(dashboard({ status: { ...dashboard().status, state: 'offline', online: false } }), { ...BOAT, source: 'signalk' } as UserBoat)
    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/The boat is offline/)).toBeInTheDocument()
    const now = new Date().toISOString()
    const say = (m: unknown) => BoatSocket.last.onmessage!({ data: JSON.stringify(m) })
    act(() => {
      say({ self: 'vessels.urn:mrn:signalk:uuid:7' })
      say({ context: 'vessels.self', updates: [{ timestamp: now, values: [{ path: 'navigation.speedThroughWater', value: 7.7 * KN }] }] })
    })
    expect(await screen.findByText('On board · live', {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.queryByText('Offline')).not.toBeInTheDocument()
    expect(screen.queryByText(/The boat is offline/)).not.toBeInTheDocument()
    expect(screen.getByText('Sailing')).toBeInTheDocument()
    expect(screen.getByLabelText('Instruments', { selector: 'section' })).toHaveTextContent('7.7 kn')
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
