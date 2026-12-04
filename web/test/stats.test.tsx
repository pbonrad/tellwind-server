import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Stats, StatsTrack, UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { niceStep } from '../src/stats/DistanceChart.tsx'
import { countryName, flagUrl } from '../src/stats/flags.tsx'

vi.mock('../src/stats/StatsMap.tsx', () => ({ StatsMap: () => <div data-testid="stats-map" /> }))

const BLUE: UserBoat = { id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null }
const offline = { state: 'offline', lastSeenAt: null, lastRecordAt: null }
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const NM = 1852
const YEAR = new Date().getFullYear()

const track = (id: string, from: string, to: string, nm: number, hours: number): StatsTrack => ({
  id,
  start: `${YEAR}-07-10T08:00:00Z`,
  end: `${YEAR}-07-10T${String(8 + hours).padStart(2, '0')}:00:00Z`,
  startPlace: { name: from, country: 'DE' },
  endPlace: { name: to, country: 'DK' },
  distance: nm * NM,
  durationSeconds: hours * 3600,
})

const passage = track('7', 'Kiel', 'Marstal', 32, 6)
const STATS: Stats = {
  years: [YEAR, YEAR - 1],
  year: YEAR,
  totals: { tracks: 3, distance: 60 * NM, underwaySeconds: 12 * 3600, days: 3, engine: null },
  records: {
    topSpeed: { value: 3.6, track: passage },
    strongestWind: { value: 9, track: passage },
    strongestGust: { value: 12, track: passage },
    longestDistance: passage,
  },
  countries: [
    { code: 'DE', tracks: 3 },
    { code: 'DK', tracks: 2 },
  ],
  places: [{ name: 'Kiel', country: 'DE', latitude: 54.32, longitude: 10.14, tracks: 3 }],
  periods: [
    { year: YEAR, month: 6, tracks: 1, distance: 10 * NM, underwaySeconds: 3 * 3600, days: 1 },
    { year: YEAR, month: 7, tracks: 2, distance: 50 * NM, underwaySeconds: 9 * 3600, days: 2 },
  ],
  lines: null,
}

function fakeServer(stats: (year: string | null) => Stats) {
  const asked: Array<string | null> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (url.pathname === '/api/v1/boats') return json(200, { boats: [{ ...BLUE, status: offline }] })
      if (url.pathname === '/api/v1/boats/1/stats') {
        expect(url.searchParams.get('tz')).toBeTruthy()
        asked.push(url.searchParams.get('year'))
        return json(200, stats(url.searchParams.get('year')))
      }
      return json(404, { error: 'not_found' })
    }),
  )
  return asked
}

function renderAt(path: string) {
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

afterEach(() => vi.unstubAllGlobals())

describe('statistics page', () => {
  it('the current year: totals, records linking to their track, countries, months', async () => {
    const asked = fakeServer(() => STATS)
    renderAt('/boats/1/stats')
    expect(await screen.findByRole('heading', { name: 'Statistics', level: 1 })).toBeInTheDocument()
    expect(asked[0]).toBe(String(YEAR))
    expect(screen.getByLabelText('Year')).toHaveValue(String(YEAR))
    expect(screen.getAllByText('60.0 nm').length).toBeGreaterThan(0)
    expect(screen.getByText('Days on the water', { selector: '.stat-label' })).toBeInTheDocument()

    const records = screen.getByRole('region', { name: 'Records' })
    expect(within(records).getByText('7.0 kn')).toBeInTheDocument() // 3.6 m/s
    expect(within(records).getByText('Longest sail')).toBeInTheDocument()
    expect(within(records).getAllByRole('link', { name: /Kiel → Marstal/ })[0]).toHaveAttribute('href', '/boats/1/tracks/7')

    const countries = screen.getByRole('region', { name: /Countries/ })
    expect(within(countries).getByText('Germany')).toBeInTheDocument()
    expect(within(countries).getByText('Denmark')).toBeInTheDocument()

    const months = screen.getByRole('region', { name: 'By month' })
    expect(within(months).getByRole('img', { name: /Distance per month/ })).toBeInTheDocument()
    const rows = within(months).getAllByRole('row')
    expect(rows.map((r) => r.querySelector('th')?.textContent)).toEqual(['Month', `June ${YEAR}`, `July ${YEAR}`, 'Total'])
  })

  it('switches to all years (one row per year) and keeps the choice in the URL', async () => {
    const asked = fakeServer((year) =>
      year === null
        ? { ...STATS, year: null, periods: [{ year: YEAR - 1, month: null, tracks: 1, distance: NM, underwaySeconds: 600, days: 1 }, { ...STATS.periods[1]!, month: null }] }
        : STATS,
    )
    const router = renderAt('/boats/1/stats')
    await userEvent.selectOptions(await screen.findByLabelText('Year'), 'all')
    expect(await screen.findByRole('region', { name: 'By year' })).toBeInTheDocument()
    expect(asked).toContain(null)
    expect(router.state.location.search).toBe('?year=all')
  })

  it("a record's track leads back to the statistics of the same year", async () => {
    fakeServer(() => STATS)
    const router = renderAt(`/boats/1/stats?year=${YEAR - 1}`)
    const records = await screen.findByRole('region', { name: 'Records' })
    await userEvent.click(within(records).getAllByRole('link', { name: /Kiel → Marstal/ })[0]!)
    expect(router.state.location.pathname).toBe('/boats/1/tracks/7')
    expect(router.state.location.state).toEqual({ back: { to: `/boats/1/stats?year=${YEAR - 1}`, label: 'Statistics' } })
  })

  it('sailed and motored with engine detection, nothing without', async () => {
    const engine = { motorSeconds: 2 * 3600, motorDistance: 10 * NM, sailSeconds: 10 * 3600, sailDistance: 50 * NM }
    fakeServer(() => ({ ...STATS, totals: { ...STATS.totals, engine } }))
    renderAt('/boats/1/stats')
    expect(await screen.findByRole('img', { name: '83 % sailed, 17 % motored' })).toBeInTheDocument()
    expect(screen.getByText('Motored').closest('div')).toHaveTextContent('10.0 nm · 2 h 00 min')
    cleanup()
    fakeServer(() => STATS)
    renderAt('/boats/1/stats')
    await screen.findByRole('region', { name: 'Records' })
    expect(screen.queryByText('Motored')).toBeNull()
  })

  it('a boat without tracks says so', async () => {
    fakeServer(() => ({ ...STATS, years: [], totals: { tracks: 0, distance: 0, underwaySeconds: 0, days: 0, engine: null } }))
    renderAt('/boats/1/stats')
    expect(await screen.findByRole('heading', { name: 'No statistics yet' })).toBeInTheDocument()
  })
})

describe('statistics helpers', () => {
  it('flags are bundled files; country names come from the browser', () => {
    expect(flagUrl('dk')).toMatch(/dk.*\.svg/)
    expect(flagUrl('QQ')).toBeUndefined()
    expect(countryName('DK')).toBe('Denmark')
  })

  it('round axis steps', () => {
    expect([niceStep(8), niceStep(37), niceStep(162), niceStep(1200)]).toEqual([2, 10, 50, 500])
  })
})
