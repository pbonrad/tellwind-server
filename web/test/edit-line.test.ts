import { describe, expect, it } from 'vitest'
import { append, cleaned, endPart, fixedPoints, insertAfter, lengthOf, middleAfter, movedOf, movePoint, redo, removePoint, reroute, sameLine, select, startDrawing, throughOf, undo, type Point } from '../src/planned/editLine.ts'

const A: Point = [10, 54]
const B: Point = [10, 54.1]
const C: Point = [10.2, 54.1]

describe('drawing a line', () => {
  it('adds, inserts, moves and removes points; every step can be undone and done again', () => {
    let d = append(append(startDrawing(), A), C)
    expect(append(d, C)).toBe(d) // the same place twice
    d = insertAfter(d, 0, B)
    expect(d).toMatchObject({ points: [A, B, C], selected: 1 })
    d = movePoint(d, 1, [10.05, 54.05])
    expect(d.points[1]).toEqual([10.05, 54.05])
    d = removePoint(select(d, 0), 0)
    expect(d).toMatchObject({ points: [[10.05, 54.05], C], selected: null })
    for (let i = 0; i < 5; i++) d = undo(d)
    expect(d.points).toEqual([])
    expect(undo(d)).toBe(d)
    for (let i = 0; i < 5; i++) d = redo(d)
    expect(d.points).toEqual([[10.05, 54.05], C])
    expect(redo(d)).toBe(d)
    expect(append(undo(d), A).future).toEqual([]) // a new step ends what could be redone
  })

  it('moving by keyboard is one step per point', () => {
    let d = startDrawing([A, B, C])
    for (let i = 1; i <= 5; i++) d = movePoint(d, 1, [10 + i / 1000, 54.1], true)
    d = movePoint(d, 2, [10.3, 54.1], true)
    expect(d.past).toHaveLength(2)
    expect(undo(undo(d)).points).toEqual([A, B, C])
  })

  it('rounds like the server and stays within 180°', () => {
    expect(startDrawing([[10.123456789, 54.1], [190, 1]]).points).toEqual([[10.123457, 54.1], [-170, 1]])
    expect(cleaned([A, A, B])).toEqual([A, B])
    expect(sameLine([A, B], [A, B])).toBe(true)
    expect(sameLine([A, B], [A, C])).toBe(false)
  })

  it('a way through one point: only up to the fixed points beside it; it moves, goes and comes back with its point', () => {
    const [E, F, G]: [Point, Point, Point] = [[10.4, 54.1], [10.5, 54.1], [10.6, 54.1]]
    let d = startDrawing([A, B, C, E, F, G])
    expect(fixedPoints(d)).toEqual([0, 5])
    // C was moved to the nearest water by the search
    const wet: Point = [10.21, 54.11]
    d = reroute(d, fixedPoints(d, 2), [[A, wet], [wet, F, G]], 2)
    expect(d).toMatchObject({ points: [A, wet, F, G], through: [wet], selected: null })
    expect(throughOf(d)).toEqual([1])
    // the next one leaves everything before the fixed point alone
    d = insertAfter(insertAfter(d, 0, B), 3, E)
    expect(fixedPoints(d, 4)).toEqual([2, 4, 5])
    const X: Point = [10.45, 54.2]
    d = reroute(d, [2, 4, 5], [[wet, X, E], [E, G]], 4)
    expect(d.points).toEqual([A, B, wet, X, E, G])
    expect(throughOf(d)).toEqual([2, 4])
    d = movePoint(d, 2, [10.25, 54.12])
    expect(throughOf(d)).toEqual([2, 4])
    // moved: not worked out there until asked for; as the edge of another part only one side is
    expect(movedOf(d)).toEqual([2])
    expect(movedOf(reroute(d, [2, 4, 5], [[d.points[2]!, E], [E, G]]))).toEqual([2])
    expect(movedOf(reroute(d, [0, 2, 4], [[A, d.points[2]!], [d.points[2]!, E]]))).toEqual([])
    expect(movedOf(undo(d))).toEqual([])
    expect(movedOf(movePoint(d, 1, [10.01, 54.1]))).toEqual([2])
    expect(throughOf(removePoint(d, 2))).toEqual([3])
    d = undo(undo(d))
    expect(throughOf(d)).toEqual([2])
    expect(throughOf(redo(d))).toEqual([2, 4])
    // the start moved to the nearest water is no point to pass
    expect(reroute(startDrawing([A, C]), [0, 1], [[B, C]])).toMatchObject({ points: [B, C], through: [] })
  })

  it('points set or moved by hand stay in a way worked out beside them; the whole route again does without (owner, 2026-12-25)', () => {
    const [E, F, G]: [Point, Point, Point] = [[10.4, 54.1], [10.5, 54.1], [10.6, 54.1]]
    const M: Point = [10.01, 54.12]
    let d = movePoint(startDrawing([A, B, C, E, F, G]), 1, M)
    d = movePoint(d, 4, [10.5, 54.2])
    // C and E were placed by the search, M and the fifth by hand
    expect(fixedPoints(d, 3)).toEqual([0, 1, 3, 4, 5])
    expect(fixedPoints(d)).toEqual([0, 5])
    const wet: Point = [10.5, 54.21]
    d = reroute(d, [0, 1, 3, 4, 5], [[A, M], [M, E], [E, wet], [wet, G]], 3)
    expect(d.points).toEqual([A, M, E, wet, G])
    expect(throughOf(d)).toEqual([2])
    // still by hand, where the search put it, for the next one
    expect(fixedPoints(insertAfter(d, 2, F), 3)).toEqual([2, 3, 4, 5])
    // made one to pass: no longer only by hand
    expect(throughOf(reroute(d, fixedPoints(d, 1), [[A, M], [M, E]], 1))).toEqual([1, 2])
    // the whole route again
    const again = reroute(d, fixedPoints(d), [[A, E], [E, G]])
    expect(again.points).toEqual([A, E, G])
    expect(again.byHand).toEqual([])
    expect(fixedPoints(undo(again), 1)).toEqual([0, 1, 2])
    expect(removePoint(d, 1).byHand).toEqual([wet])
  })

  it('an end moved: only the part beside it, further back the further it was moved (owner, 2026-12-28)', () => {
    // a point every 0.6 nm
    const line = Array.from({ length: 21 }, (_, i): Point => [10, 54 + i / 100])
    const end = line[20]!
    const moved = movePoint(startDrawing(line), 20, [10.002, 54.2])
    expect(endPart(moved, 'end', end)).toEqual([18, 20])
    expect(endPart(movePoint(startDrawing(line), 20, [10.1, 54.2]), 'end', end)![0]).toBeLessThan(14)
    expect(endPart(movePoint(startDrawing(line), 20, [11, 54.2]), 'end', end)).toEqual([0, 20])
    expect(endPart(movePoint(startDrawing(line), 0, [10.002, 54]), 'start', line[0]!)).toEqual([0, 2])
    // never past a point set by hand or one to pass
    expect(endPart(movePoint(movePoint(startDrawing(line), 19, [10.001, 54.19]), 20, [10.1, 54.2]), 'end', end)).toEqual([19, 20])
    expect(endPart(movePoint(startDrawing(line, [line[19]!]), 20, [10.1, 54.2]), 'end', end)).toEqual([19, 20])
    // moved onto the point before it: no way to look for
    expect(endPart(movePoint(startDrawing([A, B]), 1, [10, 54.0001]), 'end', B)).toBeNull()
  })

  it('length and half way', () => {
    expect(lengthOf([A, B]) / 1852).toBeCloseTo(6, 1)
    expect(lengthOf([A, B, C])).toBeCloseTo(lengthOf([A, B]) + lengthOf([B, C]), 6)
    expect(lengthOf([A])).toBe(0)
    expect(middleAfter([A, B], 0)).toEqual([10, 54.05])
    expect(middleAfter([A, B], 1)).toBeNull()
  })
})
