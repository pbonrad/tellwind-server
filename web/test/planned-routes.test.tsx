import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Place, PlannedRoute, RoutePreview } from '../src/api/schema.gen.ts'
import { routes as appRoutes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { routeMatches, routeOrigin, routeTitle } from '../src/planned/text.ts'

vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

const de = (name: string): Place => ({ name, country: 'DE' })

function route(id: string, from: Place | null, to: Place | null): PlannedRoute {
  const at = '2026-06-01T10:00:00Z'
  const end = (place: Place, latitude: number) => ({ position: { latitude, longitude: 10.2 }, place, placeEdited: false, home: false })
  return {
    id, creator: 'Navionics Boating App', source: 'file', distance: 18520, start: end(from, 54.35), end: end(to, 54.85),
    pointCount: 2, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.2, 54.85]] }, createdAt: at, updatedAt: at,
  }
}

let history: unknown = { sailings: [], expected: null }
/** The routes the server proposes as destinations from where the boat is. */
let nearby: string[] = []

function fakeServer(routes: PlannedRoute[], preview: RoutePreview[] = []) {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
      calls.push({ method, path: p, body })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null, status: { state: 'moored', lastSeenAt: null, lastRecordAt: null } }] })
      if (p.endsWith('/sailings')) return json(200, history)
      if (p.endsWith('/destinations')) return json(200, { destinations: nearby.flatMap((routeId) => [{ routeId, reverse: false }, { routeId, reverse: true }]) })
      if (p.endsWith('/routes/preview')) return json(200, { routes: preview, destination: preview.length === 1 ? { ok: true, problem: null } : { ok: false, problem: 'several_routes' } })
      if (p.endsWith('/routes') && method === 'POST') {
        const added = route('9', de('Laboe'), de('Schleimünde'))
        routes.unshift(added)
        const destination = new URL(String(input), 'http://localhost').searchParams.get('destination') ? { ok: true, problem: null } : null
        return json(200, { routes: [{ outcome: 'added', route: added }], destination })
      }
      if (p.endsWith('/routes')) return json(200, { routes })
      const one = routes.find((r) => p.endsWith(`/routes/${r.id}`))
      if (!one) return json(404, { error: 'not_found', message: 'not found' })
      if (method === 'DELETE') {
        routes.splice(routes.indexOf(one), 1)
        return new Response(null, { status: 204 })
      }
      if (method === 'PATCH') {
        if (body.endPlace) Object.assign(one.end, { place: body.endPlace, placeEdited: true })
      }
      return json(200, one)
    }),
  )
  return calls
}

function open(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

afterEach(() => vi.unstubAllGlobals())

describe('planned routes', () => {
  it('title, origin and search words', () => {
    const named = route('1', de('Kiel'), de('Marstal'))
    expect(routeTitle(named)).toBe('Kiel ↔ Marstal')
    expect(routeOrigin(named)).toBe('Navionics Boating App')
    expect(routeMatches(named, 'marstal kiel')).toBe(true)
    expect(routeMatches(named, 'navionics')).toBe(true)
    expect(routeMatches(named, 'kiel laboe')).toBe(false)
  })

  it('lists the routes and filters them while typing', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal')), route('2', de('Laboe'), de('Eckernförde'))])
    const user = userEvent.setup()
    open('/boats/1/routes')
    expect(await screen.findByRole('link', { name: /Kiel ↔ Marstal/ })).toHaveAttribute('href', '/boats/1/routes/1')
    await user.type(screen.getByRole('searchbox'), 'ecker')
    expect(screen.queryByRole('link', { name: /Kiel ↔ Marstal/ })).toBeNull()
    expect(screen.getByText('1 route found')).toBeInTheDocument()
  })

  it('"Near the boat": only the routes the boat can take from where it is, with the search too', async () => {
    nearby = ['2', '3']
    fakeServer([route('1', de('Kiel'), de('Marstal')), route('2', de('Laboe'), de('Eckernförde')), route('3', de('Laboe'), de('Marstal'))])
    const user = userEvent.setup()
    const router = open('/boats/1/routes')
    await screen.findByRole('link', { name: /Kiel ↔ Marstal/ })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which routes' }), 'Near the boat')
    expect(await screen.findByText('2 routes found')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Kiel ↔ Marstal/ })).toBeNull()
    expect(router.state.location.search).toBe('?near=1')
    await user.type(screen.getByRole('searchbox'), 'marstal')
    expect(screen.getByText('1 route found')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Laboe ↔ Marstal/ })).toBeInTheDocument()
    nearby = []
  })

  it('"Near the boat" without any: says so', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    open('/boats/1/routes?near=1')
    expect(await screen.findByText('No routes near the boat')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Kiel ↔ Marstal/ })).toBeNull()
  })

  it('shows what is in a file before importing it', async () => {
    const { id: _i, source: _s, createdAt: _c, updatedAt: _u, ...rest } = route('9', de('Laboe'), de('Schleimünde'))
    const known = { ...rest, start: { ...rest.start, place: de('Kiel') }, outcome: 'unchanged' as const }
    const calls = fakeServer([], [{ ...rest, outcome: 'added' }, known])
    const user = userEvent.setup()
    open('/boats/1/routes')
    expect(await screen.findByRole('heading', { name: 'No routes yet' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Import' }))
    const dialog = screen.getByRole('dialog', { name: 'Import routes' })
    await user.upload(within(dialog).getByLabelText('Choose a file'), new File(['<gpx/>'], 'plan.gpx'))
    expect(await within(dialog).findByText('2 routes in this file')).toBeInTheDocument()
    expect(within(dialog).getByText('Already there')).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: /Sail to/ })).toBeDisabled()
    expect(within(dialog).getByText('The file has several routes.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/routes'))).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Import 1 route' }))
    expect(await screen.findByText('1 route added.')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Laboe ↔ Schleimünde/ })).toBeInTheDocument()
  })

  it('a route page shows the tracks that sailed it, either way, and what it usually takes', async () => {
    const sailed = (id: string, start: string, hours: number, from: string, to: string) => {
      const r = route('x', de(from), de(to))
      return {
        id, start: { ...r.start, ts: start }, end: { ...r.end, ts: new Date(Date.parse(start) + hours * 3_600_000).toISOString() }, ended: true,
        locked: false, description: '', durationSeconds: hours * 3600, distance: 18520, avgSpeed: 2.5, maxSpeed: 3, trueWind: null,
        pointCount: 3, geometry: r.geometry, engine: null,
      }
    }
    history = {
      sailings: [
        { reverse: true, track: sailed('21', '2026-05-20T08:00:00Z', 2, 'Marstal', 'Kiel') },
        { reverse: false, track: sailed('20', '2026-05-10T08:00:00Z', 1, 'Kiel', 'Marstal') },
      ],
      expected: { medianSeconds: 5400, minSeconds: 3600, maxSeconds: 7200, count: 2 },
    }
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    const router = open('/boats/1/routes/1')
    // Weather first and open (owner's decision 2026-12-17), History second (owner's decisions: two tabs, the header above both, fixed names)
    expect(await screen.findByRole('tab', { name: 'Weather', selected: true })).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Weather', 'History'])
    await userEvent.click(screen.getByRole('tab', { name: 'History' }))
    expect(router.state.location.search).toBe('?tab=history')
    expect(await screen.findByRole('heading', { name: 'Sailed 2 times' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Weather' }))
    expect(router.state.location.search).toBe('')
    await userEvent.click(screen.getByRole('tab', { name: 'History' }))
    // what it takes: in the History tab under the count, not in the header (0.17), shortest and longest written out
    expect(await screen.findByText('Usually about 1 h 30 min (shortest 1 h 00 min, longest 2 h 00 min)')).toBeInTheDocument()
    // under the title: distance · added · made with (0.18.1, owner's idea: no block of facts above the tabs)
    expect(document.querySelector('.track-date')).toHaveTextContent(/^10\.0 nm · added .+ · made with Navionics Boating App$/)
    expect(screen.getByRole('link', { name: /Marstal → Kiel/ })).toHaveAttribute('href', '/boats/1/tracks/21')
    expect(screen.getByRole('link', { name: /Kiel → Marstal/ })).toHaveAttribute('href', '/boats/1/tracks/20')
    history = { sailings: [], expected: null }
  })

  it('one sailing: "takes about", without a range', async () => {
    const r = route('x', de('Kiel'), de('Marstal'))
    const track = { id: '20', start: { ...r.start, ts: '2026-05-10T08:00:00Z' }, end: { ...r.end, ts: '2026-05-10T10:00:00Z' }, ended: true, locked: false, description: '', durationSeconds: 7200, distance: 18520, avgSpeed: 2.5, maxSpeed: 3, trueWind: null, pointCount: 3, geometry: r.geometry, engine: null }
    history = { sailings: [{ reverse: false, track }], expected: { medianSeconds: 7200, minSeconds: 7200, maxSeconds: 7200, count: 1 } }
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    open('/boats/1/routes/1?tab=history')
    expect(await screen.findByRole('heading', { name: 'Sailed once' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'History', selected: true })).toBeInTheDocument()
    expect(await screen.findByText('Takes about 2 h 00 min')).toBeInTheDocument()
    expect(screen.queryByText(/shortest/)).toBeNull()
    history = { sailings: [], expected: null }
  })

  it('one route: correct an end, delete it', async () => {
    const calls = fakeServer([route('1', de('Kiel'), null)])
    const user = userEvent.setup()
    const router = open('/boats/1/routes/1')
    await user.click(await screen.findByRole('button', { name: 'Correct name: End' }))
    await user.type(screen.getByLabelText('Place'), 'Marstal')
    await user.type(screen.getByLabelText('Country'), 'dk')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Kiel ↔ Marstal' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit name' })).toBeNull() // named by its ends, like a track
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ endPlace: { name: 'Marstal', country: 'DK' } }])
    await user.click(screen.getByRole('button', { name: 'Delete route' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete route' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/routes'))
  })
  it('import with "Sail to …": off until ticked', async () => {
    const { id: _i, source: _s, createdAt: _c, updatedAt: _u, ...rest } = route('9', de('Laboe'), de('Schleimünde'))
    const calls = fakeServer([], [{ ...rest, outcome: 'added' }])
    const user = userEvent.setup()
    open('/boats/1/routes')
    await user.click(await screen.findByRole('button', { name: 'Import' }))
    const dialog = screen.getByRole('dialog', { name: 'Import routes' })
    await user.upload(within(dialog).getByLabelText('Choose a file'), new File(['<gpx/>'], 'plan.gpx'))
    const box = await within(dialog).findByRole('checkbox', { name: 'Sail to Schleimünde' })
    expect(box).not.toBeChecked()
    await user.click(box)
    await user.click(within(dialog).getByRole('button', { name: 'Import 1 route' }))
    expect(await screen.findByText(/Schleimünde is the next destination\./)).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/routes'))).toBeTruthy()
  })
})
