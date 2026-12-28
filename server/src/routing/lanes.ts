import type { SportRows } from '../seamap/sport.ts'
import type { Grid } from './grid.ts'
import { SPORT } from './rules.ts'

interface At {
  x: number
  y: number
}

const IN = 1
const FAIRWAY = 2
const OUTSIDE = 3
const ROW = 4

/**
 * Lanes for pleasure craft on the grid (0.38, owner, 2026-12-28: the extra buoys for sport in Amsterdam): between a fairway's own red or green buoys and a row of red-white or
 * green-white ones outside of them (seamap/sport.ts). Each is sailed with its row to starboard, so what water costs there depends on the course,
 * as with traffic lanes (schemes.ts): in the lane nothing, in the fairway beside it a little, in the lane the wrong way and outside of the row more,
 * and to cross the row a lot: once to a harbour behind it, not out and back for a short cut.
 * How much water there is, the depths say: a lane too shallow is dearer than the fairway.
 */
export class Lanes {
  readonly #kind: Uint8Array
  /** By cell and side of the fairway: the course its lane is sailed on, 0: none. A fairway may have one on both sides. */
  readonly #leg: [Uint16Array, Uint16Array]
  readonly #ux = [0]
  readonly #uy = [0]
  readonly #grid: Grid

  /** null: there are none here. */
  static on(grid: Grid, rows: SportRows): Lanes | null {
    const lanes = rows.sides.some((s) => s.sport.length) ? new Lanes(grid, rows) : null
    return lanes && lanes.#ux.length > 1 ? lanes : null
  }

  private constructor(grid: Grid, rows: SportRows) {
    this.#grid = grid
    const cells = grid.width * grid.height
    this.#kind = new Uint8Array(cells)
    this.#leg = [new Uint16Array(cells), new Uint16Array(cells)]
    const at = (p: [number, number]) => grid.positionOf(...p)
    rows.sides.forEach(({ sport, main }, side) => {
      const across = rows.sides[1 - side]!.marks.map(at)
      const own = main.map(([a, b]) => [at(a), at(b)] as const)
      for (const [a, b] of sport) this.#row(at(a), at(b), own, across, side as 0 | 1)
    })
  }

  /** The cells beside the way from one buoy of a row to the next. */
  #row(a: At, b: At, main: (readonly [At, At])[], across: At[], side: 0 | 1): void {
    const { width, height, cellM } = this.#grid
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) return
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    // the fairway lies where the marks of the other colour stand
    let other: At | null = null
    let off = SPORT.across / cellM
    for (const p of across) {
      const d = Math.hypot(p.x - middle.x, p.y - middle.y)
      if (d < off) [off, other] = [d, p]
    }
    if (!other) return
    const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length]
    // away from the fairway
    const sign = dx * (other.y - a.y) - dy * (other.x - a.x) > 0 ? 1 : -1
    const [ox, oy] = [dy * sign, -dx * sign]
    /** With the row to starboard; y grows to the south. */
    const leg = this.#ux.push(oy) - 1
    this.#uy.push(-ox)
    const near = main.filter((l) => l.some((p) => Math.hypot(p.x - middle.x, p.y - middle.y) < length + (SPORT.widest + SPORT.next) / cellM))
    const set = (x: number, y: number, kind: number) => {
      const [cx, cy] = [Math.floor(x), Math.floor(y)]
      if (cx < 0 || cy < 0 || cx >= width || cy >= height) return
      const cell = cy * width + cx
      const known = this.#kind[cell]!
      // the lane goes before the fairway beside it, and outside of one row may lie inside of another
      if (kind >= OUTSIDE ? known && !(kind === ROW && known === OUTSIDE) : known === IN && kind !== IN) return
      if (kind < OUTSIDE && known >= OUTSIDE) this.#leg[0][cell] = this.#leg[1][cell] = 0
      this.#kind[cell] = kind
      this.#leg[side][cell] = leg
    }
    const parts = Math.ceil(length * 2)
    for (let k = 0; k <= parts; k++) {
      const p = { x: a.x + (dx * length * k) / parts, y: a.y + (dy * length * k) / parts }
      const wide = this.#toMain(p, -ox, -oy, near)
      for (let v = 0.5; v <= SPORT.outside / cellM; v += 0.5) set(p.x + ox * v, p.y + oy * v, v <= SPORT.row ? ROW : OUTSIDE)
      if (wide === null) continue
      for (let v = 0.25; v < wide; v += 0.5) set(p.x - ox * v, p.y - oy * v, IN)
      for (let v = wide; v <= wide + SPORT.beside / cellM; v += 0.5) set(p.x - ox * v, p.y - oy * v, FAIRWAY)
    }
  }

  /** How far it is that way to the fairway's own row (cells); null: none, or no room for a lane. */
  #toMain(p: At, dx: number, dy: number, main: (readonly [At, At])[]): number | null {
    const { cellM } = this.#grid
    let best = Infinity
    for (const [a, b] of main) {
      const [ex, ey, wx, wy] = [b.x - a.x, b.y - a.y, a.x - p.x, a.y - p.y]
      const d = dx * ey - dy * ex
      if (!d) continue
      const t = (wx * ey - wy * ex) / d
      const s = (wx * dy - wy * dx) / d
      if (t > 0 && t < best && s >= 0 && s <= 1) best = t
    }
    return best * cellM >= SPORT.narrowest && best * cellM <= SPORT.widest ? best : null
  }

  /** On top of what a cell costs for its length, on a course (`dx`, `dy`, y to the south) of any length. */
  extra(cell: number, dx: number, dy: number): number {
    const kind = this.#kind[cell]
    if (!kind) return 0
    if (kind === OUTSIDE) return SPORT.cost.outside
    if (kind === ROW) return SPORT.cost.row
    const length = Math.hypot(dx, dy)
    let most = 0
    for (const legs of this.#leg) {
      const leg = legs[cell]!
      if (!leg) continue
      const cos = (dx * this.#ux[leg]! + dy * this.#uy[leg]!) / length
      const cost = kind === FAIRWAY ? Math.max(0, cos) * SPORT.cost.fairway : Math.max(0, -cos) * SPORT.cost.against
      if (cost > most) most = cost
    }
    return most
  }

  /** Whether a lane for pleasure craft leads there. */
  isLane(cell: number): boolean {
    return this.#kind[cell] === IN
  }

  /** Between marks: the shore beside says nothing there. */
  mark(marked: Uint8Array): void {
    for (let i = 0; i < marked.length; i++) if (this.#kind[i] === IN) marked[i] = 1
  }
}
