import { describe, expect, it } from 'vitest'
import { progressText, sailedOf } from '../src/planned/PassageProgress.tsx'
import type { SearchProgress } from '../src/planned/queries.ts'

const at = (now: Omit<NonNullable<SearchProgress['now']>, 'line'> | null, leg = 0, legs = 1): SearchProgress => ({ leg, legs, now: now && { ...now, line: null }, lines: [] })

describe('how far a suggestion is', () => {
  it('one search has nothing to count', () => {
    expect(sailedOf(at(null))).toBeNull()
    expect(progressText(at(null))).toBe('Looking for a way…')
    // nor once it has a line
    const search = at({ step: 'search', done: 0, of: 1, place: null })
    expect(sailedOf(search)).toBeNull()
    expect(progressText(search)).toBe('Looking for a way…')
  })
  it('the boat never goes back from step to step, nor arrives before the route is there', () => {
    const steps = [at({ step: 'plan', done: 0, of: 1, place: null }), ...[0, 1, 2, 3].map((done) => at({ step: 'parts', done, of: 3, place: null })), at({ step: 'smoothing', done: 0, of: 2, place: null }), at({ step: 'smoothing', done: 2, of: 2, place: null }), at({ step: 'depths', done: 0, of: 1, place: null })]
    const sailed = steps.map((s) => sailedOf(s)!.sailed)
    expect(sailed).toEqual(sailed.toSorted((a, b) => a - b))
    expect(sailed[0]).toBe(0)
    expect(sailed.at(-1)).toBeLessThan(1)
    // the last part done, the next step not yet begun
    expect(progressText(steps[4]!)).toBe('Working out the way…')
    // with the sea it crosses (owner, 2026-12-31)
    expect(progressText(at({ step: 'parts', done: 1, of: 5, place: 'English Channel' }))).toBe('Crossing the English Channel…')
    expect(progressText(at({ step: 'parts', done: 1, of: 5, place: 'Dublin Bay' }))).toBe('Crossing Dublin Bay…')
  })
  it('by way of points to pass: each way between two counts as a part', () => {
    const second = at({ step: 'parts', done: 1, of: 2, place: null }, 1, 3)
    expect(progressText(second)).toBe('Working out the way…')
    expect(sailedOf(second)!.sailed).toBeCloseTo((1 + 0.44) / 3)
    expect(sailedOf(second)!.marks.map((m) => m.done)).toEqual([true, false])
  })
})
