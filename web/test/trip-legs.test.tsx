import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TrackDetail, LegEnd, LegState, PlannedRoute, TripDetail, TripLeg } from '../src/api/schema.gen.ts'
import { routes as appRoutes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { legOptions, legTitle, wayPlanned, weatherDue } from '../src/trips/legs.ts'
import { NO_DETAILS } from './boat.ts'

const map = vi.hoisted(() => ({ props: null as null | { ahead?: { line: { coordinates: unknown[] } } | null; focus?: unknown } }))
vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (props: typeof map.props) => {
    map.props = props
    return <div data-testid="map" />
  },
}))

const DAY = 86_400_000
const LAT: Record<string, number> = { Kiel: 54.3, Bagenkop: 54.75, Marstal: 54.85, Svendborg: 55.05, Nyborg: 55.3 }
const end = (name: string): LegEnd => ({ place: { name, country: name === 'Kiel' ? 'DE' : 'DK' }, position: { latitude: LAT[name]!, longitude: 10.5 }, home: false })

function route(id: string, from: string, to: string): PlannedRoute {
  const at = '2026-06-01T10:00:00Z'
  return {
    id, creator: 'Navionics', source: 'file', onBoard: false, lineEditable: true, distance: 18520, start: { ...end(from), placeEdited: false }, end: { ...end(to), placeEdited: false },
    pointCount: 2, geometry: { type: 'LineString', coordinates: [[10.5, LAT[from]!], [10.5, LAT[to]!]] }, createdAt: at, updatedAt: at,
  }
}
const ROUTES = [route('1', 'Kiel', 'Bagenkop'), route('2', 'Marstal', 'Bagenkop'), route('3', 'Svendborg', 'Nyborg'), route('4', 'Marstal', 'Svendborg')]

function leg(routeId: string, reverse: boolean, state: LegState, gap = false, trackIds: string[] = []): TripLeg {
  const r = ROUTES.find((x) => x.id === routeId)!
  const [from, to] = reverse ? [r.end, r.start] : [r.start, r.end]
  return { routeId, reverse, from, to, distance: r.distance, stopSeconds: 0, geometry: r.geometry, gap, state, trackIds, sailedAt: trackIds.length ? '2026-06-02T08:00:00Z' : null }
}

function trip(legs: TripLeg[], start = Date.now() + 100 * DAY, days = 20): TripDetail {
  const sailed = legs.filter((l) => l.state === 'sailed')
  return {
    id: '7', title: 'Summer', description: '', start: new Date(start).toISOString(), end: new Date(start + days * DAY).toISOString(),
    state: start > Date.now() ? 'planned' : start + days * DAY < Date.now() ? 'past' : 'current',
    summary: { trackCount: 0, distance: 0, underwaySeconds: 0, engine: null }, startPlace: null, endPlace: null, shared: false, countries: [], geometry: null,
    plan: legs.length
      ? {
          legs: legs.length, sailed: sailed.length, distance: legs.length * 18520, sailedDistance: sailed.length * 18520, startPlace: legs[0]!.from.place,
          endPlace: legs.at(-1)!.to.place, routeIds: legs.map((l) => l.routeId), geometry: { type: 'MultiLineString', coordinates: legs.map((l) => l.geometry.coordinates) },
        }
      : null,
    legs, tracks: [], shares: [],
  }
}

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

/** Keeps what is saved: legs come back open, the first one next, with their gaps. */
function fakeServer(current: TripDetail, destinations: unknown[] = [], destination: unknown = null) {
  const puts: unknown[] = []
  const paths: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      paths.push(p)
      if (p === '/api/v1/session') return json({ user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json({ boats: [{ id: '1', name: 'Blue Haven', signalkId: null, status: { state: 'moored', lastSeenAt: null, lastRecordAt: null }, ...NO_DETAILS }] })
      if (p.endsWith('/trips/7/legs')) {
        const body = JSON.parse(String(init!.body)) as { legs: Array<{ routeId: string; reverse: boolean }> }
        puts.push(body.legs)
        const legs = body.legs.map((l, i) => leg(l.routeId, l.reverse, i ? 'open' : 'next'))
        legs.forEach((l, i) => (l.gap = i > 0 && legs[i - 1]!.to.place!.name !== l.from.place!.name))
        current = trip(legs, Date.parse(current.start))
        return json(current)
      }
      if (p.endsWith('/trips/7')) return json(current)
      if (p.endsWith('/trips')) return json({ trips: [current] })
      if (p.endsWith('/dashboard')) return json({ destination, course: null })
      if (p.endsWith('/destinations')) return json({ destinations })
      if (p.endsWith('/departures')) {
        const at = (h: number) => new Date(Date.UTC(2027, 5, 5, h)).toISOString()
        return json({
          reverse: true, speed: 2.5, daylightOnly: true, departDaylight: false, enoughWater: false, settledFor: null, withCurrent: false, noneWithCurrent: false, forecastEnd: at(23), source: 'open-meteo', simulated: false,
          departures: [{ depart: at(9), arrive: at(12), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, water: null, mostWater: null, current: null, sailIndex: 0.8, upwind: 0, lightWind: 0, covered: true, rank: null }],
          best: [{ from: at(8), to: at(10), best: at(9) }],
        })
      }
      if (p.endsWith('/sailings')) return json({ sailings: [], expected: null })
      if (p.endsWith('/routes')) return json({ routes: ROUTES })
      const one = ROUTES.find((r) => p.endsWith(`/routes/${r.id}`))
      return one ? json(one) : json({ error: 'not_found', message: 'not found' }, 404)
    }),
  )
  return { puts, paths }
}

function open(path = '/boats/1/trips/7') {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={createMemoryRouter(appRoutes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  )
}
const plan = () => screen.findByRole('region', { name: 'Planned route' })

afterEach(() => vi.unstubAllGlobals())

describe('legs (pure)', () => {
  it('offers each route both ways, those going on from the last leg first', () => {
    const titles = (after: string | null) => legOptions(ROUTES, after ? end(after) : null).map(legTitle)
    expect(titles(null)).toHaveLength(8)
    expect(titles('Bagenkop').slice(0, 3)).toEqual(['Bagenkop → Kiel', 'Bagenkop → Marstal', 'Kiel → Bagenkop'])
  })

  it("the way still planned: the destination's own line stands for the next leg", () => {
    const legs = [leg('1', false, 'sailed'), leg('2', true, 'next'), leg('4', false, 'open')]
    expect(wayPlanned(legs)!.line!.coordinates).toHaveLength(2)
    const destination = { place: null, position: end('Marstal').position, home: false, distance: 1, eta: null, asOf: null, line: { type: 'LineString' as const, coordinates: [[1, 2], [3, 4]] } }
    expect(wayPlanned(legs, destination)!.line!.coordinates).toEqual([[[1, 2], [3, 4]], legs[2]!.geometry.coordinates])
    expect(wayPlanned([], destination)).toBe(destination)
    expect(wayPlanned([leg('1', false, 'sailed'), leg('2', true, 'skipped')])).toBeNull()
  })

  it('weather from a week before the trip until its end', () => {
    const at = (from: number, to: number) => ({ start: new Date(from * DAY).toISOString(), end: new Date(to * DAY).toISOString() })
    expect([weatherDue(at(108, 120), 100 * DAY), weatherDue(at(106, 120), 100 * DAY), weatherDue(at(90, 101), 100 * DAY), weatherDue(at(90, 99), 100 * DAY)]).toEqual([false, true, true, false])
  })
})

describe("a trip's planned route", () => {
  it('from empty: legs added one after the other, in the direction shown', async () => {
    const { puts, paths } = fakeServer(trip([]))
    open()
    await userEvent.click(within(await plan()).getByRole('button', { name: 'Add leg' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add leg' })
    await userEvent.click(await within(dialog).findByRole('button', { name: /^Kiel → Bagenkop/ }))
    expect(await within(dialog).findByText('Added: Kiel → Bagenkop')).toBeInTheDocument()
    const on = await within(dialog).findByRole('region', { name: 'From Bagenkop' })
    await userEvent.click(within(on).getByRole('button', { name: /^Bagenkop → Marstal/ }))
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1]).toEqual([{ routeId: '1', reverse: false }, { routeId: '2', reverse: true }])
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Done' }))
    const region = await plan()
    expect(within(region).getByText(/^2 legs · 20.0 nm/)).toBeInTheDocument()
    expect(map.props!.ahead!.line.coordinates).toHaveLength(2)
    // months ahead: no weather asked
    expect(paths.some((p) => p.endsWith('/departures'))).toBe(false)
  })

  it('a gap says which route is missing, without buttons', async () => {
    fakeServer(trip([leg('2', true, 'next'), leg('3', false, 'open', true)]))
    open()
    const region = await plan()
    expect(within(region).getByText('No route from Marstal to Svendborg yet')).toBeInTheDocument()
    expect(within(region).getAllByRole('button').map((b) => b.textContent)).toEqual(['Add leg', 'Edit order'])
  })

  it('order, direction and removal are saved together', async () => {
    const { puts } = fakeServer(trip([leg('1', false, 'next'), leg('2', true, 'open'), leg('3', false, 'open', true)]))
    open()
    await userEvent.click(within(await plan()).getByRole('button', { name: 'Edit order' }))
    const dialog = screen.getByRole('group', { name: 'Edit the legs' })
    // the same list: numbers, distances and gaps stay
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3)
    expect(within(dialog).getAllByText(/^No route from/).map((x) => x.textContent)).toEqual(['No route from Marstal to Svendborg yet'])
    const down = within(dialog).getByRole('button', { name: 'Move Kiel → Bagenkop down' })
    await userEvent.click(down)
    expect(down).toHaveFocus()
    expect(within(dialog).getAllByText(/^No route from/).map((x) => x.textContent)).toContain('No route from Marstal to Kiel yet')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn Kiel → Bagenkop round' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Svendborg → Nyborg' }))
    expect(puts).toHaveLength(0)
    await userEvent.click(within(await plan()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(puts).toEqual([[{ routeId: '2', reverse: true }, { routeId: '1', reverse: true }]]))
    // in place, no pop-up; the button is back with the focus
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Edit order' })).toHaveFocus()
  })

  it('under way: sailed legs leave the plan, the next one shows its best departure and can become the destination', async () => {
    const legs = [leg('1', false, 'sailed', false, ['11']), leg('2', true, 'next'), leg('4', false, 'open')]
    const proposal = (reverse: boolean, name: string) => ({
      routeId: '2', reverse, creator: null, ...end(name), from: end('Bagenkop'), distance: 18520, current: false, nextLegOf: reverse ? 'Summer' : null,
    })
    fakeServer(trip(legs, Date.now() - 2 * DAY), [proposal(true, 'Marstal'), proposal(false, 'Bagenkop')])
    open()
    const region = await plan()
    const items = within(region).getAllByRole('listitem')
    expect(items.map((x) => x.textContent)).toEqual([expect.stringMatching(/^2Bagenkop → Marstal/), expect.stringMatching(/^3Marstal → Svendborg/)])
    expect(items[0]).toHaveAttribute('aria-current', 'step')
    expect(within(items[0]!).getByRole('link', { name: /Bagenkop → Marstal/ })).toHaveAttribute('href', '/boats/1/routes/2?reverse=1')
    expect(within(region).getByText(/^1 of 3 legs · 10.0 nm of 30.0 nm/)).toBeInTheDocument()
    expect(await within(items[0]!).findByText('Best window')).toBeInTheDocument()
    expect(within(items[0]!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Sail to Marstal'])
    expect(within(items[0]!).getByRole('link', { name: 'Plan departure' })).toHaveAttribute('href', '/boats/1/routes/2?reverse=1&plan=1&depart=2027-06-05T09%3A00%3A00.000Z')
    expect(within(region).getAllByText('Best window')).toHaveLength(1)
    await userEvent.hover(within(items[1]!).getByRole('link'))
    expect(map.props!.focus).toEqual(legs[2]!.geometry)
  })

  it('the leg being sailed: distance and ETA to its end, no best departure; without a destination the button to set it', async () => {
    const legs = [leg('1', false, 'underway'), leg('2', true, 'open')]
    const eta = new Date(Date.now() + 2 * 3_600_000).toISOString()
    fakeServer(trip(legs, Date.now() - 2 * DAY), [], { ...end('Bagenkop'), routeId: '1', reverse: false, distance: 11112, along: 1, eta, asOf: null, line: { type: 'LineString', coordinates: [[1, 2], [3, 4]] }, setAt: eta })
    const { unmount } = open()
    let items = within(await plan()).getAllByRole('listitem')
    expect(items[0]).toHaveAttribute('aria-current', 'step')
    expect(within(items[0]!).getByText('Under way')).toBeInTheDocument()
    expect((await within(items[0]!).findByText('6.0 nm')).closest('p')).toHaveTextContent(/^6.0 nm to go · ETA /)
    expect(screen.queryByText('Best window')).toBeNull()
    // on the map only the way from the boat on, then the legs after it
    expect(map.props!.ahead!.line!.coordinates).toEqual([[[1, 2], [3, 4]], legs[1]!.geometry.coordinates])
    unmount()

    const proposal = { routeId: '1', reverse: false, creator: null, ...end('Bagenkop'), from: end('Kiel'), distance: 11112, current: false, nextLegOf: 'Summer' }
    fakeServer(trip(legs, Date.now() - 2 * DAY), [proposal])
    open()
    items = within(await plan()).getAllByRole('listitem')
    expect(await within(items[0]!).findByRole('button', { name: 'Sail to Bagenkop' })).toBeInTheDocument()
    expect(screen.queryByText(/to go/)).toBeNull()
    expect(map.props!.ahead!.line!.coordinates).toEqual(legs.map((l) => l.geometry.coordinates))
  })

  it('a gap after the last leg sailed is shown, none before; editing leaves the sailed ones alone', async () => {
    const { puts } = fakeServer(trip([leg('1', false, 'sailed', false, ['11']), leg('3', false, 'sailed', true, ['12']), leg('1', false, 'next', true)], Date.now() - 2 * DAY))
    open()
    expect(within(await plan()).getAllByText(/^No route from/).map((x) => x.textContent)).toEqual(['No route from Nyborg to Kiel yet'])
    await userEvent.click(screen.getByRole('button', { name: 'Edit order' }))
    expect(within(screen.getByRole('group', { name: 'Edit the legs' })).getAllByRole('listitem')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Turn Kiel → Bagenkop round' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(puts).toEqual([[{ routeId: '1', reverse: false }, { routeId: '3', reverse: false }, { routeId: '1', reverse: true }]]))
  })

  it('one list in sailing order: tracks in the place of the legs sailed, then the rest; the track under way is told by its leg', async () => {
    const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
    const tracks = [track('11', at(30), at(26), 'Kiel', 'Bagenkop'), { ...track('12', at(2), at(0), 'Bagenkop', 'Marstal'), ended: false }]
    const legs = [leg('1', false, 'sailed', false, ['11']), leg('2', true, 'underway'), leg('4', false, 'open')]
    fakeServer({ ...trip(legs, Date.now() - 2 * DAY), tracks })
    open()
    const items = within(await plan()).getAllByRole('listitem')
    expect(items.map((x) => x.textContent)).toEqual([expect.stringMatching(/^Sailed: Kiel → Bagenkop/), expect.stringMatching(/^2Bagenkop → Marstal/), expect.stringMatching(/^3Marstal → Svendborg/)])
    expect(within(items[0]!).getByRole('link')).toHaveAttribute('href', '/boats/1/tracks/11')
    expect(within(items[1]!).getByRole('link')).toHaveAttribute('href', '/boats/1')
    expect(screen.queryByRole('region', { name: /tracks?$/ })).toBeNull()
  })

  it('a trip that is over looks like any past trip: no plan; before the first track no empty track list', async () => {
    fakeServer(trip([leg('1', false, 'sailed', false, ['11']), leg('2', true, 'skipped')], Date.now() - 60 * DAY))
    const { unmount } = open()
    await screen.findByRole('heading', { name: 'Summer', level: 1 })
    expect(screen.getByRole('region', { name: '0 tracks' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Planned route' })).toBeNull()
    expect(map.props!.ahead).toBeNull()
    unmount()
    fakeServer(trip([leg('1', false, 'next')]))
    open()
    await plan()
    expect(screen.queryByText('0 tracks')).toBeNull()
  })

  it('the trip list sums the plan up', async () => {
    fakeServer(trip([leg('1', false, 'next')]))
    open('/boats/1/trips')
    const card = await screen.findByRole('link', { name: /Summer/ })
    expect(card).toHaveTextContent('1 leg · 10.0 nm')
    expect(card).toHaveTextContent('Kiel → Bagenkop')
  })

  it('a route page adds the route to a trip, either way, and names the trips that lose it when it is deleted', async () => {
    const { puts } = fakeServer(trip([leg('1', false, 'next')]))
    open('/boats/1/routes/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Add to trip' }))
    const dialog = screen.getByRole('dialog', { name: 'Add to trip' })
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Bagenkop → Kiel' }))
    await userEvent.click(within(dialog).getByRole('button', { name: /Summer/ }))
    expect(await within(dialog).findByRole('link', { name: 'Summer' })).toHaveAttribute('href', '/boats/1/trips/7')
    expect(puts).toEqual([[{ routeId: '1', reverse: false }, { routeId: '1', reverse: true }]])
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    await userEvent.click(screen.getByRole('button', { name: 'Delete route' }))
    expect(screen.getByRole('dialog', { name: 'Delete this route?' })).toHaveTextContent('taken out of the plan of: Summer.')
  })
})
