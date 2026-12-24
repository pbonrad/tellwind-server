import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SharedView, Track } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { boatSummary } from '../src/components/BoatInfo.tsx'
import { reloadShareUnits } from '../src/shares/shareUnits.ts'
import { applySharedEvent } from '../src/shares/useSharedView.ts'

// jsdom has no WebGL
vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))
vi.mock('../src/charts/TimeChart.tsx', () => ({ TimeChart: () => <div data-testid="chart" /> }))

function track(id: string, start: string, end: string, from: string, to: string): Track {
  return {
    id,
    start: { ts: start, position: { latitude: 54.32, longitude: 10.14 }, place: { name: from, country: 'DE' }, placeEdited: false, home: false, harbour: null },
    end: { ts: end, position: { latitude: 54.4, longitude: 10.22 }, place: { name: to, country: 'DK' }, placeEdited: false, home: false, harbour: null },
    ended: true,
    locked: false,
    description: '',
    durationSeconds: (Date.parse(end) - Date.parse(start)) / 1000,
    distance: 1852 * 10,
    avgSpeed: 2.5,
    maxSpeed: 3.2,
    trueWind: null,
    level: null,
    sailIndex: null,
    pointCount: 3,
    geometry: { type: 'LineString', coordinates: [[10.14, 54.32], [10.22, 54.4]] }, engine: null,
  }
}

const TRIP: SharedView = {
  kind: 'trip',
  live: false,
  expiresAt: '2026-12-31T12:00:00Z',
  trackDetails: false,
  boat: { name: 'Blue Haven', model: null, yearBuilt: null, homePort: null, length: null, beam: null, draft: null, airHeight: null },
  trip: { title: 'Summer 2026', description: 'Islands\nand anchorages', start: '2026-06-10T00:00:00Z', end: '2026-06-20T00:00:00Z', state: 'past' },
  summary: { trackCount: 2, distance: 1852 * 20, underwaySeconds: 7 * 3600, engine: null },
  tracks: [track('1', '2026-06-12T07:00:00Z', '2026-06-12T09:00:00Z', 'Kiel', 'Laboe'), track('2', '2026-06-14T07:00:00Z', '2026-06-14T12:00:00Z', 'Laboe', 'Marstal')],
  track: null,
  status: null,
  latest: null,
  weather: [],
  motoring: null,
  mooring: null,
  destination: null,
  plan: null,
}

/** The public API only: no session, no boats (a visitor). */
function fakeServer(views: Record<string, SharedView>) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      calls.push(path)
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      const m = /^\/api\/v1\/shared\/([^/]+)(?:\/tracks\/([^/]+)(\/records)?)?$/.exec(path)
      const view = m ? views[m[1]!] : undefined
      if (view && m![2]) {
        const track = view.trackDetails ? view.tracks.find((x) => x.id === m![2]) : undefined
        if (track && m![3]) return ok({ from: track.start.ts, to: track.end.ts, bucketSeconds: 0, ts: [], values: {}, min: {}, max: {} })
        if (track) return ok({ ...track, weather: [], motoring: null })
      } else if (view) return ok(view)
      return new Response(JSON.stringify({ error: 'not_found', message: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  return calls
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  reloadShareUnits()
})

describe('public share page', () => {
  it('the planned legs, only where the link shows them; no links behind them', async () => {
    const end = (name: string, latitude: number) => ({ place: { name, country: 'DK' }, position: { latitude, longitude: 10.2 }, home: false })
    const leg = (a: string, b: string, state: 'sailed' | 'next') => ({
      from: end(a, 54), to: end(b, 55), distance: 18520, gap: false, state, geometry: { type: 'LineString' as const, coordinates: [[10, 54], [10, 55]] },
    })
    const ahead: SharedView = { ...TRIP, trip: { ...TRIP.trip!, state: 'planned' }, tracks: [], summary: { ...TRIP.summary, trackCount: 0 } }
    fakeServer({ off: ahead, on: { ...ahead, plan: [leg('Kiel', 'Bagenkop', 'sailed'), leg('Bagenkop', 'Marstal', 'next')] } })
    renderAt('/share/on')
    const plan = await screen.findByRole('region', { name: 'Planned route' })
    expect(within(plan).getAllByRole('listitem').map((x) => x.textContent)).toEqual([expect.stringMatching(/^2Bagenkop → Marstal/)])
    expect(within(plan).queryByRole('link')).toBeNull()
    expect(within(plan).queryByRole('button')).toBeNull()
    expect(document.querySelector('.track-summary')).toBeNull()
    expect(screen.getByTestId('map')).toBeInTheDocument()
    cleanup()
    renderAt('/share/off')
    await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })
    expect(screen.queryByText('Planned route')).toBeNull()
  })

  it("a visitor sees a track's level but not the Sail index (owner's decision 2026-12-23)", async () => {
    const sailed = { ...TRIP.tracks[0]!, level: 2, sailIndex: { sailIndex: 0.8, upwind: 1852, lightWind: 0 } }
    fakeServer({ abc: { ...TRIP, tracks: [sailed] } })
    renderAt('/share/abc')
    expect(await screen.findByText('Light')).toBeInTheDocument()
    expect(document.querySelector('.sail-index-badge')).toBeNull()
  })

  it('a past trip: title, boat, summary, description, its tracks (not linked), no login asked', async () => {
    const calls = fakeServer({ abc: TRIP })
    const router = renderAt('/share/abc')
    expect(await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Blue Haven')).toBeInTheDocument()
    expect(screen.getByTestId('map')).toBeInTheDocument()
    expect(screen.getByText(/Islands/)).toHaveTextContent('Islands and anchorages')
    const list = screen.getByRole('region', { name: '2 tracks' })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Laboe → Marstal') // newest first
    expect(within(list).queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByText('Live')).not.toBeInTheDocument()
    expect(screen.getByText(/this link works until/)).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/share/abc')
    expect(calls.every((p) => p.startsWith('/api/v1/shared/'))).toBe(true) // never the session or the boats
  })

  it("the boat's model and year next to its name, ⓘ for the rest: like the dashboard, without MMSI or call sign", async () => {
    const boat = { name: 'Blue Haven', model: 'Hallberg-Rassy 31', yearBuilt: 1985, homePort: 'Kiel', length: 9.4, beam: 3.18, draft: null, airHeight: null }
    fakeServer({ tok: { ...TRIP, boat } })
    renderAt('/share/tok')
    expect(await screen.findByText('Hallberg-Rassy 31 (1985)')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'About Blue Haven' }))
    const dialog = screen.getByRole('dialog', { name: 'Blue Haven' })
    expect(within(dialog).getAllByRole('term').map((d) => d.textContent)).toEqual(['Model', 'Year built', 'Home harbour', 'Length', 'Beam'])
    expect(within(dialog).getByText('9.40 m')).toBeInTheDocument()
    expect(boatSummary({ ...boat, model: null })).toBe('built 1985')
    expect(boatSummary({ ...boat, model: null, yearBuilt: null })).toBeNull()
  })

  it('no boat details: no line, no button', async () => {
    fakeServer({ tok: TRIP })
    renderAt('/share/tok')
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: /About/ })).not.toBeInTheDocument()
  })

  it('visitors choose their units in the top bar: nautical first, remembered in the browser', async () => {
    fakeServer({ abc: TRIP })
    renderAt('/share/abc')
    const summary = await screen.findByText('20.0 nm')
    expect(summary).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Units: Nautical' }))
    await userEvent.click(screen.getByRole('button', { name: /^Metric/ }))
    expect(await screen.findByText('37.0 km')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Units: Metric' })).toHaveAttribute('aria-expanded', 'false')
    expect(localStorage.getItem('tellwind.shareUnits')).toBe('metric')
  })

  /** A trip while the boat is under way on it (stream stubbed: it stays quiet). */
  function liveTrip(tracks: Track[]): SharedView {
    const now = new Date().toISOString()
    return {
      ...TRIP,
      live: true,
      trip: { ...TRIP.trip!, state: 'current' },
      summary: { trackCount: tracks.length, distance: 1852 * 10 * tracks.length, underwaySeconds: 3600 * tracks.length, engine: null },
      tracks,
      status: { state: 'sailing', online: true, activity: 'sailing', lastSeenAt: now, lastRecordAt: now },
      latest: {
        ts: now,
        intervalSeconds: 300,
        values: { 'navigation.speedOverGround': { avg: 3.1, min: 2.9, max: 3.3, n: 300 } },
        position: { latitude: 54.4, longitude: 10.2, ts: now },
      },
    }
  }
  class QuietEventSource {
    onmessage = null
    onerror = null
    addEventListener() {}
    removeEventListener() {}
    close() {}
  }

  it('a live trip: conditions and numbers on top, then tabs Instruments (first) / Weather / Tracks', async () => {
    vi.stubGlobal('EventSource', QuietEventSource)
    fakeServer({ abc: liveTrip(TRIP.tracks) })
    renderAt('/share/abc')
    const tablist = await screen.findByRole('tablist')
    expect(within(tablist).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Instruments', 'Weather', 'Tracks'])
    expect(screen.getByRole('tab', { name: 'Instruments' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Live')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '2 tracks' })).not.toBeInTheDocument()

    // under way the weather now comes from the share link (this fake server has none)
    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    expect(await screen.findByText('Weather not available', {}, { timeout: 4000 })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Tracks' }))
    expect(screen.getByText(/Islands/)).toBeInTheDocument()
    const list = screen.getByRole('region', { name: '2 tracks' })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Laboe → Marstal')
  })

  it('a live trip while the boat lies still: where it lies, then the tabs as under way with Weather first', async () => {
    vi.stubGlobal('EventSource', QuietEventSource)
    const lastSeen = new Date(Date.now() - 2 * 3_600_000).toISOString()
    const view: SharedView = {
      ...liveTrip(TRIP.tracks),
      trackDetails: true,
      status: { state: 'offline', online: false, activity: 'moored', lastSeenAt: lastSeen, lastRecordAt: lastSeen },
      mooring: {
        position: { latitude: 54.4, longitude: 10.2, ts: lastSeen },
        place: { name: 'Marstal', country: 'DK' },
        home: false,
        arrivedAt: '2026-06-14T12:00:00Z',
        lastTrackId: '2',
        marked: false,
      },
    }
    const calls = fakeServer({ abc: view })
    renderAt('/share/abc')
    const where = await screen.findByRole('region', { name: 'Moored at' })
    expect(where).toHaveTextContent('Marstal, Denmark')
    expect(screen.getByText('Moored')).toBeInTheDocument()
    expect(screen.getByText('Offline')).toBeInTheDocument()
    expect(screen.getByText(/^last seen (today|yesterday) \d\d:\d\d$/)).toBeInTheDocument()
    expect(screen.queryByText('Live')).not.toBeInTheDocument() // the boat is offline: no "Live" next to it (sailor review S11)
    expect(within(where).getByRole('link', { name: 'Last track' })).toHaveAttribute('href', '/share/abc/tracks/2')
    expect(within(where).queryByRole('button')).toBeNull() // no "Under way again" for visitors
    // the same tabs in the same order as under way (0.17, owner's decision), Weather first while moored
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Instruments', 'Weather', 'Tracks'])
    expect(screen.getByRole('tab', { name: 'Weather' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('map')).toBeInTheDocument()
    // the weather where the boat lies comes from the share link (this fake server has none)
    expect(await screen.findByText('Weather not available', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(calls).toContain('/api/v1/shared/abc/weather')
    await userEvent.click(screen.getByRole('tab', { name: 'Instruments' }))
    expect(screen.getByText(/The boat is offline. Values from/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Batteries' })).toBeNull() // never on share pages
    await userEvent.click(screen.getByRole('tab', { name: 'Tracks' }))
    expect(screen.getByRole('region', { name: '2 tracks' })).toBeInTheDocument()
  })

  it('a live trip without tracks yet says so in its Tracks tab', async () => {
    vi.stubGlobal('EventSource', QuietEventSource)
    fakeServer({ abc: liveTrip([]) })
    renderAt('/share/abc')
    await userEvent.click(await screen.findByRole('tab', { name: 'Tracks' }))
    expect(screen.getByText(/No tracks yet: they appear here as soon as the boat is under way/)).toBeInTheDocument()
  })

  it('a past trip has no tabs', async () => {
    fakeServer({ abc: TRIP })
    renderAt('/share/abc')
    await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('tracks open when the link allows it: their own page, back to the trip', async () => {
    const calls = fakeServer({ abc: { ...TRIP, trackDetails: true } })
    const router = renderAt('/share/abc')
    const list = await screen.findByRole('region', { name: '2 tracks' })
    const links = within(list).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/share/abc/tracks/2', '/share/abc/tracks/1'])
    await userEvent.click(links[0]!)
    expect(await screen.findByRole('heading', { name: 'Laboe → Marstal', level: 1 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/share/abc/tracks/2')
    expect(screen.getByText('Top speed')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Boat' })).toBeInTheDocument()
    await waitFor(() => expect(calls).toContain('/api/v1/shared/abc/tracks/2/records'))
    expect(calls.every((p) => p.startsWith('/api/v1/shared/'))).toBe(true)
    await userEvent.click(screen.getByRole('link', { name: 'Summer 2026' }))
    expect(await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })).toBeInTheDocument()
  })

  it('a track page the link does not allow says the link does not work', async () => {
    fakeServer({ abc: TRIP })
    renderAt('/share/abc/tracks/2')
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toBeInTheDocument()
  })

  it('a single track: its route as title and its numbers', async () => {
    fakeServer({ t: { ...TRIP, kind: 'track', trip: null, tracks: [TRIP.tracks[1]!], expiresAt: null } })
    renderAt('/share/t')
    expect(await screen.findByRole('heading', { name: 'Laboe → Marstal', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Top speed')).toBeInTheDocument()
    expect(screen.getByText('Shared with Tellwind')).toBeInTheDocument()
  })

  it('an unknown, expired or deleted link says so', async () => {
    fakeServer({})
    renderAt('/share/gone')
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })
})

describe('share stream events', () => {
  it('`shared` replaces the view, sections replace their part, unknown events change nothing', () => {
    const live = { ...TRIP, live: true }
    expect(applySharedEvent(undefined, 'shared', live)).toBe(live)
    expect(applySharedEvent(live, 'live', false)!.live).toBe(false)
    expect(applySharedEvent(live, 'summary', { trackCount: 3, distance: 1, underwaySeconds: 1 })!.summary.trackCount).toBe(3)
    expect(applySharedEvent(live, 'end', null)).toBe(live)
    expect(applySharedEvent(undefined, 'track', null)).toBeUndefined()
  })
})
