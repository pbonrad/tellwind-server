import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { NO_DETAILS } from './boat.ts'

const KN = 1852 / 3600
const lin = (avg: number) => ({ avg, min: avg, max: avg, n: 300 })
const circ = (mean: number) => ({ mean, spread: 0.01, n: 300 })
const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1', source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const AT = '2026-06-12T09:00:00Z'

function fakeServer(received: unknown, boat: UserBoat = BOAT) {
  const json = (status: number, body?: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...boat, status: { state: 'offline', lastSeenAt: null, lastRecordAt: null } }] })
      if (p === '/api/v1/boats/1') return json(200, boat)
      if (p === '/api/v1/boats/1/api-key') return json(200, { apiKey: null, activeKeys: 0 })
      if (p === '/api/v1/boats/1/batteries') return json(200, { batteries: [] })
      if (p === '/api/v1/boats/1/received') return json(200, received)
      return json(404, { error: 'not_found' })
    }),
  )
}

function renderSettings() {
  const router = createMemoryRouter(routes, { initialEntries: ['/settings?tab=instruments'] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => vi.unstubAllGlobals())

const row = (card: HTMLElement, name: string) => within(card).getByText(name).closest('li')!

describe('what the boat sends', () => {
  it('values with their newest reading; missing ones with what they need', async () => {
    const v = (path: string, latest: unknown, records = 300) => ({ path, records, lastSeen: AT, latest })
    fakeServer({
      records: 300,
      from: '2026-06-11T08:00:00Z',
      to: AT,
      values: [
        v('navigation.position', { latitude: 54.3, longitude: 10.15 }),
        v('navigation.speedOverGround', lin(5 * KN)),
        v('navigation.headingTrue', circ(0)),
        v('environment.wind.angleApparent', circ(0.5)),
        v('environment.wind.speedApparent', lin(10 * KN)),
        v('environment.depth.belowTransducer', lin(4.2), 120),
        v('electrical.batteries.house.voltage', lin(12.8)),
        v('electrical.batteries.house.capacity.stateOfCharge', lin(0.85)),
        v('propulsion.main.revolutions', lin(30)),
      ],
    })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'What the boat sends' })
    expect(await within(card).findByText(/From the last 300 records/)).toBeInTheDocument()
    expect(row(card, 'Speed over ground (SOG)')).toHaveTextContent('5.0 kn')
    expect(row(card, 'Position')).toHaveTextContent('Received')
    // no log: said what it takes and what happens without
    expect(row(card, 'Speed through water (STW)')).toHaveTextContent('Not received')
    expect(row(card, 'Speed through water (STW)')).toHaveTextContent('Needs a log')
    // apparent wind there, true wind missing: an older plugin
    expect(row(card, 'True wind speed (TWS)')).toHaveTextContent('Tellwind Logger 0.3.0 or later calculates it')
    // the newest value only, also when it came in part of the time (0.17: no share any more)
    expect(row(card, 'Below transducer')).toHaveTextContent(/^Below transducer4\.2 m$/)
    expect(row(card, 'Heel')).toHaveTextContent('Needs a sensor that reports the boat’s attitude')
    expect(row(card, 'House')).toHaveTextContent('12.8 V · 85 %')
    expect(within(card).getByText('propulsion.main.revolutions')).toBeInTheDocument()
  })

  it('before the first upload', async () => {
    fakeServer({ records: 0, from: null, to: null, values: [] })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'What the boat sends' })
    expect(await within(card).findByText(/Nothing received yet/)).toBeInTheDocument()
  })

  it('phone boats have no Instruments tab', async () => {
    fakeServer({ records: 0, from: null, to: null, values: [] }, { ...BOAT, source: 'phone' })
    renderSettings()
    await screen.findByRole('region', { name: 'Boat' })
    expect(screen.queryByRole('region', { name: 'What the boat sends' })).not.toBeInTheDocument()
    // phones only send positions: no Instruments tab, the link falls back to the Boat tab
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Boat', 'Connections', 'Notifications', 'Account'])
  })
})

describe('settings in tabs', () => {
  it('Boat first; Connections; Instruments (what the boat sends, sailing or motoring); Notifications; Account; in the URL', async () => {
    fakeServer({ records: 0, from: null, to: null, values: [] })
    const router = createMemoryRouter(routes, { initialEntries: ['/settings'] })
    const client = createQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('region', { name: 'Boat' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'API key' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Boat', 'Connections', 'Instruments', 'Notifications', 'Account'])
    expect(screen.queryByRole('region', { name: 'What the boat sends' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Units' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Connections' }))
    expect(router.state.location.search).toBe('?tab=connections')
    // where the data comes from first, then the user's own keys
    expect(screen.getAllByRole('region').map((r) => r.querySelector('h2')?.textContent).filter(Boolean)).toEqual(['Boat data', 'API key', 'Live on board', 'Send routes from other apps', 'Widget and Apple Watch', 'AI assistants'])
    fireEvent.click(screen.getByRole('tab', { name: 'Instruments' }))
    expect(router.state.location.search).toBe('?tab=instruments')
    expect(await screen.findByRole('region', { name: 'What the boat sends' })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Sailing or motoring' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    expect(await screen.findByRole('region', { name: 'Units' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'API key' })).not.toBeInTheDocument()
  })
})
