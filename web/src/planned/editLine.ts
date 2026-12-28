import { distanceBetween } from '../map/geometry.ts'

/** [longitude, latitude] */
export type Point = [number, number]

type Line = Pick<Drawing, 'points' | 'through' | 'moved' | 'byHand'>

/** A line being drawn or changed on the map: its points, the one selected, and the lines before and after for undo and redo. */
export interface Drawing {
  points: Point[]
  /** Points a suggested route has to pass ("Route through here"), by their place: those the line still has count (`throughOf`). */
  through: Point[]
  /** Those of them moved since the way there was worked out: the lines beside them are straight. */
  moved: Point[]
  /** Points set or moved by hand: a way worked out beside them goes through them (owner, 2026-12-25). Not saved. */
  byHand: Point[]
  selected: number | null
  past: Line[]
  future: Line[]
  /** The point the last step moved by keyboard: the next key press belongs to the same step. */
  nudged: number | null
}

/** Six decimals (0.1 m), as the server compares lines; back into −180…180 where the map repeats. */
export const rounded = ([lon, lat]: readonly number[]): Point => {
  const x = lon! > 180 ? lon! - 360 : lon! < -180 ? lon! + 360 : lon!
  return [Math.round(x * 1e6) / 1e6, Math.round(lat! * 1e6) / 1e6]
}
const same = (a: Point | undefined, b: Point | undefined) => !!a && !!b && a[0] === b[0] && a[1] === b[1]

export const startDrawing = (points: readonly number[][] = [], through: readonly number[][] = []): Drawing => ({ points: points.map(rounded), through: through.map(rounded), moved: [], byHand: [], selected: null, past: [], future: [], nudged: null })

const lineOf = ({ points, through, moved, byHand }: Drawing): Line => ({ points, through, moved, byHand })

const step = (d: Drawing, points: Point[], selected: number | null, marks: Partial<Omit<Line, 'points'>> = {}): Drawing => ({ ...lineOf(d), ...marks, points, selected, past: [...d.past, lineOf(d)], future: [], nudged: null })

/** A point after the last one; the same place twice adds nothing. */
export function append(d: Drawing, at: readonly number[]): Drawing {
  const p = rounded(at)
  return same(d.points.at(-1), p) ? d : step(d, [...d.points, p], null, { byHand: [...d.byHand, p] })
}

/** A point between `index` and the next one, selected. */
export const insertAfter = (d: Drawing, index: number, at: readonly number[]): Drawing =>
  step(d, [...d.points.slice(0, index + 1), rounded(at), ...d.points.slice(index + 1)], index + 1, { byHand: [...d.byHand, rounded(at)] })

/** Half way to the next point (on the map's straight line); after the last one nothing. */
export function middleAfter(points: Point[], index: number): Point | null {
  const [a, b] = [points[index], points[index + 1]]
  return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null
}

export function movePoint(d: Drawing, index: number, to: readonly number[], byKey = false): Drawing {
  const p = rounded(to)
  if (!d.points[index] || same(d.points[index], p)) return d
  const points = d.points.map((x, i) => (i === index ? p : x))
  // one to pass stays one where it goes, but the way there is no longer worked out
  const old = d.points[index]
  const passed = throughOf(d).includes(index)
  const through = d.through.map((x) => (same(x, old) ? p : x))
  const moved = passed ? [...d.moved.filter((x) => !same(x, old)), p] : d.moved
  const byHand = passed ? d.byHand : [...d.byHand.filter((x) => !same(x, old)), p]
  if (byKey && d.nudged === index) return { ...d, points, through, moved, byHand, future: [] }
  return { ...step(d, points, index, { through, moved, byHand }), nudged: byKey ? index : null }
}

export function removePoint(d: Drawing, index: number): Drawing {
  const gone = d.points[index]
  if (!gone) return d
  const without = (list: Point[]) => list.filter((p) => !same(p, gone))
  return step(d, d.points.filter((_, i) => i !== index), null, { through: without(d.through), moved: without(d.moved), byHand: without(d.byHand) })
}

export const replacePoints = (d: Drawing, points: Point[]): Drawing => step(d, points, null)

/** At most so many points to pass (the contract's `RouteThrough`). */
export const MOST_THROUGH = 25

/** Which points between the ends have to be passed. */
export const throughOf = ({ points, through }: Pick<Drawing, 'points' | 'through'>): number[] =>
  points.flatMap((p, i) => (i > 0 && i < points.length - 1 && !same(points[i - 1], p) && through.some((x) => same(x, p)) ? [i] : []))

/** Those of them moved since the way there was worked out. */
export const movedOf = (d: Drawing): number[] => throughOf(d).filter((i) => d.moved.some((p) => same(p, d.points[i])))

/**
 * The fixed points: both ends and those to pass. With `index` what is worked out again for that one: from the fixed point
 * before it to the one after it, by way of the points set by hand between them.
 */
export function fixedPoints(d: Pick<Drawing, 'points' | 'through' | 'byHand'>, index?: number): number[] {
  const all = [0, ...throughOf(d), d.points.length - 1]
  if (index === undefined) return all
  const [before, after] = [all.findLast((i) => i < index)!, all.find((i) => i > index)!]
  const between = d.points.flatMap((p, i) => (i > before && i < after && (i === index || (!same(d.points[i - 1], p) && d.byHand.some((x) => same(x, p)))) ? [i] : []))
  return [before, ...between, after]
}

/** The way to a moved end is worked out again from at least so far back (m) … */
const BACK_M = 1852
/** … or so many times as far as it was moved. */
const BACK_TIMES = 2
/** Places nearer than this (m) have no way between them to look for. */
export const APART_M = 200

export type End = 'start' | 'end'

/**
 * What is worked out again once an end was moved away from `from`: only the part beside it (owner, 2026-12-28), further back
 * the further it was moved, and never past a point to pass or one set by hand. Null: nothing to look for.
 */
export function endPart(d: Pick<Drawing, 'points' | 'through' | 'byHand'>, end: End, from: Point): [number, number] | null {
  const { points } = d
  const last = points.length - 1
  if (last < 1) return null
  const [own, other, inward] = end === 'end' ? [last, 0, -1] : [0, last, 1]
  const back = Math.max(BACK_M, BACK_TIMES * lengthOf([from, points[own]!]))
  const through = throughOf(d)
  let i = own + inward
  let along = lengthOf([from, points[i]!])
  while (i !== other && along < back && !through.includes(i) && !d.byHand.some((p) => same(p, points[i]))) {
    along += lengthOf([points[i]!, points[i + inward]!])
    i += inward
  }
  if (lengthOf([points[i]!, points[own]!]) < APART_M) return null
  return end === 'end' ? [i, own] : [own, i]
}

/**
 * The line with new ways between fixed points: `ways[k]` from point `at[k]` to `at[k + 1]`. Those points stay what they
 * are, where the ways have them (on the nearest water that fits), and `pass` is one to pass from now on; whatever else lay
 * between them is gone, the rest stays.
 */
export function reroute(d: Drawing, at: number[], ways: Point[][], pass?: number): Drawing {
  const points = cleaned([...d.points.slice(0, at[0]), ...ways.flat(), ...d.points.slice(at.at(-1)! + 1)])
  const met = [ways[0]![0]!, ...ways.map((w) => w.at(-1)!)]
  const passed = new Set(throughOf(d))
  if (pass !== undefined) passed.add(pass)
  const replaced = d.points.slice(at[0], at.at(-1)! + 1)
  const outside = (list: Point[]) => list.filter((p) => !replaced.some((x) => same(x, p)))
  const through = [...outside(d.through), ...met.filter((_, k) => passed.has(at[k]!))]
  const byHand = [...outside(d.byHand), ...met.filter((_, k) => !passed.has(at[k]!) && d.byHand.some((p) => same(p, d.points[at[k]!])))]
  // at both edges only one side was worked out: moved before, they still are
  const edges = [0, at.length - 1].filter((k) => d.moved.some((p) => same(p, d.points[at[k]!])))
  const moved = [...outside(d.moved), ...edges.map((k) => met[k]!)]
  return step(d, points, null, { through, moved, byHand })
}

/** Another line in the place of the last step's: choosing between suggested routes stays one step to undo. */
export const swapPoints = (d: Drawing, points: Point[]): Drawing => ({ ...d, points, selected: null, future: [], nudged: null })

export const select = (d: Drawing, index: number | null): Drawing => (d.selected === index ? d : { ...d, selected: index, nudged: null })

export function undo(d: Drawing): Drawing {
  const before = d.past.at(-1)
  return before ? { ...before, selected: null, past: d.past.slice(0, -1), future: [lineOf(d), ...d.future], nudged: null } : d
}

export function redo(d: Drawing): Drawing {
  const [after, ...future] = d.future
  return after ? { ...after, selected: null, past: [...d.past, lineOf(d)], future, nudged: null } : d
}

/** Points without one placed on its neighbour (a point dragged onto the next): what is saved. */
export const cleaned = (points: Point[]): Point[] => points.filter((p, i) => !same(points[i - 1], p))

export const sameLine = (a: Point[], b: Point[]): boolean => a.length === b.length && a.every((p, i) => same(p, b[i]))

/** m */
export const lengthOf = (points: Point[]): number =>
  points.slice(1).reduce((sum, b, i) => sum + distanceBetween(points[i]![1], points[i]![0], b[1], b[0]), 0)
