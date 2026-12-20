import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TrackDetail, UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { NO_DETAILS } from './boat.ts'

// jsdom has no WebGL
vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: (p: { motoring?: unknown }) => <div data-testid="map" data-motoring={JSON.stringify(p.motoring ?? null)} /> }))

const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1', source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const MOTORING = { type: 'MultiLineString' as const, coordinates: [[[10.15, 54.3], [10.15, 54.31]]] }
const TRACK: TrackDetail = {
  id: '7',
  start: { ts: '2026-06-12T07:00:00Z', position: { latitude: 54.3, longitude: 10.15 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false, home: false, harbour: null },
  end: { ts: '2026-06-12T09:00:00Z', position: { latitude: 54.4, longitude: 10.15 }, place: { name: 'Laboe', country: 'DE' }, placeEdited: false, home: false, harbour: null },
  ended: true,
  locked: false,
  description: '',
  durationSeconds: 7200,
  distance: 20_372,
  avgSpeed: 2.8,
  maxSpeed: 3.2,
  trueWind: null,
  level: null,
  sailIndex: null,
  pointCount: 24,
  geometry: { type: 'LineString', coordinates: [[10.15, 54.3], [10.15, 54.4]] },
  engine: { motorSeconds: 1800, motorDistance: 3704, sailSeconds: 5400, sailDistance: 16_668 },
  weather: [],
  shares: [],
  previous: null,
  next: null,
  motoring: MOTORING,
}

function fakeServer(boat: UserBoat = BOAT) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  let current = boat
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: p, body })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...current, status: { state: 'offline', lastSeenAt: null, lastRecordAt: null } }] })
      if (p === '/api/v1/boats/1') return json(200, current)
      if (p === '/api/v1/boats/1/api-key') return json(200, { apiKey: null, activeKeys: 0 })
      if (p === '/api/v1/boats/1/batteries')
        return json(200, { batteries: [{ id: 'house', voltage: 12.9, ts: TRACK.end.ts }, { id: 'starter', voltage: 12.8, ts: TRACK.end.ts }] })
      if (p === '/api/v1/boats/1/engine') {
        current = { ...current, engine: method === 'PUT' ? body : null }
        return json(200, current)
      }
      if (p === '/api/v1/boats/1/tracks/7') return json(200, TRACK)
      if (p === '/api/v1/boats/1/trips') return json(200, { trips: [] })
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
}

afterEach(() => vi.unstubAllGlobals())

describe('sailing or motoring', () => {
  it('settings: choose the starter battery and a threshold', async () => {
    const { calls } = fakeServer()
    renderApp('/settings?tab=instruments')
    const card = await screen.findByRole('region', { name: 'Sailing or motoring' })
    const battery = within(card).getByLabelText('Battery')
    await within(card).findByRole('option', { name: /Starter \(now 12\.8/ })
    expect(within(card).getByLabelText('Engine running above')).toBeDisabled()
    await userEvent.selectOptions(battery, 'starter')
    const threshold = within(card).getByLabelText('Engine running above')
    expect(threshold).toHaveValue(13.3)
    await userEvent.clear(threshold)
    await userEvent.type(threshold, '13.4')
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }))
    expect(await within(card).findByText('Saved')).toBeInTheDocument()
    expect(calls.find((c) => c.path === '/api/v1/boats/1/engine')).toMatchObject({ method: 'PUT', body: { battery: 'starter', threshold: 13.4 } })
  })

  it('settings: switched off again', async () => {
    const { calls } = fakeServer({ ...BOAT, engine: { battery: 'starter', threshold: 13.3 } })
    renderApp('/settings?tab=instruments')
    const card = await screen.findByRole('region', { name: 'Sailing or motoring' })
    await within(card).findByRole('option', { name: /Starter/ })
    expect(within(card).getByLabelText('Battery')).toHaveValue('starter')
    await userEvent.selectOptions(within(card).getByLabelText('Battery'), '')
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(calls.find((c) => c.path === '/api/v1/boats/1/engine')?.method).toBe('DELETE'))
  })

  it('not for boats recording with phones', async () => {
    fakeServer({ ...BOAT, source: 'phone' })
    renderApp('/settings?tab=instruments')
    await screen.findByRole('region', { name: 'Boat' })
    expect(screen.queryByRole('region', { name: 'Sailing or motoring' })).toBeNull()
  })

  it('track page: sailed and motored, and the motored stretches on the map', async () => {
    fakeServer()
    renderApp('/boats/1/tracks/7')
    const summary = await screen.findByRole('region', { name: 'Summary' })
    expect(within(summary).getByRole('img', { name: '82 % sailed, 18 % motored' })).toBeInTheDocument()
    expect(within(summary).getByText('Sailed').closest('div')).toHaveTextContent(/9\.0 nm · 1 h 30 min/)
    expect(within(summary).getByText('Motored').closest('div')).toHaveTextContent(/2\.0 nm · 30 min/)
    expect(JSON.parse(screen.getByTestId('map').dataset.motoring!)).toEqual(MOTORING)
  })
})
