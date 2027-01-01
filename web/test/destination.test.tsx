import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DestinationProposal, SharedDestination } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { formatEta, formatEtaAbout } from '../src/format/eta.ts'
import { formatClock, formatTime, formatWeekday } from '../src/format/time.ts'
import { DestinationPicker, DestinationRow, NextDestination, UnderwayDestination } from '../src/planned/Destination.tsx'

const NOW = new Date('2026-06-01T10:00:00Z')
const at = (latitude: number) => ({ latitude, longitude: 10.2 })

function proposal(name: string, country: string, reverse: boolean, distance: number, current = false): DestinationProposal {
  return {
    routeId: '1', reverse, creator: 'Navionics Boating App', place: { name, country }, position: at(55), home: false,
    from: { place: { name: 'Kiel', country: 'DE' }, position: at(54) }, distance, current, nextLegOf: null,
  }
}

function wrap(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ul>{ui}</ul>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('destination', () => {
  const d: SharedDestination = { place: { name: 'Marstal', country: 'DK' }, position: at(54.85), home: false, distance: 1852 * 12.5, eta: '2026-06-01T12:30:00Z', line: null, asOf: '2026-06-01T09:59:00Z' }

  it('more than a day ahead the arrival is a rough hour (sailor review)', () => {
    const now = new Date(2026, 5, 1, 10, 0)
    expect(formatEta(new Date(2026, 5, 2, 9, 50), now)).toBe(formatClock(new Date(2026, 5, 2, 9, 50), now)) // to the minute
    expect(formatEta(new Date(2026, 5, 3, 17, 40), now)).toBe(`${formatWeekday(new Date(2026, 5, 3))} about ${formatTime(new Date(2026, 5, 3, 18, 0))}`)
    expect(formatEta(new Date(2026, 5, 3, 23, 40), now)).toMatch(new RegExp(`^${formatWeekday(new Date(2026, 5, 4))} about `)) // midnight: the next day
    // on the way there: "about" once
    expect(formatEtaAbout(new Date(2026, 5, 2, 9, 50), now)).toBe(`about ${formatClock(new Date(2026, 5, 2, 9, 50), now)}`)
    expect(formatEtaAbout(new Date(2026, 5, 3, 17, 40), now)).toBe(formatEta(new Date(2026, 5, 3, 17, 40), now))
  })

  it('name, ETA and what is left; offline only as of the last position, without distance', () => {
    wrap(<DestinationRow destination={d} now={NOW} offline={false} />)
    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent('Destination, not there yet: Marstal')
    expect(row).toHaveTextContent(/ETA (\w{3} )?\d{1,2}:\d\d/) // the weekday where it falls on another day; minutes vary with the zone (+12:45)
    expect(row).toHaveTextContent('2 h 30 min · 12.5 nm to go')
  })

  it('says which locks and bridges the ETA counts; not while offline', () => {
    const stop = (kind: 'lock' | 'bridge', distance: number) => ({ kind, along: distance, ts: '2026-06-01T11:00:00Z', seconds: 600, wait: 0, closed: null, heldBy: null, onCall: [], ids: [`${kind}${distance}`] })
    const stops = [stop('lock', 1), stop('lock', 2), stop('bridge', 3)]
    const { unmount } = wrap(<DestinationRow destination={d} now={NOW} offline={false} stops={stops} />)
    expect(screen.getByRole('listitem')).toHaveTextContent('12.5 nm to go · 2 locks · 1 bridge')
    unmount()
    wrap(<DestinationRow destination={{ ...d, distance: null }} now={NOW} offline stops={stops} />)
    expect(screen.getByRole('listitem')).not.toHaveTextContent('lock')
  })

  it('closed on the way: said in place of the ETA (0.37)', () => {
    wrap(<DestinationRow destination={{ ...d, eta: null }} now={NOW} offline={false} closed={{ until: '2026-06-02T04:00:00Z' }} />)
    expect(screen.getByRole('listitem')).toHaveTextContent(/Closed on the way until \w{3} \d\d:\d\d/)
    expect(screen.getByRole('listitem')).not.toHaveTextContent('ETA')
  })

  it('the destination name leads from the dashboard to its route, moored and under way', () => {
    const own = { ...d, routeId: '7', reverse: false, along: 0, stops: [], speed: 3, closed: null, setAt: '2026-06-01T09:00:00Z' }
    wrap(
      <>
        <UnderwayDestination boatId="1" destination={own} now={NOW} offline={false} onEdit={() => {}} />
        <li>
          <NextDestination boatId="1" destination={own} onEdit={() => {}} />
        </li>
      </>,
    )
    const links = screen.getAllByRole('link', { name: /Marstal/ })
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/boats/1/routes/7', '/boats/1/routes/7'])
  })

  it('offline: as of the last position', () => {
    wrap(<DestinationRow destination={{ ...d, distance: null }} now={NOW} offline />)
    expect(screen.getByRole('listitem')).toHaveTextContent(/as of (\w{3} )?\d{1,2}:\d\d$/) // any zone: the weekday where it was another day
  })

  it('the picker filters while typing and sets the chosen end from the keyboard', async () => {
    const calls: Array<{ method: string; body: unknown }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
        if (String(input).includes('/destinations')) {
          return new Response(JSON.stringify({ destinations: [proposal('Marstal', 'DK', false, 30_000), proposal('Kiel', 'DE', true, 5000, true)] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response(null, { status: 204 })
      }),
    )
    const onClose = vi.fn()
    const user = userEvent.setup()
    wrap(<DestinationPicker boatId="1" hasDestination onClose={onClose} />)
    const box = await screen.findByRole('combobox')
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(2)
    expect(screen.getByRole('option', { name: /Kiel.*Current/ })).toBeInTheDocument()
    await user.type(box, 'denm')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await user.keyboard('{Enter}')
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', body: { routeId: '1', reverse: false } })
  })

  it('moored with no route near: the map is the way on', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ destinations: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    wrap(<DestinationPicker boatId="1" hasDestination={false} onClose={() => {}} />)
    expect(await screen.findByRole('link', { name: 'Pick on the map' })).toHaveAttribute('href', '/boats/1/sail')
  })
})
