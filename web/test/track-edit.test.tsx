import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Latest, TrackDetail, UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { NO_DETAILS } from './boat.ts'

// jsdom has no WebGL
vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: null, source: 'phone', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const START = Date.parse('2026-06-12T07:00:00Z')
/** Ten positions five minutes apart, going north. */
const snapshots: Latest[] = Array.from({ length: 10 }, (_, i) => {
  const ts = new Date(START + i * 300_000).toISOString()
  const position = { latitude: 54.3 + i * 0.005, longitude: 10.15 }
  return { ts, intervalSeconds: 300, values: { 'navigation.position': position }, position: { ...position, ts } }
})
const TRACK: TrackDetail = {
  id: '7',
  start: { ts: snapshots[0]!.ts, position: { latitude: 54.3, longitude: 10.15 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false, home: false, harbour: null },
  end: { ts: snapshots[9]!.ts, position: { latitude: 54.345, longitude: 10.15 }, place: { name: 'Laboe', country: 'DE' }, placeEdited: false, home: false, harbour: null },
  ended: true,
  locked: false,
  description: '',
  durationSeconds: 2700,
  distance: 5000,
  avgSpeed: 1.85,
  maxSpeed: 2,
  trueWind: null,
  level: null,
  sailIndex: null,
  pointCount: 10,
  geometry: { type: 'LineString', coordinates: [[10.15, 54.3], [10.15, 54.345]] }, engine: null,
  weather: [],
  shares: [],
  previous: null,
  next: null,
  motoring: null,
}

function fakeServer({ ended = true } = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: p, body })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...BOAT, status: { state: 'offline', lastSeenAt: null, lastRecordAt: null } }] })
      if (p === '/api/v1/boats/1') return json(200, BOAT)
      if (p === '/api/v1/boats/1/tracks/7/records') return json(200, { records: snapshots })
      if (p === '/api/v1/boats/1/tracks/7/trim') return json(200, { ...TRACK, locked: true, end: { ...TRACK.end, ts: body.end } })
      if (p === '/api/v1/boats/1/tracks/7/split') return json(200, { trackIds: ['7', '8'] })
      if (p === '/api/v1/boats/1/tracks/7') return json(200, { ...TRACK, ended })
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
  return { router }
}

afterEach(() => vi.unstubAllGlobals())

describe('trim or split a track', () => {
  it('opens from the track page', async () => {
    fakeServer()
    const { router } = renderApp('/boats/1/tracks/7')
    await userEvent.click(await screen.findByRole('link', { name: 'Trim or split' }))
    expect(await screen.findByRole('slider', { name: /^Start/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/1/tracks/7/edit')
  })

  it('trims the end at the chosen position; nothing to save until something moved', async () => {
    const { calls } = fakeServer()
    const { router } = renderApp('/boats/1/tracks/7/edit')
    const end = await screen.findByRole('slider', { name: /^End/ })
    const save = screen.getByRole('button', { name: 'Trim track' })
    expect(save).toBeDisabled()
    fireEvent.change(end, { target: { value: '6' } })
    const summary = screen.getByText('Hides after').nextElementSibling as HTMLElement
    expect(summary).toHaveTextContent('15 min')
    await userEvent.click(save)
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/tracks/7'))
    expect(calls.find((c) => c.path.endsWith('/trim'))?.body).toEqual({ end: snapshots[6]!.ts })
  })

  it('not for a track still under way: no button, and the page says why', async () => {
    fakeServer({ ended: false })
    renderApp('/boats/1/tracks/7')
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('link', { name: 'Trim or split' })).toBeNull()
    cleanup()
    renderApp('/boats/1/tracks/7/edit')
    expect(await screen.findByText(/still under way/)).toBeInTheDocument()
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('the start never passes the end', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/7/edit')
    const start = await screen.findByRole('slider', { name: /^Start/ })
    fireEvent.change(screen.getByRole('slider', { name: /^End/ }), { target: { value: '3' } })
    fireEvent.change(start, { target: { value: '9' } })
    expect(start).toHaveValue('2')
  })

  it('splits after the chosen position, leaving two positions at least on each side', async () => {
    const { calls } = fakeServer()
    renderApp('/boats/1/tracks/7/edit')
    await userEvent.click(await screen.findByRole('tab', { name: 'Split' }))
    const at = screen.getByRole('slider', { name: /^Split after/ })
    fireEvent.change(at, { target: { value: '9' } })
    expect(at).toHaveValue('7')
    fireEvent.change(at, { target: { value: '4' } })
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByText('Second track')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Split track' }))
    await vi.waitFor(() => expect(calls.find((c) => c.path.endsWith('/split'))?.body).toEqual({ at: snapshots[4]!.ts }))
  })
})
