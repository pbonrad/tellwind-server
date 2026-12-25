import { describe, expect, it } from 'vitest'
import { append, cleaned, insertAfter, lengthOf, middleAfter, movePoint, redo, removePoint, sameLine, select, startDrawing, undo, type Point } from '../src/planned/editLine.ts'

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

  it('length and half way', () => {
    expect(lengthOf([A, B]) / 1852).toBeCloseTo(6, 1)
    expect(lengthOf([A, B, C])).toBeCloseTo(lengthOf([A, B]) + lengthOf([B, C]), 6)
    expect(lengthOf([A])).toBe(0)
    expect(middleAfter([A, B], 0)).toEqual([10, 54.05])
    expect(middleAfter([A, B], 1)).toBeNull()
  })
})
