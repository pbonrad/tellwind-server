import { distanceBetween } from '../map/geometry.ts'

/** [longitude, latitude] */
export type Point = [number, number]

/** A line being drawn or changed on the map: its points, the one selected, and the lines before and after for undo and redo. */
export interface Drawing {
  points: Point[]
  selected: number | null
  past: Point[][]
  future: Point[][]
  /** The point the last step moved by keyboard: the next key press belongs to the same step. */
  nudged: number | null
}

/** Six decimals (0.1 m), as the server compares lines; back into −180…180 where the map repeats. */
export const rounded = ([lon, lat]: readonly number[]): Point => {
  const x = lon! > 180 ? lon! - 360 : lon! < -180 ? lon! + 360 : lon!
  return [Math.round(x * 1e6) / 1e6, Math.round(lat! * 1e6) / 1e6]
}
const same = (a: Point | undefined, b: Point | undefined) => !!a && !!b && a[0] === b[0] && a[1] === b[1]

export const startDrawing = (points: readonly number[][] = []): Drawing => ({ points: points.map(rounded), selected: null, past: [], future: [], nudged: null })

const step = (d: Drawing, points: Point[], selected: number | null): Drawing => ({ points, selected, past: [...d.past, d.points], future: [], nudged: null })

/** A point after the last one; the same place twice adds nothing. */
export function append(d: Drawing, at: readonly number[]): Drawing {
  const p = rounded(at)
  return same(d.points.at(-1), p) ? d : step(d, [...d.points, p], null)
}

/** A point between `index` and the next one, selected. */
export const insertAfter = (d: Drawing, index: number, at: readonly number[]): Drawing =>
  step(d, [...d.points.slice(0, index + 1), rounded(at), ...d.points.slice(index + 1)], index + 1)

/** Half way to the next point (on the map's straight line); after the last one nothing. */
export function middleAfter(points: Point[], index: number): Point | null {
  const [a, b] = [points[index], points[index + 1]]
  return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null
}

export function movePoint(d: Drawing, index: number, to: readonly number[], byKey = false): Drawing {
  const p = rounded(to)
  if (!d.points[index] || same(d.points[index], p)) return d
  const points = d.points.map((x, i) => (i === index ? p : x))
  if (byKey && d.nudged === index) return { ...d, points, future: [] }
  return { ...step(d, points, index), nudged: byKey ? index : null }
}

export const removePoint = (d: Drawing, index: number): Drawing => (d.points[index] ? step(d, d.points.filter((_, i) => i !== index), null) : d)

export const replacePoints = (d: Drawing, points: Point[]): Drawing => step(d, points, null)

/** Another line in the place of the last step's: choosing between suggested routes stays one step to undo. */
export const swapPoints = (d: Drawing, points: Point[]): Drawing => ({ ...d, points, selected: null, future: [], nudged: null })

export const select = (d: Drawing, index: number | null): Drawing => (d.selected === index ? d : { ...d, selected: index, nudged: null })

export function undo(d: Drawing): Drawing {
  const before = d.past.at(-1)
  return before ? { points: before, selected: null, past: d.past.slice(0, -1), future: [d.points, ...d.future], nudged: null } : d
}

export function redo(d: Drawing): Drawing {
  const [after, ...future] = d.future
  return after ? { points: after, selected: null, past: [...d.past, d.points], future, nudged: null } : d
}

/** Points without one placed on its neighbour (a point dragged onto the next): what is saved. */
export const cleaned = (points: Point[]): Point[] => points.filter((p, i) => !same(points[i - 1], p))

export const sameLine = (a: Point[], b: Point[]): boolean => a.length === b.length && a.every((p, i) => same(p, b[i]))

/** m */
export const lengthOf = (points: Point[]): number =>
  points.slice(1).reduce((sum, b, i) => sum + distanceBetween(points[i]![1], points[i]![0], b[1], b[0]), 0)
