import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import type { OnTheWay as OnTheWayData, RoutePace, RouteStop } from '../src/api/schema.gen.ts'
import { arrivalText } from '../src/planned/closed.ts'
import { OnTheWay } from '../src/map/OnTheWay.tsx'
import { currentShort, PaceFacts } from '../src/planned/PaceFacts.tsx'
import { passingTimes } from '../src/planned/passingTimes.ts'

afterEach(cleanup)

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 28, 8)
const iso = (min: number) => new Date(T0 + min * MIN).toISOString()
const pace = (more: Partial<RoutePace> = {}): RoutePace => ({
  current: 0, currentKnown: 1, currentRough: false, locks: { count: 0, seconds: 0 }, bridges: { count: 0, seconds: 0 }, stops: [], way: 'ready', airHeight: true, ...more,
})

const text = (p: RoutePace, opening = false, currentAbove = false) => {
  const { container } = render(<PaceFacts pace={p} opening={opening} currentAbove={currentAbove} />)
  const out = [...container.querySelectorAll('li')].map((l) => l.textContent)
  cleanup()
  return out
}

describe('what adds to the time (0.37)', () => {
  it('the current that saves or costs, locks and bridges, each with its time', () => {
    expect(text(pace({ current: -720, locks: { count: 1, seconds: 1200 }, bridges: { count: 2, seconds: 1200 } }))).toEqual(['Current saves 12 min', '1 lock takes 20 min', '2 bridges take 20 min'])
    expect(text(pace({ current: 3900, locks: { count: 2, seconds: 2400 }, bridges: { count: 1, seconds: 600 } }))).toEqual(['Current costs 1 h 05 min', '2 locks take 40 min', '1 bridge takes 10 min'])
  })
  it("by Open-Meteo's current: about", () => {
    expect(text(pace({ current: -720, currentRough: true, locks: { count: 1, seconds: 1200 } }))).toEqual(['Current saves about 12 min', '1 lock takes 20 min'])
    expect(currentShort(-2400, true)).toBe('about −40 min')
    expect(currentShort(-2400)).toBe('−40 min')
  })
  it('the current only once: not here where the box above says it (owner, 2026-12-29)', () => {
    expect(text(pace({ current: -720, locks: { count: 1, seconds: 1200 } }), false, true)).toEqual(['1 lock takes 20 min'])
    expect(text(pace({ current: -720 }), false, true)).toEqual([])
  })
  it('nothing where nothing counts; bridges that open without an air height say so', () => {
    expect(text(pace({ current: 299 }))).toEqual([])
    expect(text(pace({ airHeight: false }))).toEqual([])
    expect(text(pace({ airHeight: false }), true)).toEqual(['Bridges not counted: air height not set.'])
  })
})

describe('waiting for an opening (0.37)', () => {
  const stop = (over: Partial<RouteStop>): RouteStop => ({ kind: 'bridge', along: 5000, ts: iso(50), seconds: 600, wait: 0, closed: null, heldBy: null, onCall: [], ids: ['2'], ...over })
  it('is said beside what else takes time', () => {
    expect(text(pace({ stops: [stop({ wait: 3000 }), stop({})] }))).toEqual(['Waiting at 1 bridge 50 min'])
    expect(text(pace({ stops: [stop({ wait: 3000 }), stop({ kind: 'lock', wait: 600 })] }))).toEqual(['Waiting at locks and bridges 1 h 00 min'])
  })
  it('a departure: the wait after the arrival, or what is closed in its place', () => {
    const d = { depart: iso(0), arrive: iso(120), wait: 0, closed: null }
    expect(arrivalText(d)).toMatch(/^arrives \w{3} \d\d:\d\d$/)
    expect(arrivalText({ ...d, wait: 3000 })).toMatch(/, 50 min wait$/)
    expect(arrivalText({ ...d, closed: { kind: 'bridge', until: iso(600) } })).toMatch(/^bridge closed until \w{3} \d\d:\d\d$/)
    expect(arrivalText({ ...d, closed: { kind: 'lock', until: null } })).toBe('lock without service on the way')
  })
  it('no times past what is closed', () => {
    const at = passingTimes({ points: [], pace: pace({ stops: [stop({ closed: { until: null }, heldBy: '2' })] }), depart: iso(0), arrive: iso(110), distance: 10_000, reverse: false })
    expect(at(5000)).toBe(T0 + 50 * MIN)
    expect(at(5100)).toBeNull()
  })
})

describe('when the boat passes a place (0.37)', () => {
  const point = (along: number, min: number) => ({ along, ts: iso(min), position: { latitude: 53, longitude: 5 }, direction: 0, weather: null, level: null })
  // 100 m a minute, a lock at 5 km that takes 20 min
  const answer = (reverse: boolean) => ({
    points: [point(0, 0), point(4000, 40), point(8000, 100), point(10_000, 120)],
    pace: pace({ stops: [{ kind: 'lock' as const, along: 5000, ts: iso(50), seconds: 1200, wait: 0, closed: null, heldBy: null, onCall: [], ids: ['2'] }] }),
    depart: iso(0), arrive: iso(120), distance: 10_000, reverse,
  })
  const minutes = (reverse: boolean, distance: number) => {
    const ms = passingTimes(answer(reverse))(distance)
    return ms === null ? null : Math.round((ms - T0) / MIN)
  }
  it('at a lock when it gets there, behind it with the wait; none where it sets out', () => {
    expect([0, 2000, 5000, 5100, 9000, 10_000, 10_050].map((d) => minutes(false, d))).toEqual([null, 20, 50, 71, 110, 120, 120])
  })
  it('sailed from the end: distances still count from the route\'s start', () => {
    expect([10_000, 8000, 5000, 4900, 0].map((d) => minutes(true, d))).toEqual([null, 20, 50, 71, 120])
  })
})

describe('the times in "On the way" (0.37)', () => {
  const at = (latitude: number) => ({ latitude, longitude: 5.3 })
  const harbour = (id: string, end: 'start' | 'end', distance: number) => ({ id, name: end === 'start' ? 'Harlingen' : 'Enkhuizen', category: 'marina', end, position: at(53), distance, osmId: null, osmType: null })
  const way: OnTheWayData = {
    status: 'ready', tooLow: 0, bridges: [], borders: [], removed: [],
    harbours: [harbour('h1', 'start', 0), harbour('h2', 'end', 10_000)],
    locks: [{ id: '2', name: 'Lorentzsluizen', mappedName: null, position: at(53.1), distance: 5000, phone: null, vhf: null, note: null, unused: false, open: false, closure: null }],
  }
  const stop = (over: Partial<RouteStop>): RouteStop => ({ kind: 'lock', along: 5000, ts: iso(50), seconds: 1200, wait: 0, closed: null, heldBy: null, onCall: [], ids: ['2'], ...over })
  const show = (subject: 'route' | 'ahead', more = {}) =>
    render(
      <MemoryRouter>
        <OnTheWay way={way} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} subject={subject} timeAt={(d) => (d ? `at ${d}` : null)} {...more} />
      </MemoryRouter>,
    )
  it('a route: when it leaves at its start, every place and the destination, how long the lock takes', () => {
    show('route', { leaving: { end: 'start', when: 'Mon 08:00' }, stops: [stop({})] })
    expect(screen.queryByText(/Leaving/)).toBeNull()
    expect(screen.getByText('Lock · about 20 min')).toBeTruthy()
    expect([...document.querySelectorAll('.way-time')].map((e) => e.textContent)).toEqual(['Mon 08:00', 'at 5000', 'at 10000'])
  })
  it('sailed from its end: the departure is there; without a harbour at that end it is above the list', () => {
    const { unmount } = show('route', { leaving: { end: 'end', when: 'Mon 08:00' }, timeAt: (d: number) => (d < 10_000 ? `at ${d}` : null) })
    expect([...document.querySelectorAll('.way-time')].map((e) => e.textContent)).toEqual(['at 0', 'at 5000', 'Mon 08:00'])
    unmount()
    show('route', { leaving: { end: 'start', when: 'Mon 08:00' }, way: { ...way, harbours: [way.harbours[1]!] } })
    expect(screen.getByText('Leaving Mon 08:00')).toBeTruthy()
  })
  it('closed when it gets there, a wait, on call with VHF and phone, each once (0.37)', () => {
    const lock = { ...way.locks[0]!, vhf: '20', phone: '0900 1' }
    const row = (s: Partial<RouteStop>) => {
      const { unmount } = show('route', { way: { ...way, locks: [lock] }, stops: [stop(s)] })
      const text = screen.getByText('Lorentzsluizen').closest('li')!.textContent!
      unmount()
      return text
    }
    expect(row({ wait: 3000, heldBy: '2' })).toMatch(/Lock · VHF 20 · about 20 minOpens (\w{3} )?\d\d:\d\d, 50 min waitPhone 0900 1/)
    expect(row({ closed: { until: new Date(T0 + 10 * 60 * MIN).toISOString() }, heldBy: '2' })).toMatch(/Closed until (\w{3} )?\d\d:\d\d/)
    expect(row({ closed: { until: null }, heldBy: '2' })).toContain('No service for leisure boats')
    expect(row({ onCall: ['2'] })).toContain('Lock · about 20 minOn call: VHF 20 · 0900 1at 5000'.replace('at 5000', ''))
    expect(row({ onCall: ['2'] })).not.toContain('Phone')
  })
  it('under way the destination has none: its time is the ETA', () => {
    show('ahead')
    expect([...document.querySelectorAll('.way-time')].map((e) => e.textContent)).toEqual(['at 5000'])
    expect(screen.getByText('Lock')).toBeTruthy()
  })
})
