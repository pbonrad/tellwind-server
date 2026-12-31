import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlannedRoute, RouteCurrent, RouteDeparture, RouteDepartures, RouteDepth, RouteWater } from '../src/api/schema.gen.ts'
import { formatTime, formatWeekdayTime } from '../src/format/time.ts'
import { currentSays } from '../src/planned/current.ts'
import { bestOfDay, DepartureCard } from '../src/planned/DepartureCard.tsx'
import { waterSays } from '../src/planned/WaterCard.tsx'
import { barStart, nextEnough, waterAt, windowsOn } from '../src/planned/water.ts'

const HOUR = 3_600_000
/** Local midnight, and now: the bar's 24 hours begin with it. */
const D0 = new Date(2026, 11, 31).getTime()
const at = (h: number) => new Date(D0 + h * HOUR).toISOString()

const water = (more: Partial<RouteWater> = {}): RouteWater => ({
  status: 'ready', reverse: false, speed: 2.5, current: true, from: at(0.25), to: at(168), always: null, decides: { distance: 10_900, position: { latitude: 53.46, longitude: 6.2 }, depth: 0.4 }, atBest: null, most: [], windUntil: null, passing: null,
  windows: [
    { from: at(0), to: at(5.75), kind: 'enough' },
    { from: at(10.25), to: at(11.5), kind: 'tight' },
    { from: at(11.75), to: at(17), kind: 'enough' },
    { from: at(24), to: at(30), kind: 'enough' },
  ],
  ...more,
})
const end = (name: string) => ({ position: { latitude: 53.4, longitude: 6.2 }, place: { name, country: 'NL' }, home: false })
const route = { id: '5', distance: 11_300, start: end('Lauwersoog'), end: end('Schiermonnikoog'), onTheWay: { depths: { tooShallow: 1852 } } } as unknown as PlannedRoute
const spot = (kind: RouteDepth['kind'], depth: number, distance = 10_900): RouteDepth => ({ id: kind, kind, distance, length: 324, depth, usual: depth, position: { latitude: 53.46, longitude: 6.2 }, line: [[6.2, 53.46], [6.2, 53.47]] })
const passing = (h: number, stretches: RouteDepth[]) => ({ depart: at(h), stretches, tooShallow: 324 })

const onChoose = vi.fn()
const onShow = vi.fn()
/** The hours of the week: Easy, all of it sails. */
const hour = (h: number, more: Partial<RouteDeparture> = {}): RouteDeparture => ({ depart: at(h), arrive: at(h + 2), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, water: null, mostWater: null, current: null, wait: 0, closed: null, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null, ...more })
const week = (hours: RouteDeparture[]) => ({ departures: hours }) as RouteDepartures
const answer = (current = -1500, level: number | null = 2) => ({ rating: { level }, sailIndex: { sailIndex: 0.8, upwind: 1852, lightWind: 0 }, pace: { current } }) as unknown as Parameters<typeof DepartureCard>[0]['answer']
const show = (w: RouteWater | undefined, h: number, more: Partial<Parameters<typeof DepartureCard>[0]> = {}) =>
  render(<DepartureCard departures={undefined} answer={answer()} water={w} route={route} draft={1.8} reverse={false} departAt={at(h)} onChoose={onChoose} onShow={onShow} {...more} />)
const labels = () => [...document.querySelectorAll('.depart-label')].map((e) => e.lastElementChild?.textContent ?? e.textContent)
/** The value at the end of a line, as it is seen. */
const value = (line: string) => document.querySelector(`[data-line="${line}"] .depart-value`)
const tap = (x: number) => {
  const pick = document.querySelector<HTMLElement>('.depart-pick')!
  pick.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
  fireEvent.click(pick, { clientX: x })
}
/** In words, for the card and the dashboard. */
const says = (w: RouteWater, h: number, r = route) => waterSays({ water: w, route: r, draft: 1.8, reverse: false, departAt: at(h) })!
const next = (w: RouteWater, h: number) => says(w, h).next
afterEach(() => {
  cleanup()
  onChoose.mockReset()
  onShow.mockReset()
})

describe('the water by departure (pure)', () => {
  it('to the end of a window’s last quarter; "now" just before the first one counts as it; past the week nothing', () => {
    const w = water()
    expect([-0.1, 6, 6.1, 10.3, 169].map((h) => waterAt(w, D0 + h * HOUR))).toEqual(['enough', 'shallow', 'shallow', 'tight', null])
    expect(waterAt(w, D0 + 5.9 * HOUR)).toBe('enough')
    expect(waterAt(undefined, D0)).toBeNull()
    expect(nextEnough(w, D0 + 8 * HOUR)!.from).toBe(at(11.75))
    expect(nextEnough(w, D0 + 100 * HOUR)!.from).toBe(at(0))
  })
  it('a day’s windows as shares of it', () => {
    const parts = windowsOn(new Date(D0 + 12 * HOUR), water().windows)
    expect(parts.map((p) => p.kind)).toEqual(['enough', 'tight', 'enough'])
    expect(parts[0]).toMatchObject({ from: 0, to: 0.25 })
  })
})

describe('the bar’s 24 hours (owner, 2026-12-27)', () => {
  it('from the hour it is now; a later departure on the next 24 hours', () => {
    const w = { from: at(23.25) } // now is 23:05
    expect([23.1, 30, 46.9, 47, 80].map((h) => (barStart(w, D0 + h * HOUR) - D0) / HOUR)).toEqual([23, 23, 23, 47, 71])
    // "now" a little before the first departure looked at
    expect(barStart({ from: at(23) }, D0 + 22.9 * HOUR)).toBe(D0 + 22 * HOUR)
  })
  it('late in the evening it shows the night and tomorrow, midnight as the day that begins; a tap leaves then', () => {
    show(water({ from: at(23.25) }), 23.1)
    expect([...document.querySelectorAll('.depart-hours span')].map((e) => e.textContent)).toEqual(['Fri', '06', '12', '18'])
    expect(document.querySelectorAll('[data-line="water"] i')).toHaveLength(1) // what is past is not on it
    tap(30)
    expect(onChoose).toHaveBeenCalledWith(at(26))
  })
})

describe('the level and the Sail index by departure (owner, 2026-12-29)', () => {
  const hours = [hour(1, { rank: 3 }), hour(2, { level: 4, sailIndex: 0.3 }), hour(3, { rank: 2 }), hour(4, { covered: false }), hour(5, { level: null, covered: false }), hour(30, { rank: 1 })]
  it('a lake: only these two, each hour of the 24, and what they are at the chosen departure', () => {
    show(undefined, 2, { departures: week(hours) })
    expect(labels()).toEqual(['Level', 'Sail index', 'Leave'])
    expect(value('level')!.textContent).toBe('Light')
    expect(value('sail')!.textContent).toBe('80 %')
    expect([...document.querySelectorAll('.depart-hour')].map((e) => e.getAttribute('data-level'))).toEqual(['1', '4', '1', '1'])
    // no Sail index where the forecast ends before the arrival
    expect([...document.querySelectorAll<HTMLElement>('.depart-sail')].map((e) => e.style.height)).toEqual(['100%', '30%', '100%'])
  })
  it('only a dangerous level has a colour; the lines stay empty until the hours are there', () => {
    show(undefined, 2, { answer: answer(0, 5) })
    expect(value('level')!.getAttribute('data-tone')).toBe('danger')
    expect(document.querySelectorAll('.depart-bar i')).toHaveLength(0)
    cleanup()
    show(undefined, 2, { answer: answer(0, null) })
    expect(value('level')!.textContent).toBe('–')
  })
  it('the best of these 24 hours by the server’s rank, not of the week; none where no hour passes', () => {
    expect(bestOfDay(hours, D0, at(2))).toEqual({ depart: at(3), chosen: false })
    expect(bestOfDay(hours, D0, at(3))!.chosen).toBe(true)
    expect(bestOfDay(hours, D0 + 24 * HOUR, at(30))).toEqual({ depart: at(30), chosen: true })
    expect(bestOfDay([hour(1), hour(2)], D0, at(2))).toBeNull()
  })
  it('a button that leaves then; at it "Best" with a tick; nothing rather than the least bad', () => {
    show(undefined, 2, { departures: week(hours) })
    const best = screen.getByRole('button', { name: `Best ${formatTime(at(3))}: leave ${formatWeekdayTime(at(3))}, the best of these 24 hours` })
    expect(best.textContent).toBe(`Best ${formatTime(at(3))}`)
    fireEvent.click(best)
    expect(onChoose).toHaveBeenCalledWith(at(3))
    cleanup()
    show(undefined, 3, { departures: week(hours) })
    expect(document.querySelector('.depart-is-best')!.textContent).toContain('Best')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    show(undefined, 2, { departures: week([hour(1), hour(2)]) })
    expect(document.querySelector('.depart-best, .depart-is-best')).toBeNull()
    cleanup()
    // tomorrow's, with the day
    show(undefined, 22, { departures: week([hour(22), hour(25, { rank: 1 })]) })
    expect(document.querySelector('.depart-best')!.textContent).toBe(`Best ${formatWeekdayTime(at(25))}`)
  })
})

describe('the water card (0.36.0)', () => {
  it('too little: red, and it opens the place in "On the way" (owner 2026-12-27)', () => {
    show(water({ passing: passing(8, [spot('tight', 1.9), spot('shallow', 1.37)]) }), 8)
    expect(labels()).toEqual(['Level', 'Sail index', 'Water', 'Leave'])
    expect(value('water')!.getAttribute('data-tone')).toBe('danger')
    fireEvent.click(screen.getByRole('button', { name: 'Too little, On the way' }))
    expect(onShow).toHaveBeenCalledWith('shallow')
    tap(85) // beside the blue parts too (owner, 2026-12-29: only the parts was strange)
    expect(onShow).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith(at(8.5))
  })
  it('the marks of another departure are not told as this one’s', () => {
    expect(says(water({ passing: passing(8, [spot('shallow', 1.3)]) }), 18).spot).toBeUndefined()
  })
  it('just enough: amber', () => {
    show(water({ passing: passing(10.5, [spot('tight', 2.04, 18_520)]) }), 10.5, { route: { ...route, distance: 40_000 } })
    expect(value('water')!.textContent).toBe('Just enough, On the way')
    expect(value('water')!.getAttribute('data-tone')).toBe('warning')
  })
  it('enough: only that, without a colour; the line says until when', () => {
    show(water(), 12)
    expect(value('water')!.textContent).toBe('Enough')
    expect(value('water')!.hasAttribute('data-tone')).toBe(false)
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('too shallow where there is no tide: one line, the box opens the place in "On the way" (owner 2026-12-29: too much information)', () => {
    const shallow = { ...route, onTheWay: { depths: { tooShallow: 50, stretches: [{ ...spot('shallow', 0.8, 1237), length: 50 }] } } } as unknown as PlannedRoute
    show(water({ always: { distance: 1250, position: { latitude: 52.51, longitude: 5.43 }, depth: 0.8 } }), 12, { route: shallow, draft: 1.83 })
    expect(value('water')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Too shallow near Lauwersoog, On the way' }))
    expect(onShow).toHaveBeenCalledWith('shallow')
  })
  it('all week too little: the times with the most water, hatched, the next of them for the dashboard (owner 2026-12-26)', () => {
    const most = [
      { from: at(11.5), to: at(12.5), best: at(12), depth: 1.62, depths: [1.55, 1.6, 1.62, 1.6, 1.55] },
      { from: at(24), to: at(25), best: at(24.5), depth: 1.5, depths: [1.45, 1.49, 1.5, 1.49, 1.45] },
    ]
    const never = water({ windows: [], atBest: 1.62, most, passing: passing(8, [spot('shallow', 0.9)]) })
    show(never, 8)
    expect(value('water')!.textContent).toBe('Too little, On the way')
    expect(document.querySelectorAll('.depart-bar i[data-kind="most"]')).toHaveLength(1)
    tap(120)
    expect(onChoose).toHaveBeenCalledWith(at(12))
    tap(240) // its very end
    expect(onChoose).toHaveBeenLastCalledWith(at(23.75))
    expect(onShow).not.toHaveBeenCalled()
    expect(next(never, 8)).toEqual({ depart: at(12), text: 'Too little water all week' })
    expect(next(never, 12)).toBeUndefined()
    expect(next(never, 14)!.depart).toBe(at(24.5))
  })
  it('never more than just enough: the next times with that', () => {
    const tight = water({ windows: [{ from: at(10), to: at(12), kind: 'tight' }] })
    expect(next(tight, 8)!.text).toBe(`Leave ${formatTime(at(10))} for just enough water`)
    expect(next(tight, 11)).toBeUndefined()
    expect(next(water(), 18)!.text).toBe(`Leave ${formatWeekdayTime(at(24))} for enough water`)
  })
  it('all week too little; no gauge near; nothing where it makes no difference or is not known', () => {
    const note = () => document.querySelector('.depart-note')
    show(water({ windows: [], atBest: 1.62 }), 8)
    expect(note()!.textContent).toBe('Too little water all week')
    cleanup()
    show(water({ status: 'no_tide', windows: [] }), 8)
    expect(note()!.textContent).toContain('1.0 nm of this route. There is no tide gauge near enough')
    cleanup()
    const none = () => expect([note(), value('water')]).toEqual([null, null])
    for (const w of [undefined, water({ status: 'failed', windows: [] }), water({ windows: [{ from: at(0.25), to: at(168), kind: 'enough' }] }), water({ windows: [{ from: at(0.25), to: at(168), kind: 'tight' }] })]) {
      show(w, 8)
      none()
      cleanup()
    }
    show(water(), 169)
    none()
    cleanup()
    show(water(), 8, { draft: null })
    none()
  })
})

/** With the current from 2 to 5 and from 14 to 17, else longer. */
const current = (more: Partial<RouteCurrent> = {}): RouteCurrent => {
  const windows = [[2, 5], [14, 17]].map(([a, b]) => ({ from: at(a!), to: at(b!), atLock: null }))
  return {
    reverse: false, speed: 2.5, from: at(0.25), lock: null, windows,
    longer: Array.from({ length: 96 }, (_, i) => (windows.some((w) => at(0.25 + i / 4) >= w.from && at(0.25 + i / 4) <= w.to) ? 120 : 5040)),
    ...more,
  }
}

describe('the current by departure (0.39, owner 2026-12-29)', () => {
  it('with it, or how much longer and when next; "now" as the first quarter; nothing where it is not known', () => {
    expect(currentSays(current(), at(3))).toMatchObject({ fair: true, title: 'With the current', next: undefined, lock: null })
    expect(currentSays(current(), at(5.2))!.fair).toBe(true) // the window's last quarter
    expect(currentSays(current(), at(8))).toMatchObject({ fair: false, title: '1 h 25 min longer by the current', next: { from: at(14) } })
    expect(currentSays(current(), at(0.1))!.next!.from).toBe(at(2))
    expect(currentSays(current(), at(40))).toBeNull()
    expect(currentSays(undefined, at(3))).toBeNull()
    expect(currentSays(current({ from: null, longer: [], windows: [] }), at(3))).toBeNull()
  })
  it('a line only for what matters', () => {
    show(undefined, 8, { current: current() })
    expect(labels()).toEqual(['Level', 'Sail index', 'Current', 'Leave'])
    expect(document.querySelectorAll('.depart-bar i[data-kind="current"]')).toHaveLength(2)
    cleanup()
    show(water(), 3, { current: current() })
    expect(labels()).toEqual(['Level', 'Sail index', 'Water', 'Current', 'Leave'])
    cleanup()
    // too shallow where no tide changes it: words above the lines
    show(water({ always: spot('shallow', 1.4), windows: [] }), 3, { current: current(), route: { ...route, onTheWay: { depths: { tooShallow: 1852, stretches: [] } } } as unknown as PlannedRoute })
    expect(labels()).toEqual(['Level', 'Sail index', 'Current', 'Leave'])
    expect(document.querySelector('.depart-note')).not.toBeNull()
  })
  it('what the current does to this passage; amber only where it costs time and others are better', () => {
    for (const [pace, h, text, tone] of [[-1500, 8, '−25 min', null], [900, 8, '+15 min', 'warning'], [900, 3, '+15 min', null], [120, 8, '±0 min', null], [-120, 8, '±0 min', null]] as const) {
      show(undefined, h, { current: current(), answer: answer(pace) })
      expect(value('current')!.firstElementChild!.textContent).toBe(text)
      expect(value('current')!.getAttribute('data-tone')).toBe(tone)
      cleanup()
    }
    // in words for screen readers
    show(undefined, 8, { current: current() })
    expect(value('current')!.lastElementChild!.textContent).toBe('Current saves 25 min, 1 h 25 min longer by the current')
  })
  it('a lock before the tidal part: when to be there, to ten minutes', () => {
    const windows = [{ from: at(2), to: at(5), atLock: { from: at(8.05), to: at(11.45) } }]
    show(undefined, 3, { current: current({ windows, lock: { name: 'Stevinsluis' } }) })
    expect(screen.getByText(`At Stevinsluis ${formatTime(at(8))}–${formatTime(at(11.5))}`)).toBeTruthy()
    cleanup()
    show(undefined, 3, { current: current({ windows, lock: { name: null } }) })
    expect(screen.getByText(/^At the lock/)).toBeTruthy()
  })
})

describe('the hour under the mouse (owner, 2026-12-31)', () => {
  const departures = { ...week([hour(1), hour(2, { level: 3, sailIndex: 0.4, water: 'enough', current: { fair: true, longer: 0 } }), hour(3, { water: 'tight', current: { fair: false, longer: 3600 } })]), daylightOnly: true, departDaylight: false, enoughWater: true, withCurrent: true, settledFor: null } as RouteDepartures
  const move = (x: number, pointerType = 'mouse') => {
    const pick = document.querySelector<HTMLElement>('.depart-pick')!
    pick.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    const e = new MouseEvent('pointermove', { bubbles: true, clientX: x })
    Object.defineProperty(e, 'pointerType', { value: pointerType })
    fireEvent(pick, e)
  }
  const tip = () => document.querySelector('.departure-tip')?.textContent ?? null
  it('its times, level, Sail index, water and current, good or not; a click leaves at that hour', () => {
    show(water(), 0, { departures, current: { from: at(0.25), windows: [{ from: at(2), to: at(3), longest: 0 }], longer: Array(200).fill(0), lock: null } as unknown as RouteCurrent })
    move(27)
    expect(tip()).toContain(formatWeekdayTime(at(2)))
    for (const text of ['LevelSustained', 'Sail40 %', 'WaterEnough', 'CurrentWith the boat']) expect(tip()).toContain(text)
    tap(27)
    expect(onChoose).toHaveBeenCalledWith(at(2))
    move(35)
    for (const text of ['WaterJust enough', 'Current1 h 00 min longer', 'Left out by the filters']) expect(tip()).toContain(text)
    fireEvent.pointerOut(document.querySelector('.depart-pick')!)
    expect(tip()).toBeNull()
  })
  it('good water and a fair current are not said where the box has no line for them', () => {
    show(undefined, 0, { departures })
    move(27)
    for (const text of ['Water', 'Current']) expect(tip()).not.toContain(text)
  })
  it('none by touch, or where no departure is known; a tap still leaves at the quarter', () => {
    show(undefined, 0, { departures })
    move(27, 'touch')
    expect(tip()).toBeNull()
    move(120)
    expect(tip()).toBeNull()
    tap(27.5)
    expect(onChoose).toHaveBeenCalledWith(at(2.75))
  })
})
