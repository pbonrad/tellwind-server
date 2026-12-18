import { describe, expect, it } from 'vitest'
import { BADGE_GAP, BADGE_GAPS, BOAT_BADGE_GAP, badgeOffset, badgePlaces, badgeRect, boatBadgeSides, overlaps, placeBadges, placeBoatBadge, preferredSides } from '../src/map/badgePlacement.ts'

const DEG = Math.PI / 180
const box = { width: 800, height: 600 }

describe('route markers beside the line (2026-12-18)', () => {
  it('across the course: right or left of a north–south line, above or below an east–west one', () => {
    expect(preferredSides(0)).toEqual(['right', 'left', 'above', 'below'])
    expect(preferredSides(170 * DEG)).toEqual(['right', 'left', 'above', 'below'])
    expect(preferredSides(80 * DEG)).toEqual(['above', 'below', 'right', 'left'])
    expect(preferredSides(260 * DEG)).toEqual(['above', 'below', 'right', 'left'])
    expect(preferredSides(null)[0]).toBe('above')
  })

  it('the rect keeps the gap to the place on every side', () => {
    expect(badgeRect(100, 100, 120, 20, 'right')).toEqual({ x0: 100 + BADGE_GAP, y0: 90, x1: 100 + BADGE_GAP + 120, y1: 110 })
    expect(badgeRect(100, 100, 120, 20, 'left')).toEqual({ x0: 100 - BADGE_GAP - 120, y0: 90, x1: 100 - BADGE_GAP, y1: 110 })
    expect(badgeRect(100, 100, 120, 20, 'above')).toEqual({ x0: 40, y0: 100 - BADGE_GAP - 20, x1: 160, y1: 100 - BADGE_GAP })
    expect(badgeRect(100, 100, 120, 20, 'below')).toEqual({ x0: 40, y0: 100 + BADGE_GAP, x1: 160, y1: 100 + BADGE_GAP + 20 })
  })

  it('the first side that fits; the other one at the map’s edge', () => {
    const places = badgePlaces(preferredSides(0))
    expect(placeBadges([{ x: 400, y: 300, w: 120, h: 20, places }], box)).toEqual([{ side: 'right', gap: BADGE_GAP }])
    expect(placeBadges([{ x: 750, y: 300, w: 120, h: 20, places }], box)).toEqual([{ side: 'left', gap: BADGE_GAP }])
  })

  it('a badge never covers one placed before it: it takes another side, or the marker is hidden', () => {
    const places = badgePlaces(preferredSides(0), [BADGE_GAP])
    const items = [
      { x: 400, y: 300, w: 120, h: 20, places },
      { x: 400, y: 310, w: 120, h: 20, places },
      { x: 400, y: 305, w: 120, h: 20, places: badgePlaces(['right', 'left'], [BADGE_GAP]) },
    ]
    const placed = placeBadges(items, box)
    expect(placed.map((p) => p?.side ?? null)).toEqual(['right', 'left', null])
  })

  it('keeps clear of the outlined boat and its badge', () => {
    const places = badgePlaces(preferredSides(0))
    const boatBadge = { x0: 420, y0: 290, x1: 540, y1: 310 }
    expect(placeBadges([{ x: 400, y: 300, w: 120, h: 20, places }], box, [boatBadge])).toEqual([{ side: 'left', gap: BADGE_GAP }])
    expect(overlaps(badgeRect(400, 300, 120, 20, 'left'), boatBadge)).toBe(false)
  })

  it('a place off the map has no side', () => {
    expect(placeBadges([{ x: -50, y: 300, w: 120, h: 20, places: badgePlaces(['left']) }], box)).toEqual([null])
  })

  it('beside a sloping line a wide badge moves further out instead of hiding (0.20)', () => {
    // every side at the near gap first, then a little further out
    expect(badgePlaces(['above', 'below']).slice(0, 3)).toEqual([
      { side: 'above', gap: BADGE_GAP },
      { side: 'below', gap: BADGE_GAP },
      { side: 'above', gap: BADGE_GAPS[1] },
    ])
    // a line through (400, 300) falling 0.25 px a px (about 14°): a 110 px badge above or below covers it at its far
    // end at the near gap, clear from the line further out
    const onLine = (r: ReturnType<typeof badgeRect>) => {
      for (let x = r.x0 + 2; x <= r.x1 - 2; x++) {
        const y = 300 + 0.25 * (x - 400)
        if (y > r.y0 + 2 && y < r.y1 - 2) return true
      }
      return false
    }
    const clear = badgePlaces(preferredSides(80 * DEG)).filter((p) => !onLine(badgeRect(400, 300, 110, 20, p.side, p.gap)))
    expect(clear.every((p) => p.gap > BADGE_GAP)).toBe(true)
    expect(placeBadges([{ x: 400, y: 300, w: 110, h: 20, places: clear }], box)).toEqual([{ side: 'above', gap: 20 }])
  })

  it("the outlined boat's badge by the same logic: across its course, right where it has none", () => {
    expect(boatBadgeSides(null)[0]).toBe('right')
    expect(boatBadgeSides(90 * DEG)[0]).toBe('above')
    const never = () => false
    expect(placeBoatBadge(400, 300, 120, 20, boatBadgeSides(0), box, [], never)).toBe('right')
    // the map's edge: the other side
    expect(placeBoatBadge(750, 300, 120, 20, boatBadgeSides(0), box, [], never)).toBe('left')
    // its centre for `Marker.setOffset`
    expect(badgeOffset(120, 20, 'right', BOAT_BADGE_GAP)).toEqual([BOAT_BADGE_GAP + 60, 0])
    expect(badgeOffset(120, 20, 'above', BOAT_BADGE_GAP)).toEqual([0, -BOAT_BADGE_GAP - 10])
  })

  it("the outlined boat's badge keeps off the line and the pins, a pin counting more; it always shows", () => {
    const sides = boatBadgeSides(0)
    const rightOfBoat = badgeRect(400, 300, 120, 20, 'right', BOAT_BADGE_GAP)
    const lineRight = (r: ReturnType<typeof badgeRect>) => overlaps(r, rightOfBoat)
    expect(placeBoatBadge(400, 300, 120, 20, sides, box, [], lineRight)).toBe('left')
    // a pin on the left: on the line rather than over the pin
    const pinLeft = { x0: 300, y0: 290, x1: 322, y1: 320 }
    expect(placeBoatBadge(400, 300, 120, 20, ['right', 'left'], box, [pinLeft], lineRight)).toBe('right')
    // nothing fits: still a side
    expect(placeBoatBadge(400, 300, 120, 20, sides, box, [{ x0: 0, y0: 0, x1: 800, y1: 600 }], () => true)).toBe('right')
  })
})
