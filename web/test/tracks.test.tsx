import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, Track, TrackDetail, TrackWeather, TrackWeatherSample, WeatherObservation } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { outlinePoints } from '../src/tracks/TrackOutline.tsx'

// jsdom has no WebGL and no canvas
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (p: {
    expected?: { position: { latitude: number; longitude: number }; badge?: { text: string } | null } | null
    levels?: unknown[] | null
    badges?: Array<{ badge: { text: string } }> | null
    motoring?: unknown
  }) => (
    <div
      data-testid="map"
      data-expected={p.expected ? `${p.expected.position.latitude},${p.expected.position.longitude}` : undefined}
      data-badge={p.expected?.badge?.text}
      data-levels={p.levels?.length ?? 0}
      data-markers={p.badges?.map((b) => b.badge.text).join(' ') ?? ''}
      data-motoring={p.motoring ? 'yes' : 'no'}
    />
  ),
}))
vi.mock('../src/charts/TimeChart.tsx', () => ({ smallStep: () => 0.5, TimeChart: () => <div data-testid="chart" /> }))

const KN = 1852 / 3600
const BOAT: Boat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1' }

function track(id: string, start: string, end: string, from: string | null, to: string | null, ended = true): TrackDetail {
  const place = (name: string | null) => (name ? { name, country: 'DE' } : null)
  return {
    id,
    start: { ts: start, position: { latitude: 54.32, longitude: 10.14 }, place: place(from), placeEdited: false, home: false, harbour: null },
    end: { ts: end, position: { latitude: 54.4, longitude: 10.22 }, place: place(to), placeEdited: false, home: false, harbour: null },
    ended,
    locked: false,
    description: '',
    durationSeconds: (Date.parse(end) - Date.parse(start)) / 1000,
    distance: 1852 * 5.4,
    avgSpeed: 4.9 * KN,
    maxSpeed: 6.1 * KN,
    trueWind: id === '3' ? null : { min: 8.04 * KN, max: 14.5 * KN, gust: 19.2 * KN },
    level: id === '3' ? null : 2,
    sailIndex: id === '3' ? null : { sailIndex: 0.8, upwind: 1852, lightWind: 0 },
    pointCount: 12,
    geometry: { type: 'LineString', coordinates: [[10.14, 54.32], [10.18, 54.36], [10.22, 54.4]] }, engine: null,
    weather: id === '2' ? [obs('2026-06-12T09:30:00Z', 284.05), { ...obs('2026-06-12T09:45:00Z', 284.65), waterCurrent: { drift: 0.5, set: Math.PI / 2 } }] : [],
    shares: [],
    previous: null,
    next: null,
    motoring: null,
  }
}

/** A weather observation (Signal K units). */
function obs(ts: string, kelvin: number): WeatherObservation {
  return {
    recordTs: ts, observedAt: ts, position: { latitude: 54.36, longitude: 10.18 }, temperature: kelvin, feelsLike: kelvin,
    pressure: 101_300, humidity: 0.8, windSpeed: 5, windDirection: 4.7, windGust: 7, clouds: 0.4, visibility: 10_000,
    rain1h: null, snow1h: null, conditionId: 802, condition: 'Clouds', description: 'scattered clouds', icon: '03d',
    waves: null, seaTemperature: null, waterCurrent: null, seaLevel: null, source: 'open-meteo', kind: 'live', simulated: false,
  }
}

/** A track's weather (0.20): three samples along track 2, the boat's wind at the first two, a level of 2. */
function trackWeather(t: TrackDetail): TrackWeather {
  const sample = (min: number, along: number, i: number, boat: boolean): TrackWeatherSample => ({
    ts: new Date(Date.parse(t.start.ts) + min * 60_000).toISOString(),
    phase: 'passage',
    along,
    position: { latitude: 54.32 + 0.04 * i, longitude: 10.14 + 0.04 * i },
    direction: Math.PI / 4,
    weather: {
      ts: t.start.ts, temperature: 284.05, feelsLike: 283, windSpeed: boat ? 6 : 5, windDirection: 4.7, windGust: boat ? 8 : 7,
      precipitation: null, rain1h: i === 1 ? 0.6 : 0, conditionId: 802, description: 'scattered clouds', icon: '03d', visibility: 10_000,
      waveHeight: null, waveDirection: null, wavePeriod: null, wavePeakPeriod: null, currentDrift: i === 2 ? 0.5 : null,
      currentSet: i === 2 ? Math.PI / 2 : null, seaLevel: null,
    },
    level: 2,
    windSource: boat ? 'boat' : 'model',
    model: boat ? { windSpeed: 5, windGust: 7, windDirection: 4.7 } : null,
    twa: boat ? -1 : null,
  })
  const timeline = t.weather.length ? [sample(0, 0, 0, true), sample(90, 5000, 1, true), sample(180, 10000, 2, false)] : []
  return {
    depart: t.start.ts, arrive: t.end.ts, ended: t.ended, distance: t.distance, timeline,
    harbourTides: { departure: null, arrival: null },
    rating: { level: timeline.length ? 2 : null, setBy: timeline.length ? { wind: 6, gust: null, waveHeight: null, broken: null } : null, windLevel: 2, seaLevel: null, broken: false, coveredUntil: null, warnings: [] },
    sailIndex: timeline.length ? { sailIndex: 0.64, upwind: 3600, lightWind: 0 } : null,
    sources: ['open-meteo'],
    simulated: false,
  }
}

/** A fake API: one boat, three tracks in June 2026 (newest first), editable. */
function fakeServer({ withOlder = false } = {}) {
  let tracks: TrackDetail[] = [
    track('3', '2026-06-20T09:00:00Z', '2026-06-20T11:00:00Z', 'Laboe', null, false),
    track('2', '2026-06-12T09:00:00Z', '2026-06-12T12:00:00Z', 'Kiel-Holtenau', 'Rendsburg'),
    track('1', '2026-06-12T07:00:00Z', '2026-06-12T08:30:00Z', 'Kiel', 'Kiel-Holtenau'),
  ]
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  let sharedTrips: unknown[] = []
  let geocoded = true // what "back to automatic" finds on the next look
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const list = (t: TrackDetail): Track => {
    const { weather: _w, shares: _s, ...rest } = t
    return rest
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: url.pathname + url.search, body })
      const p = url.pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [BOAT] })
      if (p.endsWith('/tracks/months')) {
        return json(200, {
          months: [
            { year: 2026, month: 6, count: tracks.length, distance: 1852 * 16 },
            ...(withOlder ? [{ year: 2025, month: 8, count: 1, distance: 1852 * 5 }, { year: 2025, month: 7, count: 1, distance: 1852 * 7 }] : []),
          ],
        })
      }
      if (p.endsWith('/tracks/search')) {
        const q = url.searchParams.get('q')!.toLowerCase()
        return json(200, { tracks: tracks.filter((t) => [t.start.place?.name, t.end.place?.name].some((n) => n?.toLowerCase().includes(q))).map(list) })
      }
      if (p.endsWith('/records')) return json(200, { from: '', to: '', bucketSeconds: 0, ts: [], values: {} })
      if (p.endsWith('/tracks/merge')) {
        const ids: string[] = body.trackIds
        if (ids.includes('1') && ids.includes('3') && !ids.includes('2')) return json(409, { error: 'conflict', message: 'not consecutive' })
        const merged = { ...tracks.find((t) => t.id === ids[0])!, end: tracks.find((t) => t.id === ids[ids.length - 1])!.end, locked: true }
        tracks = [...tracks.filter((t) => !ids.includes(t.id)), merged]
        return json(200, merged)
      }
      const weatherOf = /\/tracks\/(\d+)\/weather$/.exec(p)
      if (weatherOf) {
        const t = tracks.find((x) => x.id === weatherOf[1])
        return t ? json(200, trackWeather(t)) : json(404, { error: 'not_found' })
      }
      const one = /\/tracks\/(\d+)$/.exec(p)
      if (one) {
        const t = tracks.find((x) => x.id === one[1])
        if (!t) return json(404, { error: 'not_found' })
        if (method === 'DELETE') {
          tracks = tracks.filter((x) => x !== t)
          return new Response(null, { status: 204 })
        }
        if (method === 'PATCH') {
          if (body.startPlace === null) t.start = { ...t.start, place: null, placeEdited: false, home: false, harbour: null }
          else if (body.startPlace) t.start = { ...t.start, place: body.startPlace, placeEdited: true, home: false }
          return json(200, t)
        }
        if (!t.start.place && !t.start.placeEdited && geocoded) t.start = { ...t.start, place: { name: 'Kiel', country: 'DE' } }
        // the boat's tracks before and after this one, by start
        const byStart = [...tracks].sort((a, b) => Date.parse(a.start.ts) - Date.parse(b.start.ts))
        const at = byStart.indexOf(t)
        const ref = (x: TrackDetail | undefined) => (x ? { id: x.id, start: x.start.ts, startPlace: x.start.place, endPlace: x.end.place } : null)
        return json(200, { ...t, previous: ref(byStart[at - 1]), next: ref(byStart[at + 1]) })
      }
      if (p.endsWith('/tracks')) return json(200, { tracks: tracks.map(list) })
      if (p.endsWith('/trips')) return json(200, { trips: sharedTrips })
      return json(404, { error: 'not_found' })
    }),
  )
  return {
    calls,
    setGeocoded: (v: boolean) => (geocoded = v),
    /** A trip around 12 June with a working share link. */
    shareTrip: ({ second = false } = {}) => {
      const trip = (id: string, title: string, start: string, end: string) => ({
        id, title, description: '', start, end, state: 'past',
        summary: { trackCount: 2, distance: 1, underwaySeconds: 1 }, startPlace: null, endPlace: null, shared: true, geometry: null,
      })
      sharedTrips = [trip('7', 'Kiel Canal', '2026-06-12T00:00:00Z', '2026-06-13T00:00:00Z')]
      if (second) sharedTrips.push(trip('8', 'June 2026', '2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z'))
    },
    /** A track end without a place name (offshore, not looked up). */
    unnamed: (id: string, which: 'start' | 'end') => {
      tracks = tracks.map((x) => (x.id === id ? { ...x, [which]: { ...x[which], place: null } } : x))
    },
  }
}

function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('track list', () => {
  it('months with their tracks: route, times, numbers; the track under way has a badge and links to the dashboard, the others to their track', async () => {
    fakeServer()
    renderApp('/boats/1/tracks')
    const month = await screen.findByRole('region', { name: 'June 2026' })
    expect(month).toHaveTextContent('3 tracks · 16.0 nm')
    const cards = await within(month).findAllByRole('link')
    expect(cards).toHaveLength(3)
    expect(cards[0]).toHaveTextContent('Laboe→Under way')
    // under way: the card leads to the live dashboard, finished tracks to their details
    expect(cards[0]!.closest('a')).toHaveAttribute('href', '/boats/1')
    expect(cards[1]!.closest('a')).toHaveAttribute('href', '/boats/1/tracks/2')
    expect(cards[1]).toHaveTextContent('Kiel-Holtenau→Rendsburg')
    expect(cards[1]).toHaveTextContent('5.4 nm')
    expect(cards[1]).toHaveTextContent('3 h 00 min')
    expect(cards[1]).toHaveTextContent('4.9 kn avg')
    expect(cards[1]).toHaveAttribute('href', '/boats/1/tracks/2')
    expect(cards[1]).toHaveTextContent('Wind 8.0–14.5 kn')
    expect(cards[1]).toHaveTextContent('Gusts 19.2 kn')
    expect(cards[0]).not.toHaveTextContent('Wind') // no wind data
    // the countries of start and end as flags, named for screen readers
    expect(cards[1]).toHaveTextContent('Countries: Germany')
    // the level from the track's weather, to compare tracks (0.20); none where not worked out
    expect(cards[1]).toHaveTextContent('Level 2Light')
    expect(cards[0]).not.toHaveTextContent('Level')
  })

  it('search by place: matching tracks in one list, kept in the URL; Escape clears it and the months return', async () => {
    const { calls } = fakeServer()
    const router = renderApp('/boats/1/tracks')
    const field = await screen.findByRole('searchbox', { name: 'Search tracks by place' })
    await userEvent.type(field, 'holtenau')
    const results = await screen.findByRole('region', { name: 'Search results' })
    expect(await within(results).findByText('2 tracks at “holtenau”')).toBeInTheDocument()
    const cards = within(results).getAllByRole('link')
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(['/boats/1/tracks/2', '/boats/1/tracks/1'])
    expect(screen.queryByRole('region', { name: 'June 2026' })).toBeNull()
    expect(router.state.location.search).toBe('?q=holtenau')
    expect(calls.filter((c) => c.path.includes('/tracks/search'))).toHaveLength(1) // typing is debounced

    await userEvent.clear(field)
    await userEvent.type(field, 'Marstal')
    expect(await screen.findByText('No tracks at “Marstal”')).toBeInTheDocument()

    await userEvent.type(field, '{Escape}')
    expect(await screen.findByRole('region', { name: 'June 2026' })).toBeInTheDocument()
    await vi.waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('year and month filter: only years and months with tracks, the months list follows, kept in the URL', async () => {
    fakeServer({ withOlder: true })
    const router = renderApp('/boats/1/tracks')
    const year = await screen.findByRole('combobox', { name: 'Year' })
    const month = screen.getByRole('combobox', { name: 'Month' })
    expect(month).toBeDisabled()
    expect(within(year).getAllByRole('option').map((o) => o.textContent)).toEqual(['All years', '2026', '2025'])
    expect(screen.getAllByRole('region', { name: /20\d\d$/ })).toHaveLength(3)

    await userEvent.selectOptions(year, '2025')
    expect(within(month).getAllByRole('option').map((o) => o.textContent)).toEqual(['All months', 'July', 'August'])
    expect(screen.getAllByRole('region', { name: /20\d\d$/ }).map((r) => r.getAttribute('aria-label'))).toEqual(['August 2025', 'July 2025'])
    await userEvent.selectOptions(month, 'July')
    expect(screen.getAllByRole('region', { name: /20\d\d$/ }).map((r) => r.getAttribute('aria-label'))).toEqual(['July 2025'])
    expect(router.state.location.search).toBe('?year=2025&month=7')

    // a year without that month drops the month
    await userEvent.selectOptions(year, '2026')
    expect(router.state.location.search).toBe('?year=2026')
    // the search keeps to the filter: the 2026 tracks only
    await userEvent.type(screen.getByRole('searchbox'), 'kiel')
    expect(await screen.findByText('2 tracks at “kiel”')).toBeInTheDocument()
    await userEvent.selectOptions(year, '2025')
    expect(await screen.findByText('No tracks at “kiel”')).toBeInTheDocument()

    // one button back to everything
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(year).toHaveValue('')
    await vi.waitFor(() => expect(router.state.location.search).toBe(''))
    expect(await screen.findAllByRole('region', { name: /20\d\d$/ })).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('a search in the URL is shown at once (coming back from a track)', async () => {
    fakeServer()
    renderApp('/boats/1/tracks?q=Rendsburg')
    expect(await screen.findByRole('searchbox')).toHaveValue('Rendsburg')
    expect(await screen.findByText('1 track at “Rendsburg”')).toBeInTheDocument()
  })

  it('select: merge consecutive tracks (oldest first) and open the result; a gap in between is explained', async () => {
    const server = fakeServer()
    const router = renderApp('/boats/1/tracks')
    await screen.findAllByRole('link', { name: /Rendsburg/ })
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    const boxes = screen.getAllByRole('checkbox')
    expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled()

    // the newest and the oldest: another track lies between them
    await userEvent.click(boxes[0]!)
    await userEvent.click(boxes[2]!)
    await userEvent.click(screen.getByRole('button', { name: 'Merge' }))
    // it asks first and names them (UX review U7)
    const ask = () => within(screen.getByRole('dialog', { name: 'Merge these tracks?' }))
    expect(ask().getAllByRole('listitem')).toHaveLength(2)
    expect(server.calls.filter((c) => c.path.endsWith('/merge'))).toHaveLength(0)
    await userEvent.click(ask().getByRole('button', { name: 'Merge' }))
    expect(await ask().findByRole('alert')).toHaveTextContent('Only consecutive tracks can be merged')
    await userEvent.click(ask().getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await userEvent.click(boxes[0]!) // keep the oldest, add the middle one
    await userEvent.click(boxes[1]!)
    expect(screen.getByText('2 tracks selected')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Merge' }))
    expect(screen.queryByRole('alert')).toBeNull() // the last try's error is gone
    await userEvent.click(ask().getByRole('button', { name: 'Merge' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/tracks/1'))
    expect(server.calls.filter((c) => c.path.endsWith('/merge')).at(-1)?.body).toEqual({ trackIds: ['1', '2'] })
  })

  it('export several: one link per format with the selected tracks and the browser time zone', async () => {
    fakeServer()
    renderApp('/boats/1/tracks')
    await screen.findAllByRole('link', { name: /Rendsburg/ })
    await userEvent.click(screen.getByRole('button', { name: 'Select' }))
    const boxes = screen.getAllByRole('checkbox')
    await userEvent.click(boxes[0]!)
    await userEvent.click(boxes[1]!)
    await userEvent.click(screen.getByRole('button', { name: 'Export' }))
    const gpx = new URL(screen.getByRole('link', { name: /^GPX/ }).getAttribute('href')!, 'http://x')
    expect(gpx.pathname).toBe('/api/v1/boats/1/export')
    expect(gpx.searchParams.get('format')).toBe('gpx')
    expect(gpx.searchParams.get('tracks')).toBe('2,3') // oldest first
    expect(gpx.searchParams.get('tz')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(screen.getByRole('link', { name: /^Logbook/ })).toHaveAttribute('download')
  })

  it('export all: every format for the whole boat', async () => {
    fakeServer()
    renderApp('/boats/1/tracks')
    await screen.findAllByRole('link', { name: /Rendsburg/ })
    await userEvent.click(screen.getByRole('button', { name: 'Export all' }))
    const json = screen.getByRole('link', { name: /^Tellwind JSON/ })
    const url = new URL(json.getAttribute('href')!, 'http://x')
    expect([url.searchParams.get('format'), url.searchParams.get('all'), url.searchParams.get('tracks')]).toEqual(['json', 'true', null])
    expect(screen.getAllByRole('link', { name: /GPX|CSV|Logbook|Tellwind JSON/ })).toHaveLength(4)
  })
})

describe('track page', () => {
  it('a track inside a shared trip says so: a badge to the trip, and a note in its share dialog', async () => {
    const server = fakeServer()
    server.shareTrip()
    renderApp('/boats/1/tracks/2')
    const badge = await screen.findByRole('link', { name: 'In shared trip' })
    expect(document.title).toMatch(/ → .* · Blue Haven · Tellwind$/) // the track's route first
    expect(badge).toHaveAttribute('href', '/boats/1/trips/7')
    expect(badge).toHaveAttribute('title', 'Visible through the shared trip "Kiel Canal"')
    await userEvent.click(screen.getByRole('button', { name: 'Share' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this track' })
    const note = within(dialog).getByRole('note')
    expect(note).toHaveTextContent('already visible through the shared trip Kiel Canal')
    expect(within(note).getByRole('link', { name: 'Kiel Canal' })).toHaveAttribute('href', '/boats/1/trips/7')
    // a link of its own can still be made
    expect(within(dialog).getByRole('button', { name: 'Create link' })).toBeInTheDocument()
  })

  it('a track in two shared (overlapping) trips: one badge to the trip list, both trips in the note', async () => {
    const server = fakeServer()
    server.shareTrip({ second: true })
    renderApp('/boats/1/tracks/2')
    const badge = await screen.findByRole('link', { name: 'In 2 shared trips' })
    expect(badge).toHaveAttribute('href', '/boats/1/trips')
    expect(badge).toHaveAttribute('title', 'Visible through the shared trips "Kiel Canal", "June 2026"')
    await userEvent.click(screen.getByRole('button', { name: 'Share' }))
    const note = within(await screen.findByRole('dialog', { name: 'Share this track' })).getByRole('note')
    expect(note).toHaveTextContent('already visible through the shared trips Kiel Canal, June 2026')
  })

  it('a track outside shared trips has no such badge', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/2')
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('link', { name: 'In shared trip' })).not.toBeInTheDocument()
  })

  it('summary, start and end; correct a name with the pencil; back to automatic looks it up again', async () => {
    const server = fakeServer()
    renderApp('/boats/1/tracks/1')
    expect(await screen.findByRole('heading', { name: /^Kiel → Kiel-Holtenau/, level: 1 })).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: 'Summary' })
    expect(summary).toHaveTextContent('1 h 30 min')
    expect(summary).toHaveTextContent('6.1 kn') // top speed
    // the wind is in the Weather tab's tiles (0.20, owner's decision)
    expect(summary).not.toHaveTextContent('Wind')

    await userEvent.click(screen.getByRole('button', { name: 'Correct name: Start' }))
    await userEvent.clear(screen.getByLabelText('Place'))
    await userEvent.type(screen.getByLabelText('Place'), 'Kiel Seebad')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const places = screen.getByRole('region', { name: 'Start and end' })
    await waitFor(() => expect(places).toHaveTextContent('Start: Kiel Seebad, Germany'))
    expect(places).not.toHaveTextContent('corrected') // no badge (owner's wish 2026-12-19)
    expect(server.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ startPlace: { name: 'Kiel Seebad', country: 'DE' } })

    server.setGeocoded(false) // the server hasn't found it yet
    expect(screen.queryByRole('button', { name: 'Back to automatic' })).toBeNull() // only in the edit form
    await userEvent.click(screen.getByRole('button', { name: 'Correct name: Start' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to automatic' }))
    expect(await within(places).findByText('Looking up the place…')).toBeInTheDocument()
    server.setGeocoded(true)
    await waitFor(() => expect(places).toHaveTextContent(/Start: Kiel, Germany1[123] Jun/), { timeout: 4000 })
    expect(screen.queryByRole('button', { name: 'Back to automatic' })).toBeNull()
  })

  it('boat and weather as tabs (0.20): tiles choose the chart, the map shows markers and the level line; remembered', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/2')
    const tabs = await screen.findByRole('tablist', { name: 'Details' })
    expect(within(tabs).getAllByRole('tab').map((x) => x.textContent)).toEqual(['Boat', 'Weather'])
    expect(screen.getByRole('tab', { name: 'Boat' })).toHaveAttribute('aria-selected', 'true')
    // the Boat tab: speed and heel tiles (no speed values in this fake: greyed out, nothing on the map)
    const boatTiles = await screen.findByLabelText('The boat on this track at a glance')
    expect(within(boatTiles).getAllByRole('button').map((b) => b.querySelector('.topic-tile-name')!.textContent)).toEqual(['Speed', 'Heel'])
    expect(screen.getByTestId('map')).toHaveAttribute('data-levels', '0')

    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    const weather = await screen.findByRole('region', { name: 'Weather on the way' })
    // like a route's weather: the level, the tiles (no word on where the wind comes from, 2026-12-18), the table
    expect(within(weather).getByText('Level 2')).toBeInTheDocument()
    const tiles = screen.getByLabelText('The weather on this track at a glance')
    expect(tiles).not.toHaveTextContent('measured')
    expect(tiles).toHaveTextContent('10–12 kn')
    expect(tiles).toHaveTextContent('gusts 16 kn')
    // the map: the line by level instead of sailed / motored, the wind at the markers
    await waitFor(() => expect(screen.getByTestId('map')).toHaveAttribute('data-levels', '1'))
    expect(screen.getByTestId('map')).toHaveAttribute('data-markers', '12 (16) kn 12 (16) kn 10 (14) kn') // departure, 2 h, arrival
    const table = within(weather).getByRole('table')
    const rows = table.querySelectorAll('tbody tr:not(.topic-table-day)')
    expect(rows).toHaveLength(3)
    // a row shows where the boat was on the map, with the topic's badge
    await userEvent.click(rows[2]!)
    expect(screen.getByTestId('map')).toHaveAttribute('data-badge', '10 (14) kn')
    // rain: the amount only (a recording has no chance of rain)
    await userEvent.click(within(tiles).getByRole('button', { name: /^Rain/ }))
    expect(within(tiles).getByRole('button', { name: /^Rain/ })).toHaveTextContent('0.6 mm')
    expect(within(within(weather).getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Time', 'Weather', 'Rain in the hour mm'])
    expect(screen.getByRole('region', { name: 'Track actions' })).toBeInTheDocument() // export and delete stay below
    cleanup()

    // remembered; a track without weather keeps the tab, with a short note
    renderApp('/boats/1/tracks/2')
    expect(await screen.findByRole('region', { name: 'Weather on the way' })).toBeInTheDocument()
    cleanup()
    renderApp('/boats/1/tracks/1')
    const other = await screen.findByRole('tablist', { name: 'Details' })
    expect(within(other).getAllByRole('tab').map((x) => x.textContent)).toEqual(['Boat', 'Weather'])
    expect(await screen.findByText('Weather not available')).toBeInTheDocument()
  })

  it('start and end: name and time; the position only where there is no name', async () => {
    const server = fakeServer()
    server.unnamed('1', 'end')
    renderApp('/boats/1/tracks/1')
    const places = await screen.findByRole('region', { name: 'Start and end' })
    const [start, end] = within(places).getAllByRole('listitem')
    expect(start).toHaveTextContent(/Start: Kiel, Germany1[123] Jun 2026/) // the local day: 11 Jun at UTC −11
    expect(start).not.toHaveTextContent("'N") // no coordinates next to a name
    expect(end).toHaveTextContent("54°24.000'N 010°13.200'E") // no name: where it is
    expect(end).not.toHaveTextContent('No place name')
  })

  it('head: date and time; arrows to the track before and after (the first has none before)', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/2')
    await screen.findByRole('heading', { name: /^Kiel-Holtenau → Rendsburg/, level: 1 })
    // one day: the date once; where 09:00–12:00 UTC runs over midnight (UTC −11, east of +12) both dates
    const oneDay = new Date('2026-06-12T09:00:00Z').toDateString() === new Date('2026-06-12T12:00:00Z').toDateString()
    expect(document.querySelector('.track-date')).toHaveTextContent(oneDay ? /^1[123] Jun 2026, \d\d:\d\d\s*–\s*\d\d:\d\d$/ : /^1[123] Jun 2026, \d\d:\d\d\s*–\s*1[123] Jun 2026, \d\d:\d\d$/)
    expect(screen.queryByText('Finished')).toBeNull() // no status on the track page (owner's decision)
    const arrows = screen.getByRole('navigation', { name: 'Tracks' })
    await userEvent.click(within(arrows).getByRole('link', { name: /^Previous track: Kiel → Kiel-Holtenau/ }))
    expect(await screen.findByRole('heading', { name: /^Kiel → Kiel-Holtenau/, level: 1 })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Tracks' })).queryByRole('link', { name: /^Previous track/ })).toBeNull()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Tracks' })).getByRole('link', { name: /^Next track: Kiel-Holtenau → Rendsburg/ }))
    await screen.findByRole('heading', { name: /^Kiel-Holtenau → Rendsburg/, level: 1 })
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Tracks' })).getByRole('link', { name: /^Next track: Laboe → …/ }))
    await screen.findByRole('heading', { name: /^Laboe → Under way/, level: 1 })
  })

  it('delete asks first, then goes back to the list', async () => {
    const server = fakeServer()
    const router = renderApp('/boats/1/tracks/2')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete track' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this track?' })
    expect(dialog).toHaveTextContent('Kiel-Holtenau → Rendsburg on')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(server.calls.some((c) => c.method === 'DELETE')).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: 'Delete track' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/tracks'))
    expect(server.calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/boats/1/tracks/2')).toBe(true)
  })

  it('unknown track: not found', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/99')
    expect(await screen.findByText('This page does not exist.')).toBeInTheDocument()
  })
})

describe('track outline', () => {
  it('fits the track into the tile, north up, keeping its shape', () => {
    const pts = outlinePoints([
      [10, 54],
      [10, 54.1], // due north
    ])
    expect(pts[0]![0]).toBe(pts[1]![0]) // same x
    expect(pts[1]![1]).toBeLessThan(pts[0]![1]) // north is up
    const east = outlinePoints([
      [10, 54],
      [10.2, 54], // due east
    ])
    expect(east[0]![1]).toBe(east[1]![1])
    expect(east[1]![0] - east[0]![0]).toBeGreaterThan(90) // fills the width
    expect(outlinePoints([[10, 54]])).toEqual([[60, 40]]) // a single point in the middle
    expect(outlinePoints([])).toEqual([])
  })
})
