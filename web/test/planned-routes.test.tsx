import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnTheWay as OnTheWayData, Place, PlannedRoute, RouteBridge, RouteDepth, RouteHarbour, RoutePreview } from '../src/api/schema.gen.ts'
import { routes as appRoutes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { routeMatches, routeOrigin, routeTitle } from '../src/planned/text.ts'
import { SaveAsRoute } from '../src/planned/SaveAsRoute.tsx'
import type { TrackDetail } from '../src/api/schema.gen.ts'
import { NO_DETAILS } from './boat.ts'

// the map's last props: the route's bridges and locks as markers (0.22)
const map = vi.hoisted(() => ({ props: null as null | { shoals?: Array<{ line: number[][] }> | null; way?: { items: Array<{ id: string; tone: string }>; quiet?: boolean; highlighted?: string | null; opened?: string | null; look?: number; onOpen: (id: string | null) => void } | null; edit?: { suggested?: number; selected?: number | null; points: number[][]; others?: number[][][]; draft?: number[][][]; fitDraft?: boolean; onRemove: (index: number) => void; onAppend: (at: [number, number]) => void; through?: number[]; onThrough?: (index: number) => void; onMove: (index: number, to: [number, number]) => void; onOther?: (index: number) => void } | null } }))
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (props: typeof map.props) => {
    map.props = props
    return <div data-testid="map" />
  },
}))

const de = (name: string): Place => ({ name, country: 'DE' })

function route(id: string, from: Place | null, to: Place | null): PlannedRoute {
  const at = '2026-06-01T10:00:00Z'
  const end = (place: Place, latitude: number) => ({ position: { latitude, longitude: 10.2 }, place, placeEdited: false, home: false })
  return {
    id, creator: 'Navionics Boating App', source: 'file', onBoard: false, lineEditable: true, distance: 18520, start: end(from, 54.35), end: end(to, 54.85),
    pointCount: 2, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.2, 54.85]] }, createdAt: at, updatedAt: at,
  }
}

let history: unknown = { sailings: [], expected: null }
/** The routes the server proposes as destinations from where the boat is. */
let nearby: string[] = []
/** The boat's air height (0.22: bridges are checked against it). */
let airHeight: number | null = null
/** Suggested routes (0.33): switched on, the boat's draft, and the server's answers, the last one again and again. */
let suggestRoutes = false
let draft: number | null = null
let suggestions: Array<{ status: number; body: unknown }> = []
/** What the server says to a changed line; null: it takes it. */
let checkAnswer: { status: number; body: unknown } = { status: 200, body: null }
let changeAnswer: { status: number; body: unknown } | null = null
/** The water at a departure; null: none (404), 'waiting': no answer yet. */
let waterAnswer: object | 'waiting' | null = null

function fakeServer(routes: PlannedRoute[], preview: RoutePreview[] = [], ends: object[] = []) {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
      calls.push({ method, path: p, body })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' }, suggestRoutes })
      if (p === '/api/v1/boats') {
        const details = { ...NO_DETAILS.details, airHeight, draft }
        return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null, status: { state: 'moored', lastSeenAt: null, lastRecordAt: null }, ...NO_DETAILS, details }] })
      }
      if (p.endsWith('/dashboard')) return json(200, { latest: null })
      if (p.endsWith('/sailings')) return json(200, history)
      if (p.endsWith('/destinations')) return json(200, { destinations: nearby.flatMap((routeId) => [{ routeId, reverse: false, ...ends[0] }, { routeId, reverse: true, ...ends[1] }]) })
      if (p.endsWith('/routes/preview')) return json(200, { routes: preview, destination: preview.length === 1 ? { ok: true, problem: null } : { ok: false, problem: 'several_routes' } })
      if (p.endsWith('/routes/suggest')) {
        const answer = suggestions.length > 1 ? suggestions.shift()! : suggestions[0]!
        return json(answer.status, answer.body)
      }
      if (p.endsWith('/routes/drawn/way')) return json(checkAnswer.status, checkAnswer.body ?? { status: 'ready', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0 })
      if (p.endsWith('/routes/drawn')) {
        const drawn = { ...route('8', de('Kiel'), de('Laboe')), source: 'drawn' as const }
        routes.unshift(drawn)
        return json(201, { outcome: 'added', route: drawn })
      }
      if (p.endsWith('/line')) return changeAnswer ? json(changeAnswer.status, changeAnswer.body) : json(200, { ...routes[0], updatedAt: '2026-06-02T10:00:00Z' })
      if (p.endsWith('/water') && waterAnswer) return waterAnswer === 'waiting' ? new Promise<Response>(() => {}) : json(200, waterAnswer)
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

  it('"Save as route" asks first and names a route that already joins the two places, either way (UX review U7)', async () => {
    const calls = fakeServer([route('1', de('Marstal'), de('Kiel')), route('2', de('Kiel'), de('Laboe'))])
    const end = (name: string) => ({ ts: '2026-06-12T07:00:00Z', position: { latitude: 54.3, longitude: 10.1 }, place: de(name), placeEdited: false, home: false, harbour: null })
    const track = { id: '7', ended: true, start: end('Kiel'), end: end('Marstal') } as unknown as TrackDetail
    const router = createMemoryRouter([{ path: '*', element: <SaveAsRoute boatId="1" track={track} /> }])
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save as route' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Save this track as a route?' }))
    expect(dialog.getByText(/from Kiel to Marstal/)).toBeInTheDocument()
    expect((await dialog.findAllByRole('link')).map((l) => l.textContent)).toEqual(['Marstal ↔ Kiel'])
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('lists the routes and filters them while typing', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal')), route('2', de('Laboe'), de('Eckernförde'))])
    const user = userEvent.setup()
    open('/boats/1/routes')
    expect(await screen.findByRole('link', { name: /Kiel ↔ Marstal/ })).toHaveAttribute('href', '/boats/1/routes/1')
    expect(screen.getByRole('link', { name: 'Export' })).toHaveAttribute('href', '/api/v1/boats/1/routes/export')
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
    expect(screen.queryByRole('link', { name: 'Export' })).toBeNull() // nothing to export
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
    expect(document.body.textContent).toMatch(/10\.0 nm · 1 h/) // each with its distance
    expect(screen.getByRole('link', { name: 'Export as GPX' })).toHaveAttribute('href', '/api/v1/boats/1/routes/1/export')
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

describe('bridges and locks along a route (0.22)', () => {
  const at = (latitude: number) => ({ latitude, longitude: 5.33 })
  const bridge = (id: string, name: string | null, distance: number, more: Partial<RouteBridge>): RouteBridge => ({
    id, name, mappedName: name, position: at(53 + distance / 1e5), distance, osmId: 100 + Number(id), osmType: 'node', category: null, opens: null,
    clearance: null, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, phone: null, openingAside: null, closure: null, verdict: 'unknown', ...more,
  })
  const harbour = (id: string, name: string | null, category: string, end: RouteHarbour['end'], distance: number): RouteHarbour => ({
    id, name, category, end, position: at(53 + distance / 1e5), distance, osmId: 200 + Number(id), osmType: 'way',
  })
  const way = (): OnTheWayData => ({
    status: 'ready',
    tooLow: 1,
    borders: [],
    bridges: [
      bridge('1', 'Kornwerderzand, brug in de A-7', 12_800, { category: 'opening', opens: true, clearance: 5.15, width: 15.74, vhf: '18', verdict: 'mustOpen' }),
      bridge('3', 'Molenbrug', 40_000, { category: 'fixed', opens: false, clearance: 1.65, verdict: 'tooLow', note: 'geen doorvaart' }),
    ],
    locks: [{ id: '2', name: 'Grote Lorentzsluis', mappedName: 'Grote Lorentzsluis', position: at(53.2), distance: 13_300, phone: null, vhf: null, note: null, unused: false, open: false, closure: null }],
    harbours: [harbour('5', null, 'fishing', 'end', 60_000), harbour('4', 'Noorderhaven', 'marina', 'start', 0)],
    removed: [],
  })
  const withWay = (onTheWay: OnTheWayData) => ({ ...route('1', de('Harlingen'), de('Lemmer')), onTheWay, tooLow: onTheWay.tooLow })

  afterEach(() => {
    airHeight = null
    map.props = null
  })

  it('a fixed bridge too low: a warning above the tabs; the tab lists them in route order; a row raises its marker', async () => {
    airHeight = 14
    fakeServer([withWay(way())])
    const user = userEvent.setup()
    const router = open('/boats/1/routes/1')
    expect(await screen.findByRole('alert')).toHaveTextContent('1 fixed bridge on this route is lower than the boat’s air height.')
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Weather', 'On the way', 'History'])
    // markers on every tab, quieter on the Weather tab; red and amber by verdict
    expect(map.props?.way).toMatchObject({ quiet: true, items: [{ id: '4', icon: 'anchor', marker: false, pin: 'start' }, { id: '1', tone: 'open', marker: true }, { id: '2', tone: 'plain' }, { id: '3', tone: 'alert' }, { id: '5', marker: false, pin: 'end' }] })

    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(router.state.location.search).toBe('?tab=way')
    // no summary line: the rows say it; a bridge that must open has a badge on its icon instead of the words
    expect(document.querySelector('.way-summary')).toBeNull()
    const rows = screen.getAllByRole('listitem').filter((li) => li.closest('.way-list'))
    // the start harbour first, the end harbour last
    expect(rows.map((r) => r.textContent)).toEqual([
      'NoorderhavenMarina · start',
      'Must openKornwerderzand, brug in de A-75.15 m closed · VHF 18Opening bridge · Width 15.74 m6.9 nm',
      'Grote LorentzsluisLock7.2 nm',
      'MolenbrugToo low: 1.65 m, fixedFixed bridgegeen doorvaart21.6 nm',
      'HarbourFishing harbour · destination32.4 nm',
    ])
    expect(map.props?.way?.quiet).toBe(false)
    await user.hover(within(rows[3]!).getAllByRole('button')[0]!)
    expect(map.props?.way?.highlighted).toBe('3')
    await user.click(within(rows[3]!).getAllByRole('button')[0]!)
    expect(map.props?.way).toMatchObject({ opened: '3', look: 1 })
    // the same row again zooms in again; its marker doesn't
    await user.click(within(rows[3]!).getAllByRole('button')[0]!)
    expect(map.props?.way).toMatchObject({ opened: '3', look: 2 })
    act(() => map.props!.way!.onOpen('1'))
    expect(map.props?.way).toMatchObject({ opened: '1', look: 2 })
    // said once under the list, not in every pop-up
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getAllByText(/Not for navigation: check the chart and the almanac\./)).toHaveLength(1)
  })

  it('while the server looks: says so; without an air height: the clearance only, and no warning', async () => {
    fakeServer([withWay({ status: 'pending', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0 })])
    open('/boats/1/routes/1?tab=way')
    expect(await screen.findByText('Looking for bridges and locks along this route…')).toBeInTheDocument()
    vi.unstubAllGlobals()

    const unchecked = way()
    unchecked.tooLow = 0
    unchecked.bridges = unchecked.bridges.map((b) => ({ ...b, verdict: 'unknown' }))
    fakeServer([withWay(unchecked)])
    document.body.innerHTML = ''
    open('/boats/1/routes/1?tab=way')
    expect(await screen.findByText('Without the air height, clearances are not checked.')).toBeInTheDocument()
    expect(screen.getByText('Clearance 1.65 m')).toBeInTheDocument()
    expect(screen.getByText('Clearance 5.15 m closed · VHF 18')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('switched off on the server: no tab, no markers; the routes list marks a route with a bridge too low', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    open('/boats/1/routes/1?tab=way')
    expect(await screen.findByRole('tab', { name: 'Weather', selected: true })).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Weather', 'History'])
    expect(map.props?.way).toBeNull()
    vi.unstubAllGlobals()

    document.body.innerHTML = ''
    fakeServer([withWay(way()), { ...route('2', de('Kiel'), de('Marstal')), tooLow: 0 }])
    open('/boats/1/routes')
    expect(await screen.findByRole('img', { name: '1 fixed bridge on this route is lower than the boat’s air height.' })).toBeInTheDocument()
    expect(screen.getAllByTitle(/lower than the boat’s air height/)).toHaveLength(1) // the other route has none
  })
})

describe('the destination among a route\'s buttons', () => {
  afterEach(() => void (nearby = []))
  const proposal = (place: string) => ({ place: de(place), home: false, distance: null, current: false })

  it('one icon that opens the ends by name; nothing is set before one is chosen', async () => {
    nearby = ['1']
    const calls = fakeServer([route('1', de('Kiel'), de('Marstal'))], [], [proposal('Marstal'), proposal('Kiel')])
    open('/boats/1/routes/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Set destination' }))
    const menu = screen.getByRole('group', { name: 'Destination' })
    expect(within(menu).getAllByRole('button').map((b) => b.textContent)).toEqual(['Sail to Marstal', 'Sail to Kiel'])
    const sets = () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/destination'))
    expect(sets()).toHaveLength(0)
    fireEvent.click(within(menu).getByRole('button', { name: 'Sail to Kiel' }))
    await waitFor(() => expect(sets().map((c) => c.body)).toEqual([{ routeId: '1', reverse: true }]))
  })

  it('away from the route it says why there is nothing to choose; Escape closes it', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    open('/boats/1/routes/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Set destination' }))
    expect(screen.getByText('It can be the destination once the boat is near it.')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Destination' })).toBeNull()
  })
})

describe('a new route from where one ends (owner, 2027-01-01)', () => {
  const points = () => map.props!.edit!.points
  it('the destination is its first point; Cancel goes back without asking', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    const router = open('/boats/1/routes/1')
    fireEvent.click(await screen.findByRole('link', { name: 'New route from Marstal' }))
    await screen.findByRole('heading', { name: 'Create a route' })
    expect(points()).toEqual([[10.2, 54.85]])
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Kiel ↔ Marstal' })).toHaveAttribute('href', '/boats/1/routes/1')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/routes/1'))
  })

  it('saved as a route of its own', async () => {
    const calls = fakeServer([route('1', de('Kiel'), de('Marstal'))])
    const router = open('/boats/1/routes/new?from=1')
    await screen.findByRole('heading', { name: 'Create a route' })
    act(() => map.props!.edit!.onAppend([10.5, 54.9]))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/routes/8'))
    expect(calls.find((c) => c.path.endsWith('/routes/drawn'))!.body).toEqual({ coordinates: [[10.2, 54.85], [10.5, 54.9]], through: [] })
  })

  it('looked at the other way round, from the other end; a route that is gone says so', async () => {
    fakeServer([route('1', de('Kiel'), de('Marstal'))])
    open('/boats/1/routes/1?reverse=1')
    fireEvent.click(await screen.findByRole('link', { name: 'New route from Kiel' }))
    await screen.findByRole('heading', { name: 'Create a route' })
    expect(points()).toEqual([[10.2, 54.35]])
    cleanup()
    open('/boats/1/routes/new?from=77')
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument()
  })
})

describe('changing a route on the map', () => {
  afterEach(() => {
    changeAnswer = null
    checkAnswer = { status: 200, body: null }
  })
  const three = (): PlannedRoute => ({ ...route('1', de('Kiel'), de('Marstal')), pointCount: 3, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.3, 54.6], [10.2, 54.85]] } })
  const edit = async (r: PlannedRoute) => {
    const calls = fakeServer([r])
    const router = open('/boats/1/routes/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit route' }))
    expect(await screen.findByRole('heading', { name: 'Edit Kiel ↔ Marstal' })).toBeInTheDocument()
    return { calls, router }
  }
  // the bin is on the map
  const removeSecond = () => act(() => map.props!.edit!.onRemove(1))
  const button = (name: string) => screen.getByRole('button', { name })

  it('lists the points for the keyboard; saves what was changed, from the version it was drawn from', async () => {
    const { calls, router } = await edit(three())
    expect(within(screen.getByRole('list', { name: 'Points' })).getAllByRole('listitem')).toHaveLength(3)
    expect(button('Save')).toBeDisabled()
    removeSecond()
    fireEvent.click(button('Undo'))
    expect(button('Save')).toBeDisabled() // as it was
    fireEvent.click(button('Redo'))
    fireEvent.click(button('Save'))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(calls.find((c) => c.path.endsWith('/routes/1/line'))).toMatchObject({ method: 'PUT', body: { coordinates: [[10.2, 54.35], [10.2, 54.85]], updatedAt: '2026-06-01T10:00:00Z' } })
  })

  it('the too shallow stretch of the line before is gone once the new one is saved (owner, 2026-12-30)', async () => {
    const old: RouteDepth = { id: 'depth:1', kind: 'shallow', distance: 1852, length: 200, depth: 1.5, usual: 1.7, position: { latitude: 54.4, longitude: 10.2 }, line: [[10.2, 54.4], [10.2, 54.402]] }
    const withDepths = (stretches: RouteDepth[]): PlannedRoute => ({ ...three(), onTheWay: { status: 'ready', bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0, depths: { status: 'ready', noDepth: 0, tooShallow: stretches.length * 200, stretches } } })
    // the new line has a mark too, elsewhere: only then the page looks at the water at the departure
    const fresh: RouteDepth = { ...old, id: 'depth:2', kind: 'tight', position: { latitude: 54.7, longitude: 10.2 }, line: [[10.2, 54.7], [10.2, 54.702]] }
    waterAnswer = {
      status: 'ready', reverse: false, speed: 2.5, current: false, from: '2026-06-01T10:00:00Z', to: '2026-06-08T10:00:00Z', always: null, decides: null, atBest: null, windUntil: null, windows: [],
      passing: { stretches: [old], tooShallow: 200 },
    }
    try {
      const routes = [withDepths([old])]
      fakeServer(routes)
      open('/boats/1/routes/1?tab=way')
      expect(await screen.findByText('Too shallow')).toBeInTheDocument()
      await waitFor(() => expect(map.props!.shoals).toMatchObject([{ line: old.line }]))
      await new Promise((resolve) => setTimeout(resolve, 50)) // the water at the departure is in
      fireEvent.click(button('Edit route'))
      expect(await screen.findByRole('list', { name: 'Points' })).toBeInTheDocument()
      routes[0] = withDepths([fresh]) // the new line, as the server has it from now on
      waterAnswer = 'waiting' // the new line's water takes its time: the old one's must not stand in for it
      removeSecond()
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.click(await screen.findByRole('tab', { name: /On the way/ }))
      await waitFor(() => expect(map.props!.edit).toBeNull())
      expect(map.props!.shoals).toMatchObject([{ line: fresh.line }])
      expect(screen.queryByText('Too shallow')).toBeNull()
    } finally {
      waterAnswer = null
    }
  })

  it('a route stored on board can only be saved as a new one, and the page says why', async () => {
    const { calls, router } = await edit({ ...three(), onBoard: true, lineEditable: false })
    expect(screen.getByText(/stored in another app on board/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    removeSecond()
    fireEvent.click(button('Save as new route'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/1/routes/8'))
    expect(calls.find((c) => c.path.endsWith('/routes/drawn'))).toMatchObject({ body: { copyOf: '1' } })
  })

  it('says so when the route was changed elsewhere meanwhile; the drawing stays', async () => {
    changeAnswer = { status: 409, body: { error: 'changed', message: 'x' } }
    await edit(three())
    removeSecond()
    fireEvent.click(button('Save'))
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere meanwhile')
    expect(map.props!.edit!.points).toHaveLength(2)
    expect(button('Save as new route')).toBeEnabled()
  })

  it('leaving asks only when something was drawn', async () => {
    const { router } = await edit(three())
    fireEvent.click(button('Cancel'))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit route' }))
    await screen.findByRole('list', { name: 'Points' })
    removeSecond()
    fireEvent.click(button('Cancel'))
    const dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' })
    expect(router.state.location.search).toBe('?edit=1')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard', hidden: true }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  const at = { latitude: 54.5, longitude: 10.2 }
  const low: RouteBridge = { id: 'bridge:1', name: 'Low bridge', mappedName: 'Low bridge', position: at, distance: 1852, osmId: 1, osmType: 'way', category: 'fixed', opens: false, clearance: 3, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, phone: null, openingAside: null, closure: null, verdict: 'tooLow' }
  const passes: OnTheWayData = {
    status: 'ready', bridges: [low], locks: [{ id: 'lock:1', name: 'Big lock', mappedName: 'Big lock', position: at, distance: 3704, phone: null, vhf: null, note: null, unused: false, open: false, closure: null }], removed: [], tooLow: 1,
    harbours: [
      { id: 'harbour:1', name: 'Kiel', category: 'marina', end: 'start', position: at, distance: 0, osmId: 2, osmType: 'way' },
      { id: 'harbour:2', name: 'Marstal', category: 'marina', end: 'end', position: at, distance: 55_000, osmId: 3, osmType: 'way' },
    ],
    borders: [{ id: 'border:1', from: 'DE', to: 'DK', position: at, distance: 9260 }],
  }

  it('shows the bridges, locks, borders and end harbours of the line as drawn (owner, 2026-12-25); a row opens it on the map', async () => {
    checkAnswer = { status: 200, body: passes }
    const { calls } = await edit(three())
    const list = await screen.findByRole('region', { name: 'On the way' })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Kiel', 'Low bridge', 'Big lock', 'Denmark', 'Marstal'].map((name) => expect.stringContaining(name)))
    expect(screen.getByRole('alert')).toHaveTextContent('1 fixed bridge on this route is lower')
    fireEvent.click(within(list).getByRole('button', { name: /Low bridge/ }))
    expect(map.props!.way).toMatchObject({ opened: 'bridge:1' })
    expect(map.props!.way!.items.filter((i) => !i.id.startsWith('harbour')).map((i) => i.tone)).toEqual(['alert', 'plain', 'plain'])
    // a changed line is checked again, after a moment
    removeSecond()
    const checks = () => calls.filter((c) => c.path.endsWith('/drawn/way'))
    expect(checks()).toHaveLength(1)
    await waitFor(() => expect(checks()).toHaveLength(2), { timeout: 3000 })
    expect(checks()[1]!.body).toEqual({ coordinates: [[10.2, 54.35], [10.2, 54.85]] })
  })

  it('says nothing where there is nothing on the way, but does when it could not be checked', async () => {
    const { calls } = await edit(three())
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/drawn/way'))).toBe(true))
    expect(screen.queryByRole('region', { name: 'On the way' })).toBeNull()
    expect(screen.queryByText(/bridges/i)).toBeNull()
    checkAnswer = { status: 429, body: { error: 'rate_limited', message: 'x' } }
    removeSecond()
    expect(await screen.findByText(/could not be checked/, {}, { timeout: 5000 })).toBeInTheDocument()
    checkAnswer = { status: 200, body: passes }
    fireEvent.click(button('Try again'))
    expect(await screen.findByRole('region', { name: 'On the way' })).toBeInTheDocument()
  })
})

describe('suggested routes (0.33)', () => {
  afterEach(() => {
    suggestRoutes = false
    draft = null
    suggestions = []
    localStorage.clear()
  })
  const depths = (tooShallow: number) => ({ status: 'ready', stretches: [], noDepth: 0, tooShallow })
  const recommended = { kind: 'recommended', coordinates: [[10.2, 54.35], [10.4, 54.5], [10.2, 54.85]], distance: 85_192, seconds: 34_000, closures: [], clearOfRocks: 100, prohibited: false, passes: { canals: 0, locks: [], bridges: [] }, depths: depths(0) }
  const shortest = { kind: 'shortest', coordinates: [[10.2, 54.35], [10.1, 54.6], [10.2, 54.85]], distance: 53_152, seconds: 21_000, closures: [], clearOfRocks: 100, prohibited: false, passes: { canals: 0, locks: [], bridges: [] }, depths: depths(5371) }
  const answer = (over: object = {}) => ({ status: 200, body: { status: 'ok', draft: 1.9, airHeight: 17, progress: null, blockers: [], detour: null, routes: [recommended], moved: { start: 0, end: 0 }, ...over } })
  const draw = async (answers: typeof suggestions, on = true) => {
    suggestRoutes = on
    suggestions = answers
    const calls = fakeServer([])
    open('/boats/1/routes/new')
    await screen.findByRole('heading', { name: 'Create a route' })
    if (on) fireEvent.click(screen.getByRole('button', { name: 'Automatic' }))
    act(() => map.props!.edit!.onAppend([10.2, 54.35]))
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
    if (on && draft !== null) expect(screen.getByText('Now tap the map where the route ends.')).toBeInTheDocument()
    act(() => map.props!.edit!.onAppend([10.2, 54.85]))
    return calls
  }
  /** Again, after the first one that came by itself. */
  const suggest = async () => fireEvent.click(await screen.findByRole('button', { name: 'Suggest a route' }))
  const points = () => map.props!.edit!.points

  it('one route goes into the drawing, all of it in view; one undo brings the two points back', async () => {
    draft = 1.9
    const calls = await draw([answer({ status: 'pending', routes: [] }), answer()])
    expect(map.props!.edit!.suggested).toBe(0)
    expect(await screen.findByText(/Looking for a way/, { selector: '.editor-working' })).toBeInTheDocument()
    expect(screen.getByText(/Looking for a way/, { selector: '.map-working-words span' })).toBeInTheDocument()
    await waitFor(() => expect(points()).toEqual(recommended.coordinates), { timeout: 3000 })
    expect(calls.filter((c) => c.path.endsWith('/suggest')).map((c) => c.body)).toEqual(Array(2).fill({ from: { longitude: 10.2, latitude: 54.35 }, to: { longitude: 10.2, latitude: 54.85 } }))
    expect(map.props!.edit!.suggested).toBe(1)
    expect(map.props!.edit!.others).toEqual([])
    // the one general word about suggestions (owner, 2027-01-02)
    expect(screen.getByText(/Created automatically and may be wrong/)).toBeInTheDocument()
    expect(screen.queryByText(/falls dry/)).toBeNull()
    expect(screen.queryByText(/Suggested for|Details/)).toBeNull()
    expect(screen.queryByRole('group', { name: 'Suggested routes' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Suggest a route' })).toBeEnabled()
    // taken back: not asked again by itself
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(points()).toHaveLength(2)
  })

  it('says that part of it falls dry where only the tide makes it passable (owner, 2027-01-02)', async () => {
    draft = 1.9
    const dry = { id: 'tide:1', kind: 'tide', distance: 9000, length: 800, depth: -0.4, usual: 0.2, tide: 2.3, position: { latitude: 54.5, longitude: 10.4 }, line: [[10.4, 54.5], [10.39, 54.51]] }
    await draw([answer({ routes: [{ ...recommended, depths: { ...depths(0), stretches: [dry], tide: 2.3 } }] })])
    expect(await screen.findByText(/Part of it falls dry at the lowest tide/, {}, { timeout: 3000 })).toBeInTheDocument()
  })

  it('a long passage: the step in words, the seconds, and the boat as far as parts are done (owner, 2026-12-31)', async () => {
    draft = 1.9
    const at = (step: string, done: number, of: number, place: string | null = null) => answer({ status: 'pending', routes: [], progress: { step, done, of, place } })
    await draw([at('plan', 0, 1), at('parts', 2, 4, 'Baltic Sea'), at('smoothing', 0, 3), answer()])
    const says = (words: string) => screen.findByText(words, { selector: '.editor-working[role=status]' }, { timeout: 3000 })
    await says('Finding the rough way…')
    await says('Crossing the Baltic Sea…')
    expect(screen.getByText('Crossing the Baltic Sea…', { selector: '.map-working-words span' })).toBeInTheDocument()
    expect(document.querySelectorAll('.passage-mark')).toHaveLength(3)
    expect(document.querySelectorAll('.passage-mark[data-done]')).toHaveLength(2)
    // the time so far goes on over the steps, and is not read aloud
    await waitFor(() => expect(document.querySelector('.map-working .working-time')).toHaveTextContent(/^0:0[1-3]$/), { timeout: 2000 })
    expect(document.querySelector('.editor-suggesting .working-time')).toHaveAttribute('aria-hidden', 'true')
    await says('Smoothing the line…')
    await waitFor(() => expect(points()).toEqual(recommended.coordinates), { timeout: 3000 })
    expect(document.querySelector('.map-working')).toBeNull()
  })

  it('the way so far on the map while a long passage is worked out: a draft only, gone when stopped or done (owner, 2026-12-31)', async () => {
    draft = 1.9
    const at = (step: string, line: number[][] | null) => answer({ status: 'pending', routes: [], progress: { step, done: 0, of: 2, place: null, line } })
    const rough = [[10.25, 54.36], [10.5, 54.6], [10.2, 54.8]]
    const better = [[10.2, 54.35], [10.45, 54.6], [10.2, 54.8]]
    const shown = () => map.props!.edit!.draft
    await draw([at('plan', null), at('parts', rough), at('parts', better), answer()])
    await screen.findByText('Finding the rough way…', { selector: '.editor-working' })
    expect(shown()).toEqual([])
    expect(screen.queryByText('Rough way, still being worked out')).toBeNull()
    await waitFor(() => expect(shown()).toEqual([rough]), { timeout: 3000 })
    expect(screen.getByText('Rough way, still being worked out')).toBeInTheDocument()
    expect(map.props!.edit!.fitDraft).toBe(true)
    // the drawing itself is as it was: nothing to save or undo
    expect(points()).toHaveLength(2)
    await waitFor(() => expect(shown()).toEqual([better]), { timeout: 3000 })
    await waitFor(() => expect(points()).toEqual(recommended.coordinates), { timeout: 3000 })
    expect(shown()).toEqual([])
    cleanup()
    await draw([at('parts', rough)])
    await waitFor(() => expect(shown()).toEqual([rough]), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(shown()).toEqual([]))
    expect(points()).toHaveLength(2)
  })

  it('one search too: its first line is on the map while it goes on (owner, 2026-12-31)', async () => {
    draft = 1.9
    const first = [[10.2, 54.35], [10.4, 54.6], [10.2, 54.85]]
    await draw([answer({ status: 'pending', routes: [], progress: { step: 'search', done: 0, of: 1, place: null, line: first } }), answer()])
    await waitFor(() => expect(map.props!.edit!.draft).toEqual([first]), { timeout: 3000 })
    expect(screen.getByText('Rough way, still being worked out')).toBeInTheDocument()
    expect(screen.getByText('Looking for a way…', { selector: '.editor-working' })).toBeInTheDocument()
    expect(document.querySelector('.passage-boat-across')).not.toBeNull()
    expect(points()).toHaveLength(2)
    await waitFor(() => expect(points()).toEqual(recommended.coordinates), { timeout: 3000 })
    expect(map.props!.edit!.draft).toEqual([])
  })

  const broken = { kind: 'bridge', name: 'Dorpsbrug', clearance: 1.2, closure: { effect: 'noService', from: '2026-02-05T08:00:00Z', until: null } }
  it('a bridge out of service: the way round and the short way with their times, why said once (owner, 2026-12-27)', async () => {
    draft = 1.9
    const passes = (locks: number, bridges: number) => ({ canals: 0, locks: Array(locks).fill({ name: null }), bridges: Array(bridges).fill({ name: null, verdict: 'mustOpen', clearance: 1 }) })
    const round = { ...recommended, kind: 'round', seconds: 56_900, passes: passes(3, 41) }
    const short = { ...shortest, kind: 'short', seconds: 8_900, passes: passes(1, 2), closures: [broken], depths: depths(0) }
    await draw([answer({ routes: [round, short], detour: { longer: 32_040, blockers: [broken] } })])
    const group = await screen.findByRole('group', { name: 'Suggested routes' })
    const [first, second] = within(group).getAllByRole('button')
    expect(first).toHaveTextContent(/^Way round15 h 50 min[\d.]+ nm · 3 locks · 41 bridges$/)
    expect(first).toHaveAttribute('aria-pressed', 'true')
    expect(second).toHaveTextContent(/^Short way2 h 30 min[\d.]+ nm · 1 lock · 2 bridgesDorpsbrug out of service$/)
    expect(screen.getAllByText(/Dorpsbrug/)).toHaveLength(1)
    expect(screen.queryByText(/nm longer/)).toBeNull()
    fireEvent.click(second!)
    expect(points()).toEqual(shortest.coordinates)
  })

  it('a bridge too low for good: one route, its time, and why it is so long; without a way round, what is closed on it', async () => {
    draft = 1.9
    await draw([answer({ detour: { longer: 22_224, blockers: [{ ...broken, clearance: 10.2, closure: null }] } })])
    expect(await screen.findByText(/^12(\.0)? nm longer: Dorpsbrug \(10\.20 m\) is too low$/)).toBeInTheDocument()
    expect(document.querySelector('.editor-totals')).toHaveTextContent(/^[\d.]+ nm · 9 h 30 min$/)
    cleanup()
    await draw([answer({ routes: [{ ...recommended, kind: 'short', closures: [broken] }] })])
    expect(await screen.findByText('Dorpsbrug out of service, no way round found')).toBeInTheDocument()
    cleanup()
    // several: how many, their names are in the list
    await draw([answer({ routes: [{ ...recommended, kind: 'short', closures: [broken, { ...broken, name: 'Molenbrug' }] }] })])
    expect(await screen.findByText('2 bridges out of service, no way round found')).toBeInTheDocument()
  })

  it('what is on the way is looked up for the suggested route only, not for the straight line while it is worked out (owner, 2026-12-25)', async () => {
    draft = 1.9
    const pending = answer({ status: 'pending', routes: [] })
    // longer than a changed line waits for its check
    const calls = await draw([pending, pending, pending, pending, answer()])
    const checks = () => calls.filter((c) => c.path.endsWith('/drawn/way')).map((c) => c.body)
    await waitFor(() => expect(points()).toEqual(recommended.coordinates), { timeout: 4000 })
    expect(checks()).toEqual([])
    await waitFor(() => expect(checks()).toEqual([{ coordinates: recommended.coordinates }]), { timeout: 3000 })
  })

  it('a straight line already checked says nothing more once a route is looked for; stopped, it is checked again', async () => {
    draft = 1.9
    const land = { status: 'ready', bridges: [], locks: [], harbours: [], borders: [{ id: 'border:1', from: 'DE', to: 'DK', position: { latitude: 54.5, longitude: 10.2 }, distance: 9260 }], removed: [], tooLow: 0 }
    checkAnswer = { status: 200, body: land }
    try {
      await draw([answer({ status: 'no_way', routes: [] })])
      expect(await screen.findByRole('region', { name: 'On the way' }, { timeout: 4000 })).toBeInTheDocument()
      suggestions = [answer({ status: 'pending', routes: [] })]
      fireEvent.click(screen.getByRole('button', { name: 'Automatic' }))
      act(() => map.props!.edit!.onMove(1, [10.3, 54.8]))
      await screen.findByText(/Looking for a way/, { selector: '.editor-working' })
      await waitFor(() => expect(screen.queryByRole('region', { name: 'On the way' })).toBeNull())
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
      expect(await screen.findByRole('region', { name: 'On the way' }, { timeout: 4000 })).toBeInTheDocument()
    } finally {
      checkAnswer = { status: 200, body: null }
    }
  })

  it('automatic says that it needs a start and an end, and which is next; a third tap moves the end (owner, 2026-12-25)', async () => {
    draft = 1.9
    suggestRoutes = true
    suggestions = [answer({ status: 'no_way', routes: [] })]
    const calls = fakeServer([])
    open('/boats/1/routes/new')
    fireEvent.click(await screen.findByRole('button', { name: 'Automatic' }))
    const steps = () => within(screen.getByRole('list', { name: 'Start and end' })).getAllByRole('listitem').map((li) => li.dataset.state)
    expect(steps()).toEqual(['next', 'later'])
    act(() => map.props!.edit!.onAppend([10.2, 54.35]))
    expect(steps()).toEqual(['done', 'next'])
    act(() => map.props!.edit!.onAppend([10.2, 54.85]))
    expect(steps()).toEqual(['done', 'done'])
    act(() => map.props!.edit!.onAppend([10.3, 54.8]))
    expect(points()).toEqual([[10.2, 54.35], [10.3, 54.8]])
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/suggest')).map((c) => c.body)).toEqual([{ from: { longitude: 10.2, latitude: 54.35 }, to: { longitude: 10.3, latitude: 54.8 } }]))
  })

  it('automatic also after points were set by hand: from the first to the last, Undo brings them back', async () => {
    draft = 1.9
    suggestRoutes = true
    suggestions = [answer()]
    fakeServer([])
    open('/boats/1/routes/new')
    await screen.findByRole('button', { name: 'Automatic' })
    for (const p of [[10.2, 54.35], [10.3, 54.6], [10.2, 54.85]] as [number, number][]) act(() => map.props!.edit!.onAppend(p))
    fireEvent.click(screen.getByRole('button', { name: 'Automatic' }))
    expect(points()).toEqual([[10.2, 54.35], [10.2, 54.85]])
    await waitFor(() => expect(points()).toEqual(recommended.coordinates))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toHaveLength(3)
  })

  it('calculates a route again from its page: the ends stay, Undo brings the old line back, saved in place (owner, 2026-12-25)', async () => {
    draft = 1.9
    suggestRoutes = true
    suggestions = [answer()]
    const old: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), pointCount: 4, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.3, 54.6], [10.3, 54.7], [10.2, 54.85]] } }
    const calls = fakeServer([old])
    const router = open('/boats/1/routes/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Calculate again' }))
    await waitFor(() => expect(points()).toEqual(recommended.coordinates))
    expect(calls.filter((c) => c.path.endsWith('/suggest')).map((c) => c.body)).toEqual([{ from: { longitude: 10.2, latitude: 54.35 }, to: { longitude: 10.2, latitude: 54.85 } }])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toEqual(old.geometry.coordinates)
    // beside Undo and Redo (owner, 2026-12-25)
    expect(within(screen.getByRole('button', { name: 'Undo' }).parentElement!).getByRole('button', { name: 'Calculate again' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(calls.find((c) => c.path.endsWith('/routes/1/line'))).toMatchObject({ method: 'PUT', body: { coordinates: recommended.coordinates } })
  })

  /** The server's answer for one part: straight from `from` to `to` by way of `by`. */
  const part = (from: number[], by: number[], to: number[], over: object = {}) => answer({ routes: [{ ...recommended, coordinates: [from, by, to] }], ...over })
  const [S, E] = [[10.2, 54.35], [10.2, 54.85]]
  const suggestCalls = (calls: Array<{ path: string; body?: unknown }>) =>
    calls.filter((c) => c.path.endsWith('/suggest')).map((c) => Object.values(c.body as Record<string, { longitude: number; latitude: number }>).map((p) => [p.longitude, p.latitude]))

  it('"Route through here": dragging calculates nothing, the ring only the parts beside the point; saved and calculated again through it (owner, 2026-12-25)', async () => {
    draft = 1.9
    suggestRoutes = true
    const [a, b, V] = [[10.1, 54.5], [10.1, 54.7], [10.3, 54.6]]
    const saved: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), pointCount: 4, geometry: { type: 'LineString', coordinates: [S, [10.2, 54.6], [10.2, 54.7], E] as [number, number][] } }
    // the second part starts where the first one ended: on the nearest water
    const W = [10.31, 54.61]
    suggestions = [part(S, a, W, { moved: { start: 0, end: 1300 } }), part(W, b, E)]
    const calls = fakeServer([saved])
    open('/boats/1/routes/1?edit=1')
    await screen.findByRole('list', { name: 'Points' })
    act(() => map.props!.edit!.onMove(1, V as [number, number]))
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(suggestCalls(calls)).toEqual([])
    expect(points()).toEqual([S, V, [10.2, 54.7], E])
    fireEvent.click(screen.getByRole('button', { name: 'Route through point 2' }))
    await waitFor(() => expect(points()).toEqual([S, a, W, b, E]))
    expect(suggestCalls(calls)).toEqual([[S, V], [W, E]])
    expect(map.props!.edit!.through).toEqual([2])
    expect(map.props!.edit!.suggested).toBe(0) // the map stays
    expect(screen.getByText(/A point to pass was moved 0.70? nm/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Point 3, the route has to pass it' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toEqual([S, V, [10.2, 54.7], E])
    expect(map.props!.edit!.through).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    // the whole route again: both parts
    suggestions = [part(S, V, W), part(W, V, E)]
    fireEvent.click(screen.getByRole('button', { name: 'Calculate again' }))
    await waitFor(() => expect(points()).toEqual([S, V, W, V, E]))
    expect(suggestCalls(calls).slice(2)).toEqual([[S, W], [W, E]])
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/routes/1/line'))).toMatchObject({ body: { through: [W] } }))
  })

  it('an end moved: only the part beside it is worked out again, by itself; Undo lets it be (owner, 2026-12-28)', async () => {
    draft = 1.9
    suggestRoutes = true
    const [P, Q, N, b] = [[10.2, 54.6], [10.2, 54.8], [10.22, 54.85], [10.21, 54.83]]
    const saved: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), pointCount: 4, geometry: { type: 'LineString', coordinates: [S, P, Q, E] as [number, number][] } }
    suggestions = [part(Q, b, N)]
    const calls = fakeServer([saved])
    open('/boats/1/routes/1?edit=1')
    await screen.findByRole('list', { name: 'Points' })
    act(() => map.props!.edit!.onMove(3, N as [number, number]))
    expect(points()).toEqual([S, P, Q, N])
    await waitFor(() => expect(points()).toEqual([S, P, Q, b, N]))
    expect(suggestCalls(calls)).toEqual([[Q, N]])
    expect(map.props!.edit!.selected).toBe(4)
    expect(map.props!.edit!.suggested).toBe(0) // the map stays
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toEqual([S, P, Q, N])
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(suggestCalls(calls)).toHaveLength(1)
    // both ends in one go: one after the other
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    const T = [10.23, 54.35]
    suggestions = [part(Q, b, N), part(T, [10.21, 54.4], P)]
    act(() => map.props!.edit!.onMove(0, T as [number, number]))
    act(() => map.props!.edit!.onMove(3, N as [number, number]))
    await waitFor(() => expect(points()).toEqual([T, [10.21, 54.4], P, Q, b, N]), { timeout: 3000 })
    expect(suggestCalls(calls).slice(1)).toEqual([[Q, N], [T, P]])
  })

  it('the ring keeps the points moved by hand beside it; "Calculate again" goes without them (owner, 2026-12-25)', async () => {
    draft = 1.9
    suggestRoutes = true
    const [M, V] = [[10.25, 54.5], [10.3, 54.7]]
    const saved: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), geometry: { type: 'LineString', coordinates: [S, [10.2, 54.5], [10.2, 54.6], [10.2, 54.7], E] as [number, number][] } }
    const straight = (from: number[], to: number[]) => answer({ routes: [{ ...recommended, coordinates: [from, to] }] })
    suggestions = [straight(S, M), straight(M, V), straight(V, E)]
    const calls = fakeServer([saved])
    open('/boats/1/routes/1?edit=1')
    await screen.findByRole('list', { name: 'Points' })
    act(() => map.props!.edit!.onMove(1, M as [number, number]))
    act(() => map.props!.edit!.onMove(3, V as [number, number]))
    fireEvent.click(screen.getByRole('button', { name: 'Route through point 4' }))
    await waitFor(() => expect(points()).toEqual([S, M, V, E]))
    expect(suggestCalls(calls)).toEqual([[S, M], [M, V], [V, E]])
    expect(map.props!.edit!.through).toEqual([2]) // only the one asked for
    suggestions = [straight(S, V), straight(V, E)]
    fireEvent.click(screen.getByRole('button', { name: 'Calculate again' }))
    await waitFor(() => expect(points()).toEqual([S, V, E]))
  })

  it('no way through a point: the line stays, and it says why; without suggestions there is no ring', async () => {
    draft = 1.9
    suggestRoutes = true
    suggestions = [answer({ status: 'no_way', routes: [] })]
    const saved: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), geometry: { type: 'LineString', coordinates: [S, [10.3, 54.6], E] as [number, number][] } }
    fakeServer([saved])
    open('/boats/1/routes/1?edit=1')
    fireEvent.click(await screen.findByRole('button', { name: 'Route through point 2' }))
    expect(await screen.findByText(/No way by water found/)).toBeInTheDocument()
    expect(points()).toEqual(saved.geometry.coordinates)
    expect(map.props!.edit!.through).toEqual([])
    expect(screen.getByRole('button', { name: 'Calculate again' })).toBeEnabled()
    cleanup()
    suggestRoutes = false
    fakeServer([saved])
    open('/boats/1/routes/1?edit=1')
    await screen.findByRole('list', { name: 'Points' })
    expect(map.props!.edit!.onThrough).toBeUndefined()
    expect(screen.queryByRole('button', { name: /^Route through/ })).toBeNull()
  })

  it('says when the new calculation gives the same line; not offered for a round trip or when switched off', async () => {
    draft = 1.9
    suggestRoutes = true
    suggestions = [answer()]
    const same: PlannedRoute = { ...route('1', de('Kiel'), de('Marstal')), pointCount: 3, geometry: { type: 'LineString', coordinates: recommended.coordinates as [number, number][] } }
    fakeServer([same])
    open('/boats/1/routes/1?edit=1&again=1')
    expect(await screen.findByText(/gives the line the route has already/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    cleanup()
    fakeServer([{ ...same, geometry: { type: 'LineString', coordinates: [[10.2, 54.35], [10.3, 54.6], [10.2, 54.35]] } }])
    open('/boats/1/routes/1?edit=1')
    await screen.findByRole('list', { name: 'Points' })
    expect(screen.queryByRole('button', { name: 'Calculate again' })).toBeNull()
    cleanup()
    suggestRoutes = false
    fakeServer([same])
    open('/boats/1/routes/1')
    await screen.findByRole('button', { name: 'Edit route' })
    expect(screen.queryByRole('button', { name: 'Calculate again' })).toBeNull()
  })

  it('manual or automatic, remembered; manual suggests nothing', async () => {
    draft = 1.9
    const calls = await draw([answer()])
    await waitFor(() => expect(points()).toHaveLength(3))
    expect(screen.queryByRole('list', { name: 'Start and end' })).toBeNull()
    expect(localStorage.getItem('tellwind.newRoute')).toBe('automatic')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    const asked = calls.filter((c) => c.path.endsWith('/suggest')).length
    fireEvent.click(screen.getByRole('button', { name: 'Manual' }))
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(calls.filter((c) => c.path.endsWith('/suggest'))).toHaveLength(asked)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByRole('button', { name: 'Manual' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('two to choose from, in the panel and on the map, still one step to undo; changed by hand the other goes', async () => {
    draft = 1.9
    await draw([answer({ routes: [recommended, shortest] })])
    const choice = within(await screen.findByRole('group', { name: 'Suggested routes' }))
    expect(choice.getAllByRole('button').map((b) => b.textContent)).toEqual([expect.stringMatching(/^Recommended9 h 30 min[\d.]+ nm$/), expect.stringMatching(/^Shortest5 h 50 min[\d.]+ nm · too shallow$/)])
    expect(choice.getByRole('button', { name: /Recommended/ })).toHaveAttribute('aria-pressed', 'true')
    expect(map.props!.edit!.others).toEqual([shortest.coordinates])
    fireEvent.click(choice.getByRole('button', { name: /Shortest/ }))
    expect(points()).toEqual(shortest.coordinates)
    act(() => map.props!.edit!.onOther!(0)) // the grey one on the map
    expect(points()).toEqual(recommended.coordinates)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(points()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    expect(map.props!.edit!.others).toHaveLength(1)
    act(() => map.props!.edit!.onAppend([10.3, 54.9]))
    expect(map.props!.edit!.others).toEqual([])
    expect(screen.queryByRole('group', { name: 'Suggested routes' })).toBeNull()
  })

  it('says what is not as asked: moved ends, too shallow, rocks', async () => {
    draft = 1.9
    await draw([answer({ status: 'shallow', routes: [{ ...recommended, clearOfRocks: null }], moved: { start: 46, end: 2037 } })])
    expect((await screen.findByText(/It crosses water that is too shallow/)).parentElement).toHaveTextContent(/Ends 1.1 nm before your last point.*Rocks could not be checked/)
    expect(screen.queryByText(/^Starts/)).toBeNull()
  })

  it('each card says what is wrong with its route: prohibited, rocks, shallow (sailor review)', async () => {
    draft = 1.9
    await draw([answer({ routes: [{ ...recommended, clearOfRocks: 0, prohibited: true }, shortest] })])
    const cards = within(await screen.findByRole('group', { name: 'Suggested routes' }))
    expect(cards.getByRole('button', { name: /Recommended/ })).toHaveTextContent(/entry prohibited · close to rocks/)
    expect(cards.getByRole('button', { name: /Shortest/ })).toHaveTextContent(/too shallow$/)
    expect(screen.getByText(/no way round it was found/)).toBeInTheDocument()
  })

  const bridge = (name: string | null, verdict: string, clearance: number | null) => ({ name, verdict, clearance })
  const blocker = (kind: 'bridge' | 'lock', name: string, clearance: number | null) => ({ kind, name, clearance })
  const passes = { canals: 48_000, locks: [{ name: 'Nieuwe Meersluis' }], bridges: [bridge('Hefbrug Boskoop', 'mustOpen', 2.5), bridge('Alphensebrug', 'mustOpen', 1.9), bridge('Old Bridge', 'unknown', null)] }

  it('names those of unknown height (0.34)', async () => {
    draft = 1.9
    await draw([answer({ routes: [{ ...recommended, passes }], moved: { start: 230, end: 0 } })])
    expect(await screen.findByText(/Check the height of Old Bridge: it is not on the map/)).toBeInTheDocument()
    // a little off is not worth a word
    expect(screen.queryByText(/^Starts/)).toBeNull()
    expect(screen.queryByText(/bridges are not checked/)).toBeNull()
  })

  it('locks and bridges on the card of each of two; nothing about them on open water (0.34)', async () => {
    draft = 1.9
    await draw([answer({ routes: [recommended, { ...shortest, passes: { ...passes, canals: 300 } }] })])
    const cards = within(await screen.findByRole('group', { name: 'Suggested routes' }))
    expect(cards.getByRole('button', { name: /Shortest/ })).toHaveTextContent(/nm · 1 lock · 2 bridges · 1 bridge of unknown height · too shallow/)
    expect(cards.getByRole('button', { name: /Recommended/ })).not.toHaveTextContent(/lock|bridge/)
  })

  it('says when bridges were not checked: no air height, or nothing could be looked up (0.34)', async () => {
    draft = 1.9
    await draw([answer({ airHeight: null })])
    expect(await screen.findByText(/Without the boat’s air height, bridges are not checked/)).toBeInTheDocument()
    cleanup()
    await draw([answer({ routes: [{ ...recommended, passes: null }] })])
    expect(await screen.findByText(/could not be looked up: it stays on open water/)).toBeInTheDocument()
  })

  it('no way because of a bridge too low: which one (0.34)', async () => {
    draft = 1.9
    await draw([answer({ status: 'no_way', routes: [], blockers: [blocker('bridge', 'Leliesluis, brug', 2.44)] })])
    expect(await screen.findByText(/No way found: Leliesluis, brug \(2.4\d? m\) is too low for the boat \(17.0?0? m high\)/)).toBeInTheDocument()
    expect(screen.queryByText(/No way by water/)).toBeNull()
  })

  it('no way, or it failed: the two points stay', async () => {
    draft = 1.9
    await draw([{ status: 503, body: { error: 'unavailable', message: 'x' } }, answer({ status: 'no_way', routes: [] })])
    expect(await screen.findByText('No route could be suggested now.')).toBeInTheDocument()
    await suggest()
    expect(await screen.findByText(/No way by water found/)).toBeInTheDocument()
    expect(points()).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
  })

  it('can be stopped; the answer of a search for other points is dropped', async () => {
    draft = 1.9
    await draw([answer({ status: 'pending', routes: [] })])
    await screen.findByText(/Looking for a way/, { selector: '.editor-working' })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('button', { name: 'Suggest a route' })).toBeEnabled()
    await suggest()
    suggestions = [answer()]
    act(() => map.props!.edit!.onAppend([10.3, 54.9]))
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(points()).toHaveLength(3)
  })

  it('without a draft a hint, switched off nothing', async () => {
    await draw([])
    expect(screen.getByText(/once the boat’s draft is known/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
  })

  it('switched off on the server: no choice, no button, no hint', async () => {
    draft = 1.9
    await draw([], false)
    expect(screen.queryByRole('group', { name: 'How to create the route' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Suggest a route' })).toBeNull()
    expect(screen.queryByText(/draft is known/)).toBeNull()
  })
})
