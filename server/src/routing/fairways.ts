import { closed, distanceFrom, DOUBTFUL } from './grid.ts'
import { SPARE_M } from '../seascape/along.ts'
import { legOver } from './draw.ts'
import type { Router } from './router.ts'
import type { Reasons } from './reasons.ts'
import { FAIRWAY_M, LEFT } from './rules.ts'

/** From one gate of a wide fairway to the next (seamap/channels.ts). */
export interface WideLeg {
  a: [number, number]
  b: [number, number]
  /** From the middle to the marks (m). */
  half: number
}

/** The middle of a fairway from one gate to the next, in cells. */
interface Middle {
  ax: number
  ay: number
  dx: number
  dy: number
  half: number
}

interface Leg extends Middle {
  length: number
  /** The route goes along it. */
  along: boolean
}

const MAPPED = 1
const BUOYED = 2

/** The nearest place on a leg's middle, and how far off it is (cells). */
function beside({ ax, ay, dx, dy }: Middle, x: number, y: number): { off: number; x: number; y: number } {
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
  const at = { x: ax + t * dx, y: ay + t * dy }
  return { ...at, off: Math.hypot(at.x - x, at.y - y) }
}

/**
 * Fairways too wide for a channel (0.37, owner, 2026-12-27): inside the buoys rather than outside of them
 * (Den Helder to Harlingen: through an unmarked gully beside the Texelstroom), on no side in particular: a route is sailed both ways, and keeping to starboard
 * is the skipper's (owner, 2026-12-28). A line found tells which ones the route goes along (`follow`): it is searched again. A gully that a bank parts from such a fairway is dear however deep: gullies move, and nobody marks them.
 */
export class Fairways {
  readonly #router: Router
  readonly #draft: number
  #known = ''
  #legs: Leg[] = []
  /** Cells between the marks, and the nearest leg. */
  readonly #inside = new Map<number, Leg>()
  /** Cells in a gully, with a bank between them and the nearest leg. */
  readonly #behind = new Map<number, Leg>()
  /** Cells inside a fairway mapped as an area, of any width (seamap/fairway-areas.ts), and those of them near a danger. */
  readonly #mapped: Set<number>
  readonly #near: Set<number>
  /** By cell: in one of them, or beside a leg of `#buoyed`; 0: neither, as nearly all are. */
  readonly #held: Uint8Array
  /** Of all of them, how far off the middle; worked out once needed. */
  #off: Map<number, number> | null = null
  /** Cells between buoys and right beside, outside of the mapped ones, with the legs there. */
  readonly #buoyed = new Map<number, Middle[]>()

  /** `draft` in m. */
  constructor(router: Router, draft: number, mapped: Set<number>) {
    this.#router = router
    this.#draft = draft * 100
    this.#mapped = mapped
    this.#held = new Uint8Array(router.grid.width * router.grid.height)
    for (const i of mapped) this.#held[i] = MAPPED
    this.#near = mapped.size ? this.#nearDanger(mapped) : mapped
  }

  /** Where a line leaves these areas and is soon back in one (`LEFT`): for each place the cells right outside of the edge there, and how long the line is outside (m). */
  leftBy(line: [number, number][], marks: [number, number][]): { edge: number[]; long: number }[] {
    const { width, height, cellM } = this.#router.grid
    if (!this.#mapped.size) return []
    const found: { cells: number[]; long: number }[] = []
    // a ships' lane in open water without red and green buoys is no reason to keep to it (owner, 2026-12-28: north of the Houtribsluis)
    const at = marks.map((m) => this.#router.grid.positionOf(...m))
    const guided = (cells: number[]) => cells.some((i) => at.some((m) => Math.hypot((i % width) + 0.5 - m.x, Math.floor(i / width) + 0.5 - m.y) * cellM <= LEFT.marks))
    let out: { cells: number[]; long: number; near: boolean } | null = null
    for (const { cell, long } of this.#along(line)) {
      if (!this.#mapped.has(cell)) {
        out?.cells.push(cell)
        if (out) out.long += long
        continue
      }
      if (out && out.long > LEFT.off && out.long <= LEFT.hop && ((out.near && this.#near.has(cell)) || guided(out.cells))) found.push(out)
      out = { cells: [], long: 0, near: this.#near.has(cell) }
    }
    // the edge may run on past the places it was crossed at
    const more = Math.ceil(LEFT.beside / cellM)
    return found.map(({ cells: way, long }) => {
      const [xs, ys] = [way.map((i) => i % width), way.map((i) => Math.floor(i / width))]
      const least = (v: number[]) => v.reduce((a, b) => Math.min(a, b))
      const most = (v: number[]) => v.reduce((a, b) => Math.max(a, b))
      const edge: number[] = []
      for (let y = Math.max(1, least(ys) - more); y <= Math.min(height - 2, most(ys) + more); y++) {
        for (let x = Math.max(1, least(xs) - more); x <= Math.min(width - 2, most(xs) + more); x++) {
          const i = y * width + x
          if (!this.#mapped.has(i) && [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1].some((by) => this.#mapped.has(i + by))) edge.push(i)
        }
      }
      return { edge, long }
    })
  }

  /** Mapped as a fairway. */
  maps = (cell: number) => this.#held[cell] === MAPPED

  /** Mapped as a fairway, near a danger: its marks and the shore beside say where the way is, not what to keep off. */
  guides = (cell: number) => this.#near.has(cell)

  /** How far a line runs outside of these areas (m). */
  outside(line: [number, number][]): number {
    return this.#along(line).reduce((sum, { cell, long }) => sum + (this.#mapped.has(cell) ? 0 : long), 0)
  }

  /** The channels between buoys, besides the wide ones of `set`: the way of a line leads along them too (`offAt`). */
  between(channels: { line: [number, number][]; half: number[] }[]): void {
    const { grid } = this.#router
    const { width, height, cellM } = grid
    for (const i of this.#buoyed.keys()) this.#held[i] = 0
    this.#buoyed.clear()
    const legs = channels.flatMap(({ line, half }) => half.map((side, k) => {
      const [p, q] = [grid.positionOf(...line[k]!), grid.positionOf(...line[k + 1]!)]
      return { ax: p.x, ay: p.y, dx: q.x - p.x, dy: q.y - p.y, half: side / cellM }
    }))
    for (const leg of [...legs, ...this.#legs]) {
      const more = leg.half + 1
      for (let y = Math.max(0, Math.floor(Math.min(leg.ay, leg.ay + leg.dy) - more)); y <= Math.min(height - 1, Math.max(leg.ay, leg.ay + leg.dy) + more); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(leg.ax, leg.ax + leg.dx) - more)); x <= Math.min(width - 1, Math.max(leg.ax, leg.ax + leg.dx) + more); x++) {
          const i = y * width + x
          if (this.#held[i] === MAPPED || beside(leg, x + 0.5, y + 0.5).off > more) continue
          this.#held[i] = BUOYED
          const known = this.#buoyed.get(i)
          if (known) known.push(leg)
          else this.#buoyed.set(i, [leg])
        }
      }
    }
  }

  /** How far off the middle of a fairway a place is (in cells), 0 to 1, and the middle there; null outside of all. */
  offAt(x: number, y: number): { off: number; x: number; y: number } | null {
    const cell = this.#cellAt(x, y)
    if (!this.#held[cell]) return null
    if (this.#held[cell] === MAPPED) return { off: (this.#off ??= this.#offMiddle()).get(cell)!, x, y }
    let best: { off: number; x: number; y: number } | null = null
    for (const leg of this.#buoyed.get(cell) ?? []) {
      const at = beside(leg, x, y)
      if (at.off <= leg.half && at.off / leg.half < (best?.off ?? Infinity)) best = { ...at, off: at.off / leg.half }
    }
    return best
  }

  /** Between the marks of a channel or a wide fairway, or in one mapped as an area; as of the last `between`. */
  holds = (cell: number) => !!this.#held[cell]

  /** How far a line runs off the middle of fairways, mapped or buoyed (all of it along the edge, none of it in the middle), and how far outside of them (m). */
  course(line: [number, number][]): { beside: number; outside: number } {
    const { grid } = this.#router
    const sum = { beside: 0, outside: 0 }
    line.slice(1).forEach((b, k) => {
      const [p, q] = [grid.positionOf(...line[k]!), grid.positionOf(...b)]
      const length = Math.hypot(q.x - p.x, q.y - p.y)
      const parts = Math.max(1, Math.ceil(length * 2))
      for (let i = 0; i < parts; i++) {
        const t = (i + 0.5) / parts
        const at = this.offAt(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t)
        const long = (length * grid.cellM) / parts
        if (at) sum.beside += at.off * long
        else sum.outside += long
      }
    })
    return sum
  }

  /** The cells of a line, and how much of it (m) each stands for. */
  #along(line: [number, number][]): { cell: number; long: number }[] {
    const { grid } = this.#router
    return line.slice(1).flatMap((b, k) => {
      const { length, parts, cellAt } = legOver(grid, line[k]!, b)
      return Array.from({ length: parts }, (_, i) => ({ cell: cellAt(i), long: (length * grid.cellM) / parts }))
    })
  }

  /** Those with land or water too shallow for the boat within `FAIRWAY_M.danger`. */
  #nearDanger(cells: Set<number>): Set<number> {
    const { depth, width, height, cellM } = this.#router.grid
    const away = distanceFrom(width, height, (i) => closed(depth[i]!) || depth[i]! < this.#draft, 255)
    const reach = Math.min(254, (FAIRWAY_M.danger / cellM) * 10)
    return new Set([...cells].filter((i) => away[i]! <= reach))
  }

  /**
   * How far off its middle each cell of a mapped one is: 0 there, towards 1 at its edge. The middle is where going on from the edge leads hardly further from it (`FAIRWAY_M.climb`), however wide the
   * fairway is there: a narrow one that opens into a wide one keeps its own.
   */
  #offMiddle(): Map<number, number> {
    const { width, height } = this.#router.grid
    if (!this.#mapped.size) return new Map()
    const off = distanceFrom(width, height, (i) => !this.#mapped.has(i), 255)
    /** For each cell, how far from the edge its middle is. */
    const middle = new Map<number, number>()
    for (const i of [...this.#mapped].sort((a, b) => off[b]! - off[a]!)) {
      let [best, to]: [number, number] = [FAIRWAY_M.climb, i]
      for (const [step, by] of [[1, 10], [-1, 10], [width, 10], [-width, 10], [width + 1, 14], [width - 1, 14], [1 - width, 14], [-1 - width, 14]] as const) {
        const climb = ((off[i + step] ?? 0) - off[i]!) / by
        if (climb > best) [best, to] = [climb, i + step]
      }
      middle.set(i, middle.get(to) ?? off[i]!)
    }
    return new Map([...middle].map(([i, m]) => [i, 1 - off[i]! / m]))
  }

  /** The fairways there are; nothing happens when they are the ones known. */
  set(legs: WideLeg[]): void {
    const key = JSON.stringify(legs)
    if (key === this.#known) return
    this.#known = key
    const { grid } = this.#router
    const { width, height, cellM, depth } = grid
    this.#inside.clear()
    this.#behind.clear()
    this.#legs = legs.flatMap(({ a, b, half }) => {
      const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
      const [dx, dy] = [q.x - p.x, q.y - p.y]
      const length = Math.hypot(dx, dy)
      // gates on both sides of an island are no fairway
      for (let k = 0; k <= length; k++) {
        const i = this.#cellAt(p.x + (dx * k) / length, p.y + (dy * k) / length)
        if (i < 0 || closed(depth[i]!)) return []
      }
      return length ? [{ ax: p.x, ay: p.y, dx, dy, length, half: half / cellM, along: false }] : []
    })
    const nearest = new Map<number, { leg: Leg; off: number; x: number; y: number }>()
    const reach = FAIRWAY_M.beside / cellM
    for (const leg of this.#legs) {
      const more = leg.half + reach
      for (let y = Math.max(0, Math.floor(Math.min(leg.ay, leg.ay + leg.dy) - more)); y <= Math.min(height - 1, Math.max(leg.ay, leg.ay + leg.dy) + more); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(leg.ax, leg.ax + leg.dx) - more)); x <= Math.min(width - 1, Math.max(leg.ax, leg.ax + leg.dx) + more); x++) {
          const t = Math.max(0, Math.min(1, ((x + 0.5 - leg.ax) * leg.dx + (y + 0.5 - leg.ay) * leg.dy) / leg.length ** 2))
          const [atX, atY] = [leg.ax + t * leg.dx, leg.ay + t * leg.dy]
          const off = Math.hypot(atX - x - 0.5, atY - y - 0.5)
          if (off > more) continue
          const i = y * width + x
          const known = nearest.get(i)
          if (!known || off - leg.half < known.off - known.leg.half) nearest.set(i, { leg, off, x: atX, y: atY })
        }
      }
    }
    for (const [i, { leg, off, x, y }] of nearest) {
      const [cx, cy] = [(i % width) + 0.5, Math.floor(i / width) + 0.5]
      if (off <= leg.half) this.#inside.set(i, leg)
      else {
        // a gully has one on its far side as well: behind the Vrouwezand the IJsselmeer is open
        const [dx, dy] = [(x - cx) / off, (y - cy) / off]
        if (this.#bankAlong(cx, cy, dx, dy, off - leg.half) && this.#bankAlong(cx, cy, -dx, -dy, FAIRWAY_M.gully / cellM)) this.#behind.set(i, leg)
      }
    }
  }

  /** Whether a straight way of `far` cells from a place, `dx`, `dy` a cell long, leads over a bank. */
  #bankAlong(x: number, y: number, dx: number, dy: number, far: number): boolean {
    const { depth, coarse } = this.#router.grid
    let bank = 0
    for (let k = 0; k <= far; k++) {
      const i = this.#cellAt(x + dx * k, y + dy * k)
      if (i < 0) return false
      const d = depth[i]!
      bank = closed(d) || (d < DOUBTFUL && d < this.#draft && !coarse[i]) ? bank + 1 : 0
      if (bank >= 2) return true
    }
    return false
  }

  #cellAt(x: number, y: number): number {
    const { width, height } = this.#router.grid
    return x >= 0 && y >= 0 && x < width && y < height ? Math.floor(y) * width + Math.floor(x) : -1
  }

  /** Notes which cells lie in a fairway, and which behind a bank beside one. */
  note(reasons: Reasons): void {
    const { marked, grid } = this.#router
    const enough = this.#draft + SPARE_M * 100
    for (const [i, leg] of this.#inside) if (leg.along && !marked[i] && grid.depth[i]! >= enough) reasons.add(i, 'inFairway')
    for (const i of this.#mapped) if (!marked[i] && grid.depth[i]! >= enough) reasons.add(i, this.#near.has(i) ? 'inFairway' : 'openFairway')
    // a route that only crosses the fairway is no way beside it (IJsselmeer: south of the Vrouwezand)
    for (const [i, leg] of this.#behind) if (leg.along && !marked[i]) reasons.add(i, 'behindBank')
  }

  /** Learns from a line which fairways it goes along, or beside; true: something new, search again. */
  follow(line: [number, number][]): boolean {
    const { grid } = this.#router
    const reach = FAIRWAY_M.beside / grid.cellM
    const at = line.map((p) => grid.positionOf(...p))
    let found = false
    for (const leg of this.#legs) {
      if (leg.along) continue
      let along = 0
      for (let k = 1; k < at.length; k++) {
        const [p, q] = [at[k - 1]!, at[k]!]
        const parts = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 5))
        const step = ((q.x - p.x) * leg.dx + (q.y - p.y) * leg.dy) / leg.length / parts
        for (let n = 0; n < parts; n++) {
          const [x, y] = [p.x + ((q.x - p.x) * (n + 0.5)) / parts - leg.ax, p.y + ((q.y - p.y) * (n + 0.5)) / parts - leg.ay]
          const t = (x * leg.dx + y * leg.dy) / leg.length
          if (t >= 0 && t <= leg.length && Math.abs(x * leg.dy - y * leg.dx) / leg.length <= leg.half + reach) along += step
        }
      }
      // one that only crosses it says nothing
      if (Math.abs(along) < leg.length * FAIRWAY_M.along) continue
      leg.along = true
      found = true
    }
    return found
  }
}
