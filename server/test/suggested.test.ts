import { describe, expect, it } from 'vitest'
import { backInTime, secondsTo, suggestedStops } from '../src/planned/suggested.ts'
import type { Passed } from '../src/routing/canals.ts'

/** 10 km due north, a bridge out of service in its middle. */
const line: [number, number][] = [[5, 52], [5, 52.09]]
const NOW = new Date('2026-12-27T12:00:00Z')
const passed = (until: string | null): Passed => ({
  canals: 0, narrow: 0, locks: [{ name: 'Lock' }], closedLocks: [],
  bridges: [{ name: 'Bridge', verdict: 'mustOpen', clearance: 1, closure: { effect: 'noService', from: new Date('2026-02-05'), until: until ? new Date(until) : null }, at: [5.0001, 52.045] }],
})

describe('the time of a suggested route (0.37)', () => {
  it('at the planning speed, with its locks and bridges as "On the way" has them, else as the search counted', () => {
    const way = { locks: [], bridges: [{ id: '1', distance: 5000, verdict: 'mustOpen' }, { id: '2', distance: 5200, verdict: 'mustOpen' }] } as unknown as Parameters<typeof suggestedStops>[0]
    expect(secondsTo(10_000, 2.5, suggestedStops(way, null, 10_000))).toBe(4000 + 600)
    expect(secondsTo(10_000, 2.5, suggestedStops(null, passed(null), 10_000))).toBe(4000 + 600 + 1200)
    expect(secondsTo(10_000, 2.5, suggestedStops(null, null, 10_000))).toBe(4000)
  })

  it('back in service before the boat gets there: about 33 minutes to the bridge', () => {
    const back = (until: string | null) => backInTime({ line, passed: passed(until) }, 2.5, [], NOW)
    expect(back('2026-12-27T12:30:00Z')).toBe(true)
    expect(back('2026-12-27T12:40:00Z')).toBe(false)
    expect(back(null)).toBe(false)
  })
})
