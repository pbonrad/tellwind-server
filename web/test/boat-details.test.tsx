import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { applyUnits, DEFAULT_UNITS } from '../src/format/units.ts'
import { NO_DETAILS } from './boat.ts'

const BOAT: UserBoat = {
  id: '1',
  name: 'Blue Haven',
  signalkId: 'urn:mrn:signalk:uuid:1',
  source: 'signalk',
  role: 'owner',
  owner: 'skipper',
  engine: null,
  details: { ...NO_DETAILS.details, model: 'Hallberg-Rassy 31', homePort: 'Kiel', length: 9.4, draft: 1.5, mmsi: '211234560' },
  detailsFromSignalK: ['draft', 'mmsi'],
  signalkDetails: null,
  home: null,
  planningSpeed: null,
  averageSpeed: null,
}

vi.mock('../src/map/BoatMap.tsx', () => ({
  BoatMap: (p: { home?: { latitude: number; longitude: number } | null }) => <div data-testid="map" data-home={p.home ? `${p.home.latitude},${p.home.longitude}` : ''} />,
}))

const AT_BERTH = { latitude: 54.3795, longitude: 10.1612 }

function fakeServer(boat: UserBoat, depth: 'm' | 'ft' = 'm', opts: { state?: string; homeStatus?: number; lastSeenAt?: string } = {}) {
  const json = (status: number, body?: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const patches: unknown[] = []
  let current = boat
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper', units: { ...DEFAULT_UNITS, depth } } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...current, status: { state: opts.state ?? 'offline', lastSeenAt: opts.lastSeenAt ?? null, lastRecordAt: null } }] })
      if (p === '/api/v1/boats/1/details' && init?.method === 'PATCH') {
        patches.push(JSON.parse(init.body as string))
        return json(200, current)
      }
      if (p === '/api/v1/boats/1/home') {
        patches.push(init?.method)
        if (init?.method === 'PUT' && opts.homeStatus === 409) return json(409, { error: 'conflict', message: 'no position' })
        // The server names the harbour after the position (geocoding); removing clears both
        current =
          init?.method === 'PUT'
            ? { ...current, home: { ...AT_BERTH, setAt: '2026-12-09T10:00:00Z' }, details: { ...current.details, homePort: 'Kiel-Düsternbrook' } }
            : { ...current, home: null, details: { ...current.details, homePort: null } }
        return json(200, current)
      }
      if (p === '/api/v1/boats/1/api-key') return json(200, { apiKey: null, activeKeys: 0 })
      return json(404, { error: 'not_found' })
    }),
  )
  return patches
}

function renderSettings() {
  const router = createMemoryRouter(routes, { initialEntries: ['/settings'] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  applyUnits(undefined)
})

describe('boat details', () => {
  it("shows what is known, Signal K's values marked; the owner edits them", async () => {
    const patches = fakeServer(BOAT)
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).getByText('Hallberg-Rassy 31')).toBeInTheDocument()
    expect(within(card).getByText('9.40 m')).toBeInTheDocument()
    expect(within(card).getAllByText(/from Signal K/)).toHaveLength(2)
    expect(within(card).queryByText('Beam')).not.toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Edit details' }))
    const dialog = screen.getByRole('dialog', { name: 'Boat details' })
    // Signal K's values: placeholders, not values
    expect(within(dialog).getByLabelText('MMSI')).toHaveValue('')
    expect(within(dialog).getByLabelText('MMSI')).toHaveAttribute('placeholder', '211234560')
    expect(within(dialog).getByLabelText('Length (m)')).toHaveValue('9.4')
    await userEvent.type(within(dialog).getByLabelText('Beam (m)'), '3,18')
    await userEvent.type(within(dialog).getByLabelText('Year built'), '1985')
    await userEvent.clear(within(dialog).getByLabelText('Home harbour'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    // only what changed
    expect(patches).toEqual([{ beam: 3.18, yearBuilt: 1985, homePort: null }])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('in feet when depth is in feet; a wrong number is said before saving', async () => {
    const patches = fakeServer(BOAT, 'ft')
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).getByText('30.8 ft')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Edit details' }))
    const dialog = screen.getByRole('dialog', { name: 'Boat details' })
    expect(within(dialog).getByLabelText('Length (ft)')).toHaveValue('30.8')
    await userEvent.type(within(dialog).getByLabelText('Draft (ft)'), 'deep')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Draft: a number')
    await userEvent.clear(within(dialog).getByLabelText('Draft (ft)'))
    await userEvent.type(within(dialog).getByLabelText('Draft (ft)'), '5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(patches).toEqual([{ draft: 1.52 }])
  })

  it('planning speed (0.16): its own card, 5 kn by default, saved like the name, the average under way as a hint', async () => {
    const patches = fakeServer({ ...BOAT, averageSpeed: (5.4 * 1852) / 3600 })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Route planning' })
    // not in the details any more (owner's decision: a setting, not a fact about the boat)
    expect(within(screen.getByRole('region', { name: 'Boat details' })).queryByText(/Planning speed/)).toBeNull()
    const field = within(card).getByLabelText('Planning speed (kn)')
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('placeholder', '5')
    expect(field).toHaveAccessibleDescription(/Average under way: 5.4 kn/)
    const save = within(card).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    await userEvent.type(field, '60')
    await userEvent.click(save)
    expect(within(card).getByRole('alert')).toHaveTextContent('Planning speed: between')
    expect(patches).toHaveLength(0)
    await userEvent.clear(field)
    await userEvent.type(field, '6,5')
    await userEvent.click(save)
    await waitFor(() => expect(patches).toHaveLength(1))
    expect((patches[0] as { planningSpeed: number }).planningSpeed).toBeCloseTo((6.5 * 1852) / 3600, 9)
  })

  it('crew see the planning speed, without a field', async () => {
    fakeServer({ ...BOAT, role: 'crew' })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Route planning' })
    expect(within(card).getByText('5.0 kn (default)')).toBeInTheDocument()
    expect(within(card).queryByRole('textbox')).toBeNull()
  })

  it('crew see the details but cannot edit them', async () => {
    fakeServer({ ...BOAT, role: 'crew' })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).getByText('Kiel')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument()
  })
})

describe("Signal K's values and the home harbour", () => {
  const signalk = { values: { mmsi: '211234560', length: 9.42, draft: 1.5 }, reportedAt: '2026-12-09T09:00:00Z' }

  it('a Signal K value that differs from the owner\'s is shown with "Use this"; equal ones are not', async () => {
    const patches = fakeServer({ ...BOAT, details: { ...BOAT.details, length: 9.4 }, detailsFromSignalK: ['draft', 'mmsi'], signalkDetails: signalk })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).getByText('Signal K: 9.42 m')).toBeInTheDocument()
    expect(within(card).getAllByText(/^Signal K:/)).toHaveLength(1) // draft and MMSI come from Signal K: nothing differs
    await userEvent.click(within(card).getByRole('button', { name: 'Length: use Signal K’s 9.42 m' }))
    expect(patches).toEqual([{ length: 9.42 }])
  })

  it('crew see the difference but cannot take it over', async () => {
    fakeServer({ ...BOAT, role: 'crew', details: { ...BOAT.details, length: 9.4 }, signalkDetails: signalk })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).getByText('Signal K: 9.42 m')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /use Signal K/ })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Use the boat’s current position' })).not.toBeInTheDocument()
  })

  it('home harbour: set from the boat\'s position in the dialog, named by the server, then read-only until removed', async () => {
    const patches = fakeServer({ ...BOAT, details: { ...BOAT.details, homePort: null } }, 'm', { state: 'moored' })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    expect(within(card).queryByTestId('map')).not.toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Edit details' }))
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByLabelText('Home harbour')
    expect(field).not.toHaveAttribute('readonly')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the boat’s current position' }))
    expect(await within(dialog).findByDisplayValue('Kiel-Düsternbrook')).toHaveAttribute('readonly')
    expect(within(card).getByTestId('map')).toHaveAttribute('data-home', '54.3795,10.1612')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    // editable again and empty (the form takes the cleared name a render later)
    await vi.waitFor(() => {
      expect(within(dialog).getByLabelText('Home harbour')).not.toHaveAttribute('readonly')
      expect(within(dialog).getByLabelText('Home harbour')).toHaveValue('')
    })
    expect(within(card).queryByTestId('map')).not.toBeInTheDocument()
    expect(patches).toEqual(['PUT', 'DELETE'])
  })

  it('under way: asks first; without a current position: says so', async () => {
    const patches = fakeServer({ ...BOAT, details: { ...BOAT.details, homePort: null } }, 'm', { state: 'sailing', homeStatus: 409 })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    await userEvent.click(within(card).getByRole('button', { name: 'Edit details' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the boat’s current position' }))
    expect(dialog).toHaveTextContent('The boat is under way')
    expect(patches).toEqual([])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use this position' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The boat has reported no position yet')
    expect(patches).toEqual(['PUT'])
  })

  it('offline: its last position, after saying how old it is', async () => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    yesterday.setHours(21, 0, 0, 0)
    const patches = fakeServer({ ...BOAT, details: { ...BOAT.details, homePort: null } }, 'm', { state: 'offline', lastSeenAt: yesterday.toISOString() })
    renderSettings()
    const card = await screen.findByRole('region', { name: 'Boat details' })
    await userEvent.click(within(card).getByRole('button', { name: 'Edit details' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the boat’s current position' }))
    expect(dialog).toHaveTextContent(/The boat is offline: its last position, yesterday 21:00, is used\./)
    expect(patches).toEqual([])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use this position' }))
    await waitFor(() => expect(patches).toEqual(['PUT']))
  })
})
