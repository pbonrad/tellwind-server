import { describe, expect, it } from 'vitest'
import { HOLD_MS, panGesture, panHours } from '../src/charts/pan.ts'

describe('panGesture', () => {
  it('a mouse pressed and moved sideways pans', () => {
    const g = panGesture('mouse', 100, 50, 0)
    expect(g.move(102, 50, 10)).toBe('pending')
    expect(g.move(90, 51, 20)).toBe('pan')
    expect(g.move(40, 80, 30)).toBe('pan')
    expect(g.dx).toBe(-60)
  })

  it('a mouse moved mostly up or down does nothing', () => {
    expect(panGesture('mouse', 100, 50, 0).move(101, 60, 10)).toBe('none')
  })

  it('a mouse never scrubs by resting', () => {
    expect(panGesture('mouse', 100, 50, 0).hold(HOLD_MS * 3)).toBe('pending')
  })

  it('a finger swiped sideways pans', () => {
    const g = panGesture('touch', 100, 50, 0)
    expect(g.move(105, 50, 50)).toBe('pending')
    expect(g.move(130, 53, 80)).toBe('pan')
  })

  it('a finger moving up or down is the page scrolling', () => {
    expect(panGesture('touch', 100, 50, 0).move(103, 70, 50)).toBe('none')
  })

  it('a finger held still, then slid, scrubs', () => {
    const g = panGesture('touch', 100, 50, 0)
    expect(g.hold(HOLD_MS - 1)).toBe('pending')
    expect(g.hold(HOLD_MS)).toBe('scrub')
    expect(g.move(200, 50, HOLD_MS + 100)).toBe('scrub')
  })

  it('a finger that starts moving only after resting scrubs too', () => {
    expect(panGesture('touch', 100, 50, 0).move(150, 50, HOLD_MS + 10)).toBe('scrub')
  })

  it('a finger lifted without moving stays a tap', () => {
    const g = panGesture('touch', 100, 50, 0)
    g.move(102, 51, 40)
    expect(g.state).toBe('pending')
  })

  it('a pen behaves like a finger', () => {
    expect(panGesture('pen', 0, 0, 0).hold(HOLD_MS)).toBe('scrub')
  })
})

describe('panHours', () => {
  // 600 px showing 12 hours: 50 px an hour
  it('dragging left is later, right is earlier', () => {
    expect(panHours(-150, 600, 12 * 3600)).toBe(3)
    expect(panHours(100, 600, 12 * 3600)).toBe(-2)
  })

  it('rounds to whole hours and never gives −0', () => {
    expect(panHours(-74, 600, 12 * 3600)).toBe(1)
    expect(panHours(-76, 600, 12 * 3600)).toBe(2)
    expect(Object.is(panHours(10, 600, 12 * 3600), 0)).toBe(true)
  })

  it('an empty plot moves nothing', () => {
    expect(panHours(-100, 0, 3600)).toBe(0)
  })
})
