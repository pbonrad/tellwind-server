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
vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

const BOAT: Boat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1' }

function track(id: string, start: string, end: string, from: string, to: string): TrackDetail {
  return {
    id,
    start: { ts: start, position: { latitude: 54.32, longitude: 10.14 }, place: { name: from, country: 'DE' }, placeEdited: false },
    end: { ts: end, position: { latitude: 54.4, longitude: 10.22 }, place: { name: to, country: 'DE' }, placeEdited: false },
    ended: true,
    locked: false,
    durationSeconds: (Date.parse(end) - Date.parse(start)) / 1000,
    distance: 1852 * 10,
    avgSpeed: 2.5,
    maxSpeed: 3,
    trueWind: null,
    pointCount: 3,
    geometry: { type: 'LineString', coordinates: [[10.14, 54.32], [10.22, 54.4]] },
    weather: [],
    shares: [],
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
    },
    startPlace: tracks[0]?.start.place ?? null,
    endPlace: tracks[tracks.length - 1]?.end.place ?? null,
    shared: id === '1',
    geometry: tracks.length ? { type: 'MultiLineString', coordinates: tracks.map((x) => x.geometry.coordinates) } : null,
    tracks,
    weather: [],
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
      if (p.endsWith('/trips') && method === 'POST') {
        const created = trip('3', body.title, body.start, body.end, 'planned')
        trips = [created, ...trips]
        return json(201, created)
      }
      if (p.endsWith('/trips')) return json(200, { trips: trips.map(({ tracks: _t, weather: _w, shares: _s, ...rest }) => rest) })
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
afterEach(() => vi.unstubAllGlobals())

describe('trip list', () => {
  it('planned and past trips, each with dates, route and numbers', async () => {
    fakeServer()
    renderApp('/boats/1/trips')
    const planned = await screen.findByRole('region', { name: 'Planned' })
    expect(within(planned).getByRole('link')).toHaveTextContent('Autumn passage')
    expect(within(planned).getByRole('link')).toHaveTextContent('Not started yet')
    const past = screen.getByRole('region', { name: 'Past' })
    const card = within(past).getByRole('link')
    expect(card).toHaveTextContent('Summer 2026')
    expect(card).toHaveTextContent('Shared')
    expect(card).toHaveTextContent('Kiel → Marstal')
    expect(card).toHaveTextContent('2 tracks')
    expect(card).toHaveTextContent('20.0 nm')
    expect(card).toHaveAttribute('href', '/boats/1/trips/1')
    expect(screen.queryByRole('region', { name: 'Now' })).not.toBeInTheDocument()
  })

  it('no trips yet: "New trip" sits in the empty card, not in the page header', async () => {
    fakeServer({ empty: true })
    renderApp('/boats/1/trips')
    expect(await screen.findByRole('heading', { name: 'No trips yet' })).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'New trip' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0].closest('.empty')).not.toBeNull()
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
    await userEvent.type(start, '2026-07-01T00:00')
    await userEvent.clear(end)
    await userEvent.type(end, '2026-06-30T00:00')
    expect(within(dialog).getByText('The end must be after the start.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Create trip' })).toBeDisabled()
    await userEvent.clear(end)
    await userEvent.type(end, '2026-07-14T23:59')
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
    expect(screen.getByTestId('map')).toBeInTheDocument()
    expect(screen.getByText(/Baltic summer/)).toHaveTextContent('Baltic summer with the kids')
    const list = screen.getByRole('region', { name: '2 tracks' })
    const links = within(list).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/boats/1/tracks/11', '/boats/1/tracks/12'])
    expect(links[1]).toHaveTextContent('Laboe, DE → Marstal, DE')
    await userEvent.click(screen.getByRole('button', { name: 'Export' }))
    const gpx = screen.getByRole('link', { name: /GPX/ })
    expect(gpx.getAttribute('href')).toContain('trip=1')
    expect(gpx.getAttribute('href')).not.toContain('tracks=')
  })

  it('edits the title', async () => {
    const server = fakeServer()
    renderApp('/boats/1/trips/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit trip' })
    const title = within(dialog).getByRole('textbox', { name: 'Title' })
    expect(title).toHaveValue('Summer 2026')
    await userEvent.clear(title)
    await userEvent.type(title, 'Summer in Denmark')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Summer in Denmark', level: 1 })).toBeInTheDocument()
    expect(server.calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ title: 'Summer in Denmark' })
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
