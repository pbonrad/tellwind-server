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

function route(id: string, from: Place, to: Place, name: string | null = null): PlannedRoute {
  const at = '2026-06-01T10:00:00Z'
  const end = (place: Place, latitude: number) => ({ position: { latitude, longitude: 10.2 }, place, placeEdited: false, home: false })
  return {
    id, name, creator: 'Navionics Boating App', source: 'file', fileName: 'plan.gpx', distance: 18520, start: end(from, 54.35), end: end(to, 54.85),
    pointCount: 2, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.2, 54.85]] }, createdAt: at, updatedAt: at,
  }
}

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
      if (p === '/api/v1/boats') return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null }] })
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
        if ('name' in body) one.name = body.name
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
    const named = route('1', de('Kiel'), de('Marstal'), 'Summer plan')
    expect(routeTitle(named)).toBe('Kiel → Marstal')
    expect(routeOrigin(named)).toBe('Summer plan · Navionics Boating App')
    expect(routeMatches(named, 'marstal kiel')).toBe(true)
    expect(routeMatches(named, 'summer laboe')).toBe(false)
    const unknown = route('2', null, null, 'To the buoy')
    expect(routeTitle(unknown)).toBe('To the buoy')
    expect(routeOrigin(unknown)).toBe('Navionics Boating App')
  })

  it('lists the routes and filters them while typing', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal')), route('2', de('Laboe'), de('Eckernförde'))])
    const user = userEvent.setup()
    open('/boats/1/routes')
    expect(await screen.findByRole('link', { name: /Kiel → Marstal/ })).toHaveAttribute('href', '/boats/1/routes/1')
    await user.type(screen.getByRole('searchbox'), 'ecker')
    expect(screen.queryByRole('link', { name: /Kiel → Marstal/ })).toBeNull()
    expect(screen.getByText('1 route found')).toBeInTheDocument()
  })

  it('shows what is in a file before importing it', async () => {
    const { id: _i, source: _s, fileName: _f, createdAt: _c, updatedAt: _u, ...rest } = route('9', de('Laboe'), de('Schleimünde'))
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
    expect(within(dialog).getByRole('checkbox', { name: /Set as destination/ })).toBeDisabled()
    expect(within(dialog).getByText('The file has several routes.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/routes'))).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Import 1 route' }))
    expect(await screen.findByText('1 route added.')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Laboe → Schleimünde/ })).toBeInTheDocument()
  })

  it('one route: correct an end, name it, delete it', async () => {
    const calls = fakeServer([route('1', de('Kiel'), null)])
    const user = userEvent.setup()
    const router = open('/boats/1/routes/1')
    await user.click(await screen.findByRole('button', { name: 'Correct name: End' }))
    await user.type(screen.getByLabelText('Place'), 'Marstal')
    await user.type(screen.getByLabelText('Country'), 'dk')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Kiel → Marstal' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit name' }))
    await user.type(screen.getByLabelText('Name'), 'Summer plan')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Summer plan')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ endPlace: { name: 'Marstal', country: 'DK' } }, { name: 'Summer plan' }])
    await user.click(screen.getByRole('button', { name: 'Delete route' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete route' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/routes'))
  })
  it('import with "Set as destination": off until ticked', async () => {
    const { id: _i, source: _s, fileName: _f, createdAt: _c, updatedAt: _u, ...rest } = route('9', de('Laboe'), de('Schleimünde'))
    const calls = fakeServer([], [{ ...rest, outcome: 'added' }])
    const user = userEvent.setup()
    open('/boats/1/routes')
    await user.click(await screen.findByRole('button', { name: 'Import' }))
    const dialog = screen.getByRole('dialog', { name: 'Import routes' })
    await user.upload(within(dialog).getByLabelText('Choose a file'), new File(['<gpx/>'], 'plan.gpx'))
    const box = await within(dialog).findByRole('checkbox', { name: 'Set as destination' })
    expect(box).not.toBeChecked()
    await user.click(box)
    await user.click(within(dialog).getByRole('button', { name: 'Import 1 route' }))
    expect(await screen.findByText(/Schleimünde is the destination\./)).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/routes'))).toBeTruthy()
  })
})
