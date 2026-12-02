import { describe, expect, it } from 'vitest'
import { nextFollowMode } from '../src/map/BoatMap.tsx'

describe('map follow mode', () => {
  it('zooming keeps following the boat; only dragging stops it', () => {
    expect(nextFollowMode('fit', 'zoom', true)).toBe('follow')
    expect(nextFollowMode('follow', 'zoom', true)).toBe('follow')
    expect(nextFollowMode('fit', 'drag', true)).toBe('free')
    expect(nextFollowMode('follow', 'drag', true)).toBe('free')
    expect(nextFollowMode('free', 'zoom', true)).toBe('free') // looking around stays looking around
  })

  it('the buttons go back', () => {
    expect(nextFollowMode('free', 'followButton', true)).toBe('follow')
    expect(nextFollowMode('free', 'showAll', true)).toBe('fit')
    expect(nextFollowMode('follow', 'showAll', true)).toBe('fit')
  })

  it('without a boat position there is nothing to follow', () => {
    expect(nextFollowMode('fit', 'zoom', false)).toBe('fit')
    expect(nextFollowMode('free', 'followButton', false)).toBe('free')
  })
})
