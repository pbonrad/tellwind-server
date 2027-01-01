import { describe, expect, it } from 'vitest'
import { countsOf, Reasons, WHY } from '../src/routing/reasons.ts'
import { ACROSS_ROW, IN_FAIRWAY, IN_ROW, OVER_BAR, RESTRICTED } from '../src/routing/rules.ts'

/** Which reason counts in a cell that has several. */
describe('the reasons of a cell', () => {
  const counts = (...why: (keyof typeof WHY)[]) => countsOf(why.reduce((sum, w) => sum | WHY[w], 0))

  it('one counts, whichever was noted first', () => {
    expect(countsOf(0)).toBeNull()
    expect(counts('inFairway', 'closeToMark')).toBe('closeToMark')
    expect(counts('inRow', 'restricted')).toBe('restricted')
    expect(counts('restricted', 'acrossRow')).toBe('acrossRow')
    expect(counts('behindBank', 'openFairway', 'nearBar')).toBe('nearBar')
  })

  it('a row to go round has no gap: not beside a cardinal mark, nor at a fairway\'s edge', () => {
    expect(counts('dangerSide', 'acrossRow')).toBe('acrossRow')
    expect(counts('dangerSide', 'behindMark')).toBe('behindMark')
    expect(counts('edge', 'acrossRow')).toBe('acrossRow')
    expect(counts('edge', 'acrossRow', 'restricted')).toBe('acrossRow')
    expect(counts('edge', 'restricted')).toBe('restricted')
  })

  it('every reason has a price, a bar that of the moment; nothing is left of the time before', () => {
    const [reasons, slow] = [new Reasons(5), new Uint8Array(5)]
    reasons.add(0, 'inFairway')
    reasons.add(1, 'inFairway')
    reasons.add(1, 'dangerSide')
    reasons.add(2, 'edge')
    reasons.add(3, 'behindMark')
    reasons.add(4, 'bar')
    for (const overBar of OVER_BAR) {
      reasons.settle(slow, overBar)
      expect([...slow]).toEqual([IN_FAIRWAY, RESTRICTED, IN_ROW, ACROSS_ROW, overBar.on])
    }
    reasons.clear()
    reasons.settle(slow, null)
    expect([...slow]).toEqual([0, 0, 0, 0, 0])
  })
})
