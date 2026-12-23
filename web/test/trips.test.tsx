import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, TrackDetail, TripDetail, TripState } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { formatDateRange, fromLocalInput, toLocalInput } from '../src/format/time.ts'

// jsdom has no WebGL
// the track in focus (0.21) as an attribute: its first point
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: ({ focus }: { focus?: { coordinates: number[][] } | null }) => <div data-testid="map" data-focus={focus ? String(focus.coordinates[0]) : undefined} />,
}))

const BOAT: Boat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1' }

function track(id: string, start: string, end: string, from: string, to: string): TrackDetail {
  return {
    id,
    start: { ts: start, position: { latitude: 54.32, longitude: 10.14 }, place: { name: from, country: 'DE' }, placeEdited: false, home: false, harbour: null },
    end: { ts: end, position: { latitude: 54.4, longitude: 10.22 }, place: { name: to, country: 'DE' }, placeEdited: false, home: false, harbour: null },
    ended: true,
    locked: false,
    description: '',
    durationSeconds: (Date.parse(end) - Date.parse(start)) / 1000,
    distance: 1852 * 10,
    avgSpeed: 2.5,
    maxSpeed: 3,
    trueWind: null,
    level: null,
    sailIndex: null,
    pointCount: 3,
    geometry: { type: 'LineString', coordinates: [[10.14, 54.32], [10.22, 54.4]] }, engine: null,
    weather: [],
    shares: [],
    previous: null,
    next: null,
    motoring: null,
  }
}

function trip(id: string, title: string, start: string, end: string, state: TripState, tracks: TrackDetail[] = []): TripDetail {
  return {
    id,
    title,
    description: id === '1' ? 'Baltic summer\nwith the kids' : '',
    start,
    end,
    state,
    summary: {
      trackCount: tracks.length,
      distance: tracks.reduce((s, x) => s + x.distance, 0),
      underwaySeconds: tracks.reduce((s, x) => s + x.durationSeconds, 0),
      engine: null,
    },
    startPlace: tracks[0]?.start.place ?? null,
    endPlace: tracks[tracks.length - 1]?.end.place ?? null,
    shared: id === '1',
    countries: tracks.length ? ['DE', 'DK'] : [],
    geometry: tracks.length ? { type: 'MultiLineString', coordinates: tracks.map((x) => x.geometry.coordinates) } : null,
    plan: null,
    legs: [],
    tracks,
    shares: [],
  }
}

/** A fake API: one boat, a past trip with two tracks and a planned one. */
function fakeServer({ empty = false } = {}) {
  let trips: TripDetail[] = empty ? [] : [
    trip('2', 'Autumn passage', '2026-09-01T00:00:00Z', '2026-09-08T00:00:00Z', 'planned'),
    trip('1', 'Summer 2026', '2026-06-10T00:00:00Z', '2026-06-20T00:00:00Z', 'past', [
      track('11', '2026-06-12T07:00:00Z', '2026-06-12T09:00:00Z', 'Kiel', 'Laboe'),
      track('12', '2026-06-14T07:00:00Z', '2026-06-14T12:00:00Z', 'Laboe', 'Marstal'),
    ]),
  ]
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: url.pathname, body })
      const p = url.pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [BOAT] })
      const share = /\/trips\/(\d+)\/shares$/.exec(p)
      if (share && method === 'POST') {
        const link = {
          id: String(90 + calls.length), kind: 'trip' as const, tripId: share[1]!, trackId: null, token: 'tok', url: 'http://localhost/share/tok',
          expiresAt: body?.expiresAt ?? null, expired: false, trackDetails: body?.trackDetails ?? true, showPlan: body?.showPlan ?? false, createdAt: new Date().toISOString(),
        }
        trips.find((x) => x.id === share[1])!.shares.push(link)
        return json(201, link)
      }
      const unshare = /\/shares\/(\d+)$/.exec(p)
      if (unshare && method === 'PATCH') {
        const link = trips.flatMap((x) => x.shares).find((s) => s.id === unshare[1])!
        Object.assign(link, body)
        return json(200, link)
      }
      if (unshare && method === 'DELETE') {
        for (const x of trips) x.shares = x.shares.filter((s) => s.id !== unshare[1])
        return new Response(null, { status: 204 })
      }
      if (p.endsWith('/trips') && method === 'POST') {
        const created = trip('3', body.title, body.start, body.end, 'planned')
        trips = [created, ...trips]
        return json(201, created)
      }
      if (p.endsWith('/trips')) return json(200, { trips: trips.map(({ tracks: _t, shares: _s, ...rest }) => rest) })
      const one = /\/trips\/(\d+)$/.exec(p)
      if (one) {
        const found = trips.find((x) => x.id === one[1])
        if (!found) return json(404, { error: 'not_found' })
        if (method === 'DELETE') {
          trips = trips.filter((x) => x !== found)
          return new Response(null, { status: 204 })
        }
        if (method === 'PATCH') {
          Object.assign(found, body)
          return json(200, found)
        }
        return json(200, found)
      }
      return json(404, { error: 'not_found' })
    }),
  )
  return { calls }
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
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('trip list', () => {
  it('planned and past trips, each with dates, route and numbers', async () => {
    fakeServer()
    renderApp('/boats/1/trips')
    const planned = await screen.findByRole('region', { name: 'Planned' })
    expect(document.title).toBe('Trips · Blue Haven · Tellwind')
    expect(within(planned).getByRole('link')).toHaveTextContent('Autumn passage')
    expect(within(planned).getByRole('link')).toHaveTextContent('Not started yet')
    const past = screen.getByRole('region', { name: 'Past' })
    const card = within(past).getByRole('link')
    expect(card).toHaveTextContent('Summer 2026')
    expect(card).toHaveTextContent('Shared')
    expect(card).toHaveTextContent('Kiel → Marstal')
    expect(card).toHaveTextContent('2 tracks')
    expect(card).toHaveTextContent('20.0 nm')
    expect(card).toHaveTextContent('Countries: Germany, Denmark')
    expect(within(planned).getByRole('link')).not.toHaveTextContent('Countries')
    expect(card).toHaveAttribute('href', '/boats/1/trips/1')
    expect(screen.queryByRole('region', { name: 'Now' })).not.toBeInTheDocument()
  })

  it('no trips yet: "New trip" sits in the empty card, not in the page header', async () => {
    fakeServer({ empty: true })
    renderApp('/boats/1/trips')
    expect(await screen.findByRole('heading', { name: 'No trips yet' })).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'New trip' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.closest('.empty')).not.toBeNull()
  })

  it('creates a trip and opens it', async () => {
    const server = fakeServer()
    const router = renderApp('/boats/1/trips')
    await userEvent.click(await screen.findByRole('button', { name: 'New trip' }))
    const dialog = await screen.findByRole('dialog', { name: 'New trip' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Danish islands')
    const start = within(dialog).getByLabelText('Start')
    const end = within(dialog).getByLabelText('End')
    await userEvent.clear(start)
    await userEvent.type(start, '2026-07-01')
    await userEvent.clear(end)
    await userEvent.type(end, '2026-06-30')
    expect(within(dialog).getByText('The end must not be before the start.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Create trip' })).toBeDisabled()
    await userEvent.clear(end)
    await userEvent.type(end, '2026-07-14')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create trip' }))
    expect(await screen.findByRole('heading', { name: 'Danish islands', level: 1 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/1/trips/3')
    const post = server.calls.find((c) => c.method === 'POST')!
    expect(post.body).toEqual({ title: 'Danish islands', description: '', start: fromLocalInput('2026-07-01T00:00'), end: fromLocalInput('2026-07-14T23:59') })
  })
})

describe('trip page', () => {
  it('summary, description, its tracks linked, and export of the whole trip', async () => {
    fakeServer()
    renderApp('/boats/1/trips/1')
    expect(await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })).toBeInTheDocument()
    expect(document.title).toBe('Summer 2026 · Blue Haven · Tellwind')
    expect(screen.getByTestId('map')).toBeInTheDocument()
    expect(screen.getByText(/Baltic summer/)).toHaveTextContent('Baltic summer with the kids')
    const list = screen.getByRole('region', { name: '2 tracks' })
    const links = within(list).getAllByRole('link')
    // newest first
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/boats/1/tracks/12', '/boats/1/tracks/11'])
    expect(links[0]).toHaveTextContent('Laboe → Marstal')
    await userEvent.click(screen.getByRole('button', { name: 'Export' }))
    const gpx = screen.getByRole('link', { name: /GPX/ })
    expect(gpx.getAttribute('href')).toContain('trip=1')
    expect(gpx.getAttribute('href')).not.toContain('tracks=')
  })

  it('marks the track pointed at or focused in the list on the map; flags and level badge sit together on the right', async () => {
    fakeServer()
    renderApp('/boats/1/trips/1')
    const link = await screen.findByRole('link', { name: /^Laboe → Marstal/ })
    const map = screen.getByTestId('map')
    expect(map).not.toHaveAttribute('data-focus')
    expect(link.querySelector('.trip-track-tags .card-flags')).not.toBeNull()
    await userEvent.hover(link)
    expect(map).toHaveAttribute('data-focus', '10.14,54.32')
    await userEvent.unhover(link)
    expect(map).not.toHaveAttribute('data-focus')
    link.focus()
    await waitFor(() => expect(map).toHaveAttribute('data-focus'))
    link.blur()
    await waitFor(() => expect(map).not.toHaveAttribute('data-focus'))
  })

  it('edits the title', async () => {
    const server = fakeServer()
    renderApp('/boats/1/trips/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit trip' }))
    const dialog = await screen.findByRole('form', { name: 'Edit trip' })
    const title = within(dialog).getByRole('textbox', { name: 'Title' })
    expect(title).toHaveValue('Summer 2026')
    await userEvent.clear(title)
    await userEvent.type(title, 'Summer in Denmark')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Summer in Denmark', level: 1 })).toBeInTheDocument()
    expect(server.calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ title: 'Summer in Denmark' })
  })

  it('days only; a day that was not changed keeps its exact time', async () => {
    const server = fakeServer()
    renderApp('/boats/1/trips/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit trip' }))
    const dialog = await screen.findByRole('form', { name: 'Edit trip' })
    expect(within(dialog).getByLabelText('Start')).toHaveAttribute('type', 'date')
    const end = within(dialog).getByLabelText('End')
    await userEvent.clear(end)
    await userEvent.type(end, '2026-06-25')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(server.calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(server.calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ start: '2026-06-10T00:00:00Z', end: fromLocalInput('2026-06-25T23:59') })
  })

  it('shares the trip: one link, created for a week; its expiry changed (same link); then deleted', async () => {
    const server = fakeServer()
    renderApp('/boats/1/trips/2')
    await userEvent.click(await screen.findByRole('button', { name: 'Share' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this trip' })
    expect(within(dialog).queryByRole('list', { name: 'Links' })).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('radio', { name: '1 week' }))
    const before = Date.now()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create link' }))
    const links = await within(dialog).findByRole('list', { name: 'Links' })
    expect(within(links).getByRole('textbox', { name: 'Public link' })).toHaveValue('http://localhost/share/tok')
    expect(links).toHaveTextContent('Works until')
    const sent = (server.calls.find((c) => c.method === 'POST')!.body as { expiresAt: string }).expiresAt
    expect(Date.parse(sent) - before).toBeGreaterThan(6.9 * 86_400_000)
    expect(Date.parse(sent) - before).toBeLessThan(7.1 * 86_400_000)
    // visitors may open the tracks (the default); switching it off saves at once
    const details = within(links).getByRole('checkbox', { name: /Visitors can open each track/ })
    expect(details).toBeChecked()
    await userEvent.click(details)
    await waitFor(() => expect(details).not.toBeChecked())
    expect(server.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ trackDetails: false })
    // one link per trip: nothing offers a second one
    expect(within(dialog).queryByRole('button', { name: 'Create link' })).not.toBeInTheDocument()
    // the page shows it is shared; the button still says what it does
    await waitFor(() => expect([...document.querySelectorAll('.track-date .badge')].map((b) => b.textContent)).toContain('Shared'))
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()

    // change how long it works: a time in the past is refused, "until deleted" is saved
    await userEvent.click(within(links).getByRole('button', { name: 'Change expiry' }))
    await userEvent.click(within(links).getByRole('radio', { name: 'Until…' }))
    const until = within(links).getByLabelText('Works until')
    await userEvent.clear(until)
    await userEvent.type(until, '2020-01-01T00:00')
    expect(within(links).getByText('Pick a time in the future.')).toBeInTheDocument()
    expect(within(links).getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(within(links).getByRole('radio', { name: 'Until deleted' }))
    await userEvent.click(within(links).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(links).toHaveTextContent('Works until deleted'))
    expect(server.calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toEqual({ expiresAt: null })
    expect(within(links).getByRole('textbox', { name: 'Public link' })).toHaveValue('http://localhost/share/tok')

    await userEvent.click(within(links).getByRole('button', { name: 'Delete link' }))
    const confirm = within(links).getByRole('group', { name: 'Delete this link?' })
    expect(confirm).toHaveTextContent('can no longer open the trip')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete link' }))
    await waitFor(() => expect(within(dialog).queryByRole('list', { name: 'Links' })).not.toBeInTheDocument())
    expect(within(dialog).getByRole('button', { name: 'Create link' })).toBeInTheDocument()
    expect(server.calls.some((c) => c.method === 'DELETE' && /\/shares\/\d+$/.test(c.path))).toBe(true)
  })

  it('a link that works until the end of the trip: offered while the trip is still ahead', async () => {
    const server = fakeServer()
    renderApp('/boats/1/trips/2') // planned, ends 2026-09-08
    vi.setSystemTime(new Date('2026-08-01T00:00:00Z'))
    await userEvent.click(await screen.findByRole('button', { name: 'Share' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this trip' })
    await userEvent.click(within(dialog).getByRole('radio', { name: 'End of trip' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create link' }))
    await within(dialog).findByRole('list', { name: 'Links' })
    expect(server.calls.find((c) => c.method === 'POST')!.body).toEqual({ expiresAt: '2026-09-08T00:00:00Z', trackDetails: true, showPlan: false })
    vi.useRealTimers()
  })

  it('a past trip: no "End of trip" choice', async () => {
    fakeServer()
    renderApp('/boats/1/trips/1') // ended 2026-06-20
    await userEvent.click(await screen.findByRole('button', { name: 'Share' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this trip' })
    expect(within(dialog).queryByRole('radio', { name: 'End of trip' })).not.toBeInTheDocument()
  })

  it('deletes after confirming; its tracks stay', async () => {
    const server = fakeServer()
    const router = renderApp('/boats/1/trips/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete trip' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete this trip?' })
    expect(dialog).toHaveTextContent('Its tracks stay in the track list.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/trips'))
    expect(server.calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/boats/1/trips/1')).toBe(true)
  })
})

describe('track opened from a trip', () => {
  it('its back link leads to the trip, not to the track list', async () => {
    const tracks = [track('11', '2026-06-12T07:00:00Z', '2026-06-12T09:00:00Z', 'Kiel', 'Laboe')]
    fakeServer()
    // the fake API answers the track page too
    const fetch = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    const inner = fetch.getMockImplementation() as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (p === '/api/v1/boats/1/tracks/11') return new Response(JSON.stringify(tracks[0]), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (p.endsWith('/records')) return new Response(JSON.stringify({ from: '', to: '', bucketSeconds: 0, ts: [], values: {}, min: {}, max: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return inner(input, init)
    })
    const router = renderApp('/boats/1/trips/1')
    const list = await screen.findByRole('region', { name: '2 tracks' })
    await userEvent.click(within(list).getAllByRole('link')[1]!) // track 11
    const back = await screen.findByRole('link', { name: 'Summer 2026' })
    expect(back).toHaveAttribute('href', '/boats/1/trips/1')
    await userEvent.click(back)
    expect(await screen.findByRole('heading', { name: 'Summer 2026', level: 1 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/1/trips/1')
  })

  it('opened directly, the back link leads to the track list', async () => {
    fakeServer()
    const fetch = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    const inner = fetch.getMockImplementation() as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (p === '/api/v1/boats/1/tracks/11') return new Response(JSON.stringify(track('11', '2026-06-12T07:00:00Z', '2026-06-12T09:00:00Z', 'Kiel', 'Laboe')), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return inner(input, init)
    })
    renderApp('/boats/1/tracks/11')
    await screen.findByRole('heading', { name: /^Kiel → Laboe/, level: 1 })
    const back = document.querySelector('.back-link')
    expect(back).toHaveTextContent('Tracks')
    expect(back).toHaveAttribute('href', '/boats/1/tracks')
  })
})

describe('trip dates', () => {
  it('a range of days; an end at midnight belongs to the day before', () => {
    expect(formatDateRange('2026-06-10T00:00:00Z', '2026-06-20T00:00:00Z', 'UTC')).toMatch(/10.*19.*2026/)
    expect(formatDateRange('2026-06-10T00:00:00Z', '2026-06-10T18:00:00Z', 'UTC')).not.toMatch(/–/)
  })

  it('date-time fields in the browser time zone and back', () => {
    const iso = '2026-07-01T08:30:00.000Z'
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso)
    expect(fromLocalInput('')).toBeUndefined()
  })
})
