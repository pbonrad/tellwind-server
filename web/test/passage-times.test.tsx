import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import type { OnTheWay as OnTheWayData, RoutePace } from '../src/api/schema.gen.ts'
import { OnTheWay } from '../src/map/OnTheWay.tsx'
import { PaceFacts } from '../src/planned/PaceFacts.tsx'
import { passingTimes } from '../src/planned/passingTimes.ts'

afterEach(cleanup)

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 28, 8)
const iso = (min: number) => new Date(T0 + min * MIN).toISOString()
const pace = (more: Partial<RoutePace> = {}): RoutePace => ({
  current: 0, currentKnown: 1, locks: { count: 0, seconds: 0 }, bridges: { count: 0, seconds: 0 }, stops: [], way: 'ready', airHeight: true, ...more,
})

describe('what adds to the time (0.37)', () => {
  const text = (p: RoutePace, opening = false) => {
    const { container } = render(<PaceFacts pace={p} opening={opening} />)
    const out = [...container.querySelectorAll('li')].map((l) => l.textContent)
    cleanup()
    return out
  }
  it('the current that saves or costs, locks and bridges, each with its time', () => {
    expect(text(pace({ current: -720, locks: { count: 1, seconds: 1200 }, bridges: { count: 2, seconds: 1200 } }))).toEqual(['Current saves 12 min', '1 lock takes 20 min', '2 bridges take 20 min'])
    expect(text(pace({ current: 3900, locks: { count: 2, seconds: 2400 }, bridges: { count: 1, seconds: 600 } }))).toEqual(['Current costs 1 h 05 min', '2 locks take 40 min', '1 bridge takes 10 min'])
  })
  it('nothing where nothing counts; bridges that open without an air height say so', () => {
    expect(text(pace({ current: 299 }))).toEqual([])
    expect(text(pace({ airHeight: false }))).toEqual([])
    expect(text(pace({ airHeight: false }), true)).toEqual(['Bridges not counted: air height not set.'])
  })
})

describe('when the boat passes a place (0.37)', () => {
  const point = (along: number, min: number) => ({ along, ts: iso(min), position: { latitude: 53, longitude: 5 }, direction: 0, weather: null, level: null })
  // 100 m a minute, a lock at 5 km that takes 20 min
  const answer = (reverse: boolean) => ({
    points: [point(0, 0), point(4000, 40), point(8000, 100), point(10_000, 120)],
    pace: pace({ stops: [{ kind: 'lock' as const, along: 5000, ts: iso(50), seconds: 1200, ids: ['2'] }] }),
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
    locks: [{ id: '2', name: 'Lorentzsluizen', mappedName: null, position: at(53.1), distance: 5000, phone: null, note: null, unused: false, open: false, closure: null }],
  }
  const show = (subject: 'route' | 'ahead', more = {}) =>
    render(
      <MemoryRouter>
        <OnTheWay way={way} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} subject={subject} timeAt={(d) => (d ? `at ${d}` : null)} {...more} />
      </MemoryRouter>,
    )
  it('a route: every place and the destination, how long the lock takes, and for which departure', () => {
    show('route', { timesFor: 'Times are rough, for leaving Mon 08:00.', takes: new Map([['2', 1200]]) })
    expect(screen.getByText('Times are rough, for leaving Mon 08:00.')).toBeTruthy()
    expect(screen.getByText('Lock · about 20 min')).toBeTruthy()
    expect([...document.querySelectorAll('.way-time')].map((e) => e.textContent)).toEqual(['', 'at 5000', 'at 10000'])
  })
  it('under way the destination has none: its time is the ETA', () => {
    show('ahead')
    expect([...document.querySelectorAll('.way-time')].map((e) => e.textContent)).toEqual(['at 5000'])
    expect(screen.getByText('Lock')).toBeTruthy()
  })
})
