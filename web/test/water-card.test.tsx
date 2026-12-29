import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlannedRoute, RouteCurrent, RouteDepth, RouteWater } from '../src/api/schema.gen.ts'
import { formatTime, formatWeekdayTime } from '../src/format/time.ts'
import { bestCurrent, currentSays } from '../src/planned/current.ts'
import { WaterCard, waterSays } from '../src/planned/WaterCard.tsx'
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
const show = (w: RouteWater | undefined, h: number, more: Partial<Parameters<typeof WaterCard>[0]> = {}) =>
  render(<WaterCard pace={-1500} water={w} route={route} draft={1.8} reverse={false} departAt={at(h)} onChoose={onChoose} onShow={onShow} {...more} />)
/** In words, for the card and the dashboard. */
const says = (w: RouteWater, h: number, r = route) => waterSays({ water: w, route: r, draft: 1.8, reverse: false, departAt: at(h) })!
const next = (w: RouteWater, h: number) => says(w, h).next
const card = () => screen.queryByRole('region', { name: 'Water on the way' })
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
    expect([...document.querySelectorAll('.water-hours span')].map((e) => e.textContent)).toEqual(['Fri', '06', '12', '18'])
    const parts = document.querySelectorAll<HTMLElement>('.water-bar i')
    expect(parts).toHaveLength(1) // what is past is not on it
    const bar = document.querySelector<HTMLElement>('.water-bar')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    fireEvent.click(bar, { clientX: 30 })
    expect(onChoose).toHaveBeenCalledWith(at(26))
  })
})

describe('the water card (0.36.0)', () => {
  it('too little: only that and the bar, the box opens the place in "On the way" (owner 2026-12-27)', () => {
    const w = water({ passing: passing(8, [spot('tight', 1.9), spot('shallow', 1.37)]) })
    show(w, 8)
    expect(card()!.textContent).toMatch(/^Too little waterLeaveThu/)
    fireEvent.click(screen.getByRole('button', { name: 'On the way' }))
    expect(onShow).toHaveBeenCalledWith('shallow')
    // beside the blue parts too a tap leaves then (owner, 2026-12-29: only the parts was strange)
    const bar = document.querySelector<HTMLElement>('.water-bar')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    fireEvent.click(bar, { clientX: 85 })
    expect(onShow).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith(at(8.5))
  })
  it('the marks of another departure are not told as this one’s', () => {
    expect(says(water({ passing: passing(8, [spot('shallow', 1.3)]) }), 18).spot).toBeUndefined()
  })
  it('just enough, and far from both ends', () => {
    const far = { ...route, distance: 40_000 }
    const w = water({ passing: passing(10.5, [spot('tight', 2.04, 18_520)]) })
    show(w, 10.5, { route: far })
    expect(card()!.textContent).toMatch(/^Just enough waterLeaveThu/)
  })
  it('enough: only that, the bar says until when; a tap anywhere on it leaves then', () => {
    show(water(), 12)
    expect(card()!.textContent).toMatch(/^Enough waterLeaveThu/)
    expect(screen.queryByRole('button')).toBeNull()
    const bar = document.querySelector<HTMLElement>('.water-bar')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    fireEvent.click(bar, { clientX: 85 }) // 08:30: too little
    expect(onChoose).toHaveBeenLastCalledWith(at(8.5))
    fireEvent.click(bar, { clientX: 140 })
    expect(onChoose).toHaveBeenCalledWith(at(14))
  })
  it('too shallow where there is no tide: one line, the box opens the place in "On the way" (owner 2026-12-29: too much information)', () => {
    const shallow = { ...route, onTheWay: { depths: { tooShallow: 50, stretches: [{ ...spot('shallow', 0.8, 1237), length: 50 }] } } } as unknown as PlannedRoute
    show(water({ always: { distance: 1250, position: { latitude: 52.51, longitude: 5.43 }, depth: 0.8 } }), 12, { route: shallow, draft: 1.83 })
    expect(card()!.textContent).toBe('Too shallow near Lauwersoog')
    expect(document.querySelector('.water-bar')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'On the way' }))
    expect(onShow).toHaveBeenCalledWith('shallow')
  })
  it('all week too little: the times with the most water, hatched, the next of them for the dashboard (owner 2026-12-26)', () => {
    const most = [
      { from: at(11.5), to: at(12.5), best: at(12), depth: 1.62, depths: [1.55, 1.6, 1.62, 1.6, 1.55] },
      { from: at(24), to: at(25), best: at(24.5), depth: 1.5, depths: [1.45, 1.49, 1.5, 1.49, 1.45] },
    ]
    const never = water({ windows: [], atBest: 1.62, most, passing: passing(8, [spot('shallow', 0.9)]) })
    show(never, 8)
    expect(card()!.textContent).toMatch(/^Too little water all weekLeaveThu/)
    expect(document.querySelectorAll('.water-bar i[data-kind="most"]')).toHaveLength(1)
    // a tap leaves then, also beside the hatched parts
    const bar = document.querySelector<HTMLElement>('.water-bar')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    fireEvent.click(bar, { clientX: 120 })
    expect(onChoose).toHaveBeenCalledWith(at(12))
    fireEvent.click(bar, { clientX: 240 }) // its very end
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
    show(water({ windows: [], atBest: 1.62 }), 8)
    expect(card()!.textContent).toBe('Too little water all week')
    cleanup()
    show(water({ status: 'no_tide', windows: [] }), 8)
    expect(card()!.textContent).toContain('1.0 nm of this route. There is no tide gauge near enough')
    cleanup()
    for (const w of [undefined, water({ status: 'failed', windows: [] }), water({ windows: [{ from: at(0.25), to: at(168), kind: 'enough' }] }), water({ windows: [{ from: at(0.25), to: at(168), kind: 'tight' }] })]) show(w, 8)
    show(water(), 169)
    show(water(), 8, { draft: null })
    expect(card()).toBeNull()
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
  const bars = () => [...document.querySelectorAll('.water-day > .water-leave')].map((e) => e.textContent)
  it('with it, or how much longer and when next; "now" as the first quarter; nothing where it is not known', () => {
    expect(currentSays(current(), at(3))).toMatchObject({ fair: true, title: 'With the current', next: undefined, lock: null })
    expect(currentSays(current(), at(5.2))!.fair).toBe(true) // the window's last quarter
    expect(currentSays(current(), at(8))).toMatchObject({ fair: false, title: '1 h 25 min longer by the current', next: { from: at(14) } })
    expect(currentSays(current(), at(0.1))!.next!.from).toBe(at(2))
    expect(currentSays(current(), at(40))).toBeNull()
    expect(currentSays(undefined, at(3))).toBeNull()
    expect(currentSays(current({ from: null, longer: [], windows: [] }), at(3))).toBeNull()
  })
  it('only the current matters: one box with one bar, a tap on it leaves then', () => {
    show(undefined, 8, { current: current() })
    expect(screen.getByRole('region', { name: 'Current on the way' }).textContent).toContain('1 h 25 min longer by the current')
    expect(bars()).toEqual(['Leave'])
    expect(document.querySelectorAll('.water-bar i[data-kind="current"]')).toHaveLength(2)
    const bar = document.querySelector<HTMLElement>('.water-bar')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 240 }) as DOMRect
    fireEvent.click(bar, { clientX: 30 })
    expect(onChoose).toHaveBeenCalledWith(at(3))
    fireEvent.click(bar, { clientX: 80 }) // beside it
    expect(onChoose).toHaveBeenLastCalledWith(at(8))
  })
  it('water and current: still one box, a bar each over the same hours', () => {
    show(water(), 3, { current: current() })
    expect(screen.getByRole('region', { name: 'Water and current on the way' }).textContent).toMatch(/Enough waterCurrent saves 25 min/)
    expect(document.querySelectorAll('.water-card')).toHaveLength(1)
    expect(bars()).toEqual(['Water', 'Current', 'Leave'])
  })
  it('too shallow where no tide changes it, with a current: one box, one bar', () => {
    show(water({ always: spot('shallow', 1.4), windows: [] }), 3, { current: current(), route: { ...route, onTheWay: { depths: { tooShallow: 1852, stretches: [] } } } as unknown as PlannedRoute })
    expect(document.querySelectorAll('.water-card')).toHaveLength(1)
    expect(bars()).toEqual(['Leave'])
  })
  describe('the best departure (owner 2026-12-29)', () => {
    /** The fastest at 3:30 and 15:00. */
    const c = () => {
      const base = current()
      return { ...base, longer: base.longer.map((s, i) => ([13, 59].includes(i) ? 0 : s)) }
    }
    const best = (cur: RouteCurrent | undefined, w: RouteWater | undefined, h: number, start = D0) => bestCurrent(cur, w, at(h), start)
    it('the fastest of the bar’s 24 hours; of several as good the next one, or the chosen one', () => {
      expect([0.1, 2, 4.5, 8, 16, 20].map((h) => best(c(), undefined, h)!.depart)).toEqual([3.5, 3.5, 15, 15, 3.5, 3.5].map(at))
      expect(best(c(), undefined, 3.6)).toEqual({ depart: at(3.5), chosen: true })
      expect(best(undefined, undefined, 3)).toBeNull()
      expect(best(c(), undefined, 3, D0 + 48 * HOUR)).toBeNull()
    })
    it('not a good one that is nearer but slower (Lelystad to Oudeschild, 2026-12-29)', () => {
      const slower = { ...c(), longer: c().longer.map((s, i) => (i === 13 ? 600 : s)) }
      expect(best(slower, undefined, 1)!.depart).toBe(at(15))
    })
    it('only with enough water; just enough where there is no better; none without any', () => {
      const w = (from: number, to: number, kind: 'enough' | 'tight') => ({ from: at(from), to: at(to), kind })
      expect(best(c(), water({ windows: [w(4, 6, 'enough')] }), 3)!.depart).toBe(at(4))
      expect(best(c(), water({ windows: [w(2, 5, 'tight'), w(14, 17, 'enough')] }), 3)!.depart).toBe(at(15))
      expect(best(c(), water({ windows: [w(2, 5, 'tight')] }), 8)!.depart).toBe(at(3.5))
      expect(best(c(), water({ windows: [w(8, 10, 'enough')] }), 3)).toBeNull()
      expect(best(c(), water({ always: spot('shallow', 1.4), windows: [] }), 3)!.depart).toBe(at(3.5))
    })
    it('a button, also beside a good departure; the best one is called so', () => {
      for (const h of [2, 8]) {
        show(undefined, h, { current: c() })
        const best = at(h === 2 ? 3.5 : 15)
        fireEvent.click(screen.getByRole('button', { name: `Best with the current: leave ${formatTime(best)}` }))
        expect(onChoose).toHaveBeenLastCalledWith(best)
        cleanup()
      }
      show(undefined, 3.6, { current: c() })
      expect(screen.getByText('Best')).toBeTruthy()
      expect(screen.queryByRole('button')).toBeNull()
    })
  })
  it('what the current does to this passage, whether the departure is a good one or not', () => {
    for (const [pace, text] of [[-1500, 'Current saves 25 min'], [900, 'Current costs 15 min'], [120, 'Current evens out']] as const) {
      show(undefined, 8, { current: current(), pace })
      expect(screen.getByText(text)).toBeTruthy()
      expect(document.querySelector('.current-line')!.getAttribute('data-fair')).toBe('false')
      cleanup()
    }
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
