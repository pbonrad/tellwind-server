import { describe, expect, it } from 'vitest'
import { nextFollowMode } from '../src/map/BoatMap.tsx'

describe('map follow mode', () => {
  it('zooming keeps following the boat; dragging stops it; zooming turns "Show all" off', () => {
    expect(nextFollowMode('fit', 'zoom', true)).toBe('free')
    expect(nextFollowMode('follow', 'zoom', true)).toBe('follow')
    expect(nextFollowMode('fit', 'drag', true)).toBe('free')
    // a row of "On the way" clicked (2026-12-26): neither "Show all" nor following pulls the map back
    expect(nextFollowMode('fit', 'look', true)).toBe('free')
    expect(nextFollowMode('follow', 'look', true)).toBe('free')
    expect(nextFollowMode('follow', 'drag', true)).toBe('free')
    expect(nextFollowMode('free', 'zoom', true)).toBe('free') // looking around stays looking around
  })

  it('the buttons go back', () => {
    expect(nextFollowMode('free', 'followButton', true)).toBe('follow')
    expect(nextFollowMode('free', 'showAll', true)).toBe('fit')
    expect(nextFollowMode('follow', 'showAll', true)).toBe('fit')
  })

  it('without a boat position there is nothing to follow', () => {
    expect(nextFollowMode('fit', 'zoom', false)).toBe('free') // a track page: a refetch no longer undoes the zoom
    expect(nextFollowMode('free', 'followButton', false)).toBe('free')
  })
})
