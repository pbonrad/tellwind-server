/**
 * Where the topic's markers along a planned route put their badge (2026-12-18, owner's decision): a dot on the line
 * at the place and the badge beside it, across the route's course there, so it no longer covers the line's level
 * colours. Pure, in screen pixels; the map never rotates, so up is north.
 */
export type BadgeSide = 'right' | 'left' | 'above' | 'below'

export interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Pixels from the place to the badge's near edge (room for the dot and the badge's tail). */
export const BADGE_GAP = 10
/** The same for the outlined boat's badge: clear of the boat (32 px). */
export const BOAT_BADGE_GAP = 20

/**
 * The sides to try, best first: across the course (a course mostly north or south: right, then left; mostly east or
 * west: above, then below), then along it. Without a course: above first, as the outlined boat's badge reads.
 */
export function preferredSides(direction: number | null): BadgeSide[] {
  if (direction === null) return ['above', 'right', 'left', 'below']
  return Math.abs(Math.cos(direction)) >= Math.abs(Math.sin(direction)) ? ['right', 'left', 'above', 'below'] : ['above', 'below', 'right', 'left']
}

/**
 * The outlined boat's badge (2026-12-18, owner's wish: the same logic as the markers'): across its course, right
 * first where it has none (where it always was).
 */
export function boatBadgeSides(direction: number | null): BadgeSide[] {
  return direction === null ? ['right', 'left', 'above', 'below'] : preferredSides(direction)
}

/** The badge's rect (`w` × `h`) on `side` of the place at `x`, `y`, `gap` px away. */
export function badgeRect(x: number, y: number, w: number, h: number, side: BadgeSide, gap = BADGE_GAP): Rect {
  switch (side) {
    case 'right':
      return { x0: x + gap, y0: y - h / 2, x1: x + gap + w, y1: y + h / 2 }
    case 'left':
      return { x0: x - gap - w, y0: y - h / 2, x1: x - gap, y1: y + h / 2 }
    case 'above':
      return { x0: x - w / 2, y0: y - gap - h, x1: x + w / 2, y1: y - gap }
    case 'below':
      return { x0: x - w / 2, y0: y + gap, x1: x + w / 2, y1: y + gap + h }
  }
}

/** Where a badge's centre lies from its place, for a marker anchored at its centre (`Marker.setOffset`). */
export function badgeOffset(w: number, h: number, side: BadgeSide, gap: number): [number, number] {
  const r = badgeRect(0, 0, w, h, side, gap)
  return [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]
}

export const insideBox = (r: Rect, box: { width: number; height: number }): boolean => r.x0 >= 0 && r.y0 >= 0 && r.x1 <= box.width && r.y1 <= box.height

/**
 * The outlined boat's badge: the first of `sides` inside the map clear of the line (`onLine`) and of `avoid` (the
 * pins); failing that the first clear of the pins, then of the line, then any inside the map, then the first. It
 * always shows: it is the moment the page is about.
 */
export function placeBoatBadge(
  x: number,
  y: number,
  w: number,
  h: number,
  sides: BadgeSide[],
  box: { width: number; height: number },
  avoid: Rect[],
  onLine: (r: Rect) => boolean,
): BadgeSide {
  const rects = sides.map((side) => ({ side, r: badgeRect(x, y, w, h, side, BOAT_BADGE_GAP) }))
  const inside = rects.filter((c) => insideBox(c.r, box))
  const clearOfPins = inside.filter((c) => !avoid.some((a) => overlaps(c.r, a)))
  const clearOfLine = inside.filter((c) => !onLine(c.r))
  return (clearOfPins.find((c) => clearOfLine.includes(c)) ?? clearOfPins[0] ?? clearOfLine[0] ?? inside[0] ?? rects[0]!).side
}

export const overlaps = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

export interface BadgeToPlace {
  x: number
  y: number
  w: number
  h: number
  /** Best first (`preferredSides`, only those clear of the line: the caller asks the drawn map). */
  sides: BadgeSide[]
}

/**
 * A side per badge, along the route: the first of its `sides` whose rect lies inside the map (`width` × `height`)
 * and overlaps neither a badge placed before nor anything in `avoid` (the outlined boat and its badge); null where
 * none does (the marker is hidden).
 */
export function placeBadges(items: BadgeToPlace[], box: { width: number; height: number }, avoid: Rect[] = []): (BadgeSide | null)[] {
  const taken = [...avoid]
  return items.map((it) => {
    for (const side of it.sides) {
      const r = badgeRect(it.x, it.y, it.w, it.h, side)
      if (!insideBox(r, box)) continue
      if (taken.some((t) => overlaps(r, t))) continue
      taken.push(r)
      return side
    }
    return null
  })
}
