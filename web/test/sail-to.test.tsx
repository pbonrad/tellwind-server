import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnownPlace } from '../src/api/schema.gen.ts'
import { routes as appRoutes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { PointSummary } from '../src/map/PointWeather.tsx'
import { PlacePicker } from '../src/planned/SailTo.tsx'
import { NO_DETAILS } from './boat.ts'

type Edit = { points: number[][]; onAppend: (at: [number, number]) => void; onMove: (index: number, to: [number, number]) => void }
const map = vi.hoisted(() => ({ props: null as null | { edit?: Edit | null } }))
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (props: NonNullable<typeof map.props>) => {
    map.props = props
    return <div data-testid="map" />
  },
}))

const NM = 1852
const place = (name: string | null, country: string, latitude: number, over: Partial<KnownPlace> = {}): KnownPlace => ({
  place: name ? { name, country } : null, position: { latitude, longitude: 10.2 }, home: false, current: false, route: null, ...over,
})
const line = (...latitudes: number[]) => ({ type: 'LineString' as const, coordinates: latitudes.map((y) => [10.2, y]) })
const marstal = place('Marstal', 'DK', 54.9, { current: true, route: { routeId: '4', reverse: false, distance: 24 * NM, line: line(54.5, 54.9) } })
const kiel = place('Kiel', 'DE', 54.3, { home: true, route: { routeId: '4', reverse: true, distance: 12 * NM, line: line(54.5, 54.4, 54.3) } })
const faaborg = place('Faaborg', 'DK', 55.1)

const rating = (level: number) => ({ level, setBy: null, windLevel: null, seaLevel: null, broken: false, coveredUntil: null, warnings: [] })
let level: number | null
let land: object[]
let places: KnownPlace[]
let ownSpeed: boolean
let suggestRoutes: boolean
let draft: number | null
let position: object | null
let destination: object | null
let mooring: object | null
let answer: { status: number; body: unknown }
let suggestion: { status: number; body: unknown }
let calls: Array<{ method: string; path: string; body: unknown }>

beforeEach(() => {
  map.props = null
  places = [marstal, kiel, faaborg]
  ownSpeed = true
  level = 3
  land = []
  suggestRoutes = false
  draft = 1.5
  mooring = null
  position = { latitude: 54.5, longitude: 10.2, ts: new Date().toISOString() }
  destination = { place: { name: 'Marstal', country: 'DK' }, position: { latitude: 54.9, longitude: 10.2 }, home: false, distance: 24 * NM, eta: new Date(Date.now() + 4 * 3600_000).toISOString(), line: line(54.5, 54.9), asOf: new Date().toISOString(), routeId: '4', reverse: false, along: 0, stops: [], speed: 3, closed: null, setAt: new Date().toISOString() }
  answer = { status: 201, body: { routeId: '9' } }
  suggestion = { status: 200, body: { status: 'none', reason: 'no_way', blockers: [] } }
  calls = []
  const json = (status: number, body: unknown) => (status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    if (path === '/api/v1/session') return json(200, { user: { username: 'skipper' }, suggestRoutes })
    if (path === '/api/v1/boats') return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null, status: { state: 'sailing', lastSeenAt: null, lastRecordAt: null }, ...NO_DETAILS, details: { ...NO_DETAILS.details, draft } }] })
    if (path.endsWith('/destination/places')) return json(200, { places, speed: 3, ownSpeed })
    if (path.endsWith('/destination')) return method === 'POST' ? json(answer.status, answer.body) : json(204, null)
    if (path.endsWith('/dashboard')) return json(200, { latest: position && { ts: new Date().toISOString(), position, values: {} }, destination, mooring })
    if (path.endsWith('/routes/drawn/way')) return json(200, { status: 'ready', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0, stopSeconds: 0, land })
    if (path.endsWith('/routes/drawn/weather')) return level === null ? json(503, { error: 'unavailable', message: 'no' }) : json(200, { rating: rating(level) })
    if (path.endsWith('/destination/weather')) return json(200, { routeId: '4', reverse: false, rating: rating(2) })
    if (path.endsWith('/routes/suggest')) return json(suggestion.status, suggestion.body)
    return json(404, { error: 'not_found', message: 'nothing' })
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function open(search: string) {
  const router = createMemoryRouter([...appRoutes], { initialEntries: [`/boats/1/sail${search}`] })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
const sent = (method: string) => calls.filter((c) => c.method === method && c.path.endsWith('/destination'))
const compared = () => screen.findByRole('table', { name: 'The new destination and the one now' })

describe('Where to? under way', () => {
  function pick(hasDestination = true) {
    const onClose = vi.fn()
    const router = createMemoryRouter([{ path: '/', element: <PlacePicker boatId="1" hasDestination={hasDestination} onClose={onClose} /> }, { path: '/boats/1/sail', element: <p>compare</p> }])
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    return { onClose, router }
  }

  it('one list of places, each once, without distances; choosing one compares and sets nothing', async () => {
    const { router } = pick()
    const options = within(await screen.findByRole('listbox')).getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[0]).toHaveTextContent(/Marstal.*Current/)
    expect(options[1]).toHaveTextContent(/Kiel.*home harbour/)
    expect(screen.getByRole('listbox')).not.toHaveTextContent(/\d\snm/)
    await userEvent.type(screen.getByRole('combobox'), 'faab{Enter}')
    expect(router.state.location).toMatchObject({ pathname: '/boats/1/sail', search: '?to=55.100000,10.200000' })
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  })

  it('the one sailed to now only closes; a place nobody knows is picked on the map', async () => {
    const { router, onClose } = pick()
    await userEvent.type(await screen.findByRole('combobox'), 'nowhere')
    expect(screen.getByText('None of the places you know. Pick it on the map.')).toBeInTheDocument()
    await userEvent.clear(screen.getByRole('combobox'))
    await userEvent.click(screen.getByRole('option', { name: /Marstal/ }))
    expect(onClose).toHaveBeenCalled()
    await userEvent.click(screen.getByRole('link', { name: 'Pick on the map' }))
    expect(router.state.location).toMatchObject({ pathname: '/boats/1/sail', search: '' })
  })

  it('removes the destination; without one there is nothing to remove', async () => {
    const { onClose } = pick()
    await userEvent.click(await screen.findByRole('button', { name: 'Remove destination' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(sent('DELETE')).toHaveLength(1)
    cleanup()
    pick(false)
    await screen.findByRole('listbox')
    expect(screen.queryByRole('button', { name: 'Remove destination' })).toBeNull()
  })
})

describe('comparing another destination', () => {
  it('a saved route leads there: drawn as it is, and made the destination without a new one', async () => {
    suggestRoutes = true
    const router = open('?to=54.3,10.2')
    const table = await compared()
    expect(map.props!.edit!.points).toHaveLength(3)
    await waitFor(() => expect(within(table).getAllByRole('row')[0]).toHaveTextContent(/^Kiel12\.0 nmETA /))
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent(/^Now: Marstal24\.0 nmETA /)
    await userEvent.click(screen.getByRole('button', { name: 'Sail to Kiel' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1'))
    expect(sent('PUT')[0]!.body).toEqual({ routeId: '4', reverse: true })
    expect(sent('POST')).toHaveLength(0)
    expect(calls.some((c) => c.path.endsWith('/routes/suggest'))).toBe(false)
  })

  it('how demanding each way is, once the new one is settled; without a forecast only the rest', async () => {
    open('?to=54.3,10.2')
    const rows = within(await compared()).getAllByRole('row')
    await waitFor(() => expect(rows[0]).toHaveTextContent(/Level 3Sustained$/))
    await waitFor(() => expect(rows[1]).toHaveTextContent(/Level 2Light$/))
    expect(calls.filter((c) => c.path.endsWith('/drawn/weather')).map((c) => c.body)).toEqual([{ coordinates: kiel.route!.line.coordinates }])
    cleanup()
    level = null
    open('?to=54.3,10.2')
    const again = within(await compared()).getAllByRole('row')
    await waitFor(() => expect(again[1]).toHaveTextContent('Level 2'))
    await waitFor(() => expect(again[0]).toHaveTextContent(/ETA/))
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/drawn/weather'))).toHaveLength(2))
    expect(again[0]).not.toHaveTextContent('Level')
  })

  it('changed by hand it becomes a route of its own; leaving asks first', async () => {
    const router = open('?to=54.3,10.2')
    await compared()
    act(() => map.props!.edit!.onMove(1, [10.25, 54.4]))
    await userEvent.click(document.querySelector('.back-link')!)
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Keep editing/ }))
    expect(router.state.location.pathname).toBe('/boats/1/sail')
    await userEvent.click(screen.getByRole('button', { name: 'Sail to Kiel' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1'))
    expect(sent('POST')[0]!.body).toMatchObject({ keep: false, coordinates: [[10.2, 54.5], [10.25, 54.4], [10.2, 54.3]] })
  })

  it('no route leads there: the way is looked for first, and the button waits for it', async () => {
    suggestRoutes = true
    suggestion = { status: 202, body: { status: 'pending' } }
    open('?to=55.1,10.2')
    const table = await compared()
    const button = screen.getByRole('button', { name: 'Sail to Faaborg' })
    expect(button).toBeDisabled()
    expect(within(table).getAllByRole('row')[0]).toHaveTextContent(/^Faaborg$/) // nothing said of the straight line
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/routes/suggest'))).toBe(true), { timeout: 4000 })
    expect(button).toBeDisabled()
  })

  it('without suggested routes the straight line, to be changed by hand; an unknown speed says "about"', async () => {
    ownSpeed = false
    open('?to=55.1,10.2')
    const row = within(await compared()).getAllByRole('row')[0]!
    await waitFor(() => expect(row).toHaveTextContent(/^Faaborg36\.0 nmETA about /))
    expect(screen.getByRole('button', { name: 'Sail to Faaborg' })).toBeEnabled()
  })

  it('a straight line over land: how far it is, but no arrival and no level, and the button steps back', async () => {
    land = [{ id: 'l1', position: { latitude: 54.8, longitude: 10.2 }, distance: 18 * NM, length: 5 * NM, line: line(54.75, 54.85) }]
    open('?to=55.1,10.2')
    const row = within(await compared()).getAllByRole('row')[0]!
    await waitFor(() => expect(row).toHaveTextContent(/^Faaborg36\.0 nmStraight line, over land$/))
    const button = screen.getByRole('button', { name: 'Sail to Faaborg' })
    expect(button).toBeEnabled()
    expect(button).toHaveClass('button-secondary')
    expect(calls.some((c) => c.path.endsWith('/drawn/weather'))).toBe(false)
    cleanup()
    open('?to=54.3,10.2') // a saved route as it is: sailed before, whatever the map says
    const saved = within(await compared()).getAllByRole('row')[0]!
    await waitFor(() => expect(saved).toHaveTextContent(/^Kiel12\.0 nmETA /))
    expect(screen.getByRole('button', { name: 'Sail to Kiel' })).toHaveClass('button-primary')
  })

  it('a place chosen from the list stays where it is when the map is tapped; its point can be dragged', async () => {
    open('?to=55.1,10.2')
    await compared()
    act(() => map.props!.edit!.onAppend([10.4, 54.7]))
    expect(map.props!.edit!.points).toEqual([[10.2, 54.5], [10.2, 55.1]])
    expect(screen.getByText(/^Drag a point to change the way/)).toBeInTheDocument()
    act(() => map.props!.edit!.onMove(1, [10.4, 54.7]))
    expect(map.props!.edit!.points).toEqual([[10.2, 54.5], [10.4, 54.7]])
  })

  it('picked on the map without suggested routes: another tap moves it too, and the way drawn to it stays', async () => {
    open('')
    await compared()
    act(() => map.props!.edit!.onAppend([10.4, 54.7]))
    act(() => map.props!.edit!.onAppend([10.5, 54.8]))
    expect(map.props!.edit!.points).toEqual([[10.2, 54.5], [10.5, 54.8]])
  })

  it('picked on the map: a tap sets it, another one moves it', async () => {
    suggestRoutes = true
    destination = null
    open('')
    const table = await compared()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Set destination')
    expect(within(table).getAllByRole('row')).toHaveLength(1)
    expect(screen.getByText('Tap the map where you want to go.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sail here' })).toBeDisabled()
    act(() => map.props!.edit!.onAppend([10.4, 54.7]))
    act(() => map.props!.edit!.onAppend([10.5, 54.8]))
    expect(map.props!.edit!.points).toEqual([[10.2, 54.5], [10.5, 54.8]])
  })

  it('moored: the next destination, by distance alone, and its route is an ordinary one', async () => {
    mooring = {}
    const router = open('?to=55.1,10.2')
    const rows = within(await compared()).getAllByRole('row')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Next destination')
    await waitFor(() => expect(rows[0]).toHaveTextContent(/^Faaborg36\.0 nm$/))
    expect(rows[1]).toHaveTextContent(/^Now: Marstal24\.0 nm$/)
    await userEvent.click(screen.getByRole('button', { name: 'Sail to Faaborg' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1'))
    expect(sent('POST')[0]!.body).toMatchObject({ keep: true })
    expect(calls.some((c) => c.path.endsWith('/weather'))).toBe(false)
  })

  it('refused: says why and stays', async () => {
    answer = { status: 409, body: { error: 'conflict', message: 'The boat is there.' } }
    const router = open('?to=55.1,10.2')
    await compared()
    await userEvent.click(screen.getByRole('button', { name: 'Sail to Faaborg' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The boat is there.')
    expect(router.state.location.pathname).toBe('/boats/1/sail')
  })

  it('no position, no way', async () => {
    position = null
    open('?to=55.1,10.2')
    expect(await screen.findByText('The boat has not reported its position yet.')).toBeInTheDocument()
  })
})

describe('"Sail here" on the map', () => {
  it('not for where the boat lies', () => {
    const show = (latitude: number) => {
      cleanup()
      render(
        <QueryClientProvider client={createQueryClient()}>
          <PointSummary boatId="1" point={{ latitude, longitude: 10.2 }} from={{ latitude: 54.5, longitude: 10.2 }} onSail={() => {}} onMore={() => {}} onClose={() => {}} />
        </QueryClientProvider>,
      )
      return screen.queryByRole('button', { name: 'Sail here' })
    }
    expect(show(54.501)).toBeNull()
    expect(show(54.51)).not.toBeNull()
  })
})
