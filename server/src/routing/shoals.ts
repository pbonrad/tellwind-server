import type { Cardinal } from '../seamap/channels.ts'
import { LAND } from '../seascape/tiles.ts'
import { closed, distanceFrom, type Grid } from './grid.ts'
import { SHOAL } from './rules.ts'

interface P {
  x: number
  y: number
}

/**
 * The water inside the cardinal marks around a shoal (owner, 2026-12-25: Saint-Malo to Jersey led across the Plateau des
 * Minquiers, 3 to 4 km from the nearest marks, where the survey shows just enough water and the map no rock). Shallow
 * water close together is one shoal; each mark belongs to the nearest one on its dangerous side; what lies between three
 * or more marks of one shoal is avoided whatever its depth. Not one with a coast: its marks stand off headlands, with bays
 * and harbours between them. Those, and single marks, count by themselves (`CARDINAL_SIDE_M`).
 */
export function insideShoals(grid: Grid, marks: Cardinal[]): Set<number> {
  const inside = new Set<number>()
  if (marks.length < SHOAL.marks) return inside
  const { width, height, cellM, depth } = grid
  const away = distanceFrom(width, height, (i) => closed(depth[i]!) || depth[i]! < SHOAL.level, 255)
  const { shoal, land } = shoalsOf(grid, away)

  const own = new Map<number, P[]>()
  for (const { safe, place } of marks) {
    const at = grid.positionOf(place[0], place[1])
    let off = SHOAL.reach / cellM
    let nearest = -1
    for (let y = Math.max(0, Math.floor(at.y - off)); y < Math.min(height, at.y + off); y++) {
      for (let x = Math.max(0, Math.floor(at.x - off)); x < Math.min(width, at.x + off); x++) {
        if (away[y * width + x]) continue
        const [dx, dy] = [x + 0.5 - at.x, y + 0.5 - at.y]
        const far = Math.hypot(dx, dy)
        // y grows to the south
        const danger = safe === 'north' ? dy : safe === 'south' ? -dy : safe === 'east' ? -dx : dx
        if (far >= off || danger < far * SHOAL.side) continue
        off = far
        nearest = shoal[y * width + x]!
      }
    }
    if (nearest >= 0) own.set(nearest, [...(own.get(nearest) ?? []), at])
  }

  for (const [i, places] of own) {
    if (places.length < SHOAL.marks || land[i]! * cellM ** 2 > SHOAL.coast) continue
    const hull = hullOf(places)
    const [xs, ys] = [hull.map((p) => p.x), hull.map((p) => p.y)]
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.max(...ys)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(width, Math.max(...xs)); x++) {
        const middle = { x: x + 0.5, y: y + 0.5 }
        if (hull.every((p, k) => turn(p, hull[(k + 1) % hull.length]!, middle) > 0)) inside.add(y * width + x)
      }
    }
  }
  return inside
}

/** Which shoal each cell belongs to (−1: none), and how many cells of land each has. `away`: from shallow water, in tenths of a cell. */
function shoalsOf({ width, height, cellM, depth }: Grid, away: Uint8Array): { shoal: Int32Array; land: number[] } {
  const reach = Math.min(254, (SHOAL.gap / 2 / cellM) * 10)
  const shoal = new Int32Array(width * height).fill(-1)
  const land: number[] = []
  const stack: number[] = []
  for (let start = 0; start < shoal.length; start++) {
    if (shoal[start]! >= 0 || away[start]! > reach) continue
    const n = land.push(0) - 1
    shoal[start] = n
    stack.push(start)
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
      if (depth[i] === LAND) land[n]!++
      const x = i % width
      for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= shoal.length || shoal[j]! >= 0 || away[j]! > reach) continue
        shoal[j] = n
        stack.push(j)
      }
    }
  }
  return { shoal, land }
}

/** More than 0: `b` lies to one side of the way from `o` to `a`, less: to the other. */
const turn = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

/** The convex hull, its corners in order. */
function hullOf(places: P[]): P[] {
  const sorted = [...places].sort((a, b) => a.x - b.x || a.y - b.y)
  const half = (points: P[]) => {
    const out: P[] = []
    for (const p of points) {
      while (out.length > 1 && turn(out.at(-2)!, out.at(-1)!, p) <= 0) out.pop()
      out.push(p)
    }
    return out.slice(0, -1)
  }
  return [...half(sorted), ...half(sorted.reverse())]
}
