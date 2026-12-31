import type { SportRows } from '../seamap/sport.ts'
import type { Grid } from './grid.ts'
import { SPORT } from './rules.ts'

interface At {
  x: number
  y: number
}

const IN = 1
const OUTSIDE = 2
const ROW = 3

/**
 * Lanes for pleasure craft on the grid (0.38, owner, 2026-12-28: the extra buoys for sport in Amsterdam): between a fairway's own red or green buoys and a row of red-white or
 * green-white ones outside of them (seamap/sport.ts). They cost what the fairway costs: a route is sailed both ways, so it says nothing about the side (owner, 2026-12-28).
 * What counts is the row: water outside of it is dear, and to cross it a lot: once to a harbour behind it, not out and back for a short cut.
 */
export class Lanes {
  /** By cell; 0: none, nothing is dearer there (`extra`). */
  readonly kinds: Uint8Array
  readonly #grid: Grid
  #rows = 0

  /** null: there are none here. */
  static on(grid: Grid, rows: SportRows): Lanes | null {
    const lanes = rows.sides.some((s) => s.sport.length) ? new Lanes(grid, rows) : null
    return lanes && lanes.#rows ? lanes : null
  }

  private constructor(grid: Grid, rows: SportRows) {
    this.#grid = grid
    this.kinds = new Uint8Array(grid.width * grid.height)
    const at = (p: [number, number]) => grid.positionOf(...p)
    rows.sides.forEach(({ sport, main }, side) => {
      const across = rows.sides[1 - side]!.marks.map(at)
      const own = main.map(([a, b]) => [at(a), at(b)] as const)
      for (const [a, b] of sport) this.#row(at(a), at(b), own, across)
    })
  }

  /** The cells beside the way from one buoy of a row to the next. */
  #row(a: At, b: At, main: (readonly [At, At])[], across: At[]): void {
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
    const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length]
    // away from the fairway; a row by itself, round an area (Trintelhaven, 2026-12-28), says only that it is not crossed out and back
    const sign = !other || dx * (other.y - a.y) - dy * (other.x - a.x) > 0 ? 1 : -1
    const [ox, oy] = [dy * sign, -dx * sign]
    this.#rows++
    const near = main.filter((l) => l.some((p) => Math.hypot(p.x - middle.x, p.y - middle.y) < length + (SPORT.widest + SPORT.next) / cellM))
    const set = (x: number, y: number, kind: number) => {
      const [cx, cy] = [Math.floor(x), Math.floor(y)]
      if (cx < 0 || cy < 0 || cx >= width || cy >= height) return
      const cell = cy * width + cx
      const known = this.kinds[cell]!
      // outside of one row may lie inside of another
      if (known !== IN && !(kind === OUTSIDE && known === ROW)) this.kinds[cell] = kind
    }
    const parts = Math.ceil(length * 2)
    for (let k = 0; k <= parts; k++) {
      const p = { x: a.x + (dx * length * k) / parts, y: a.y + (dy * length * k) / parts }
      if (!other) {
        for (let v = -SPORT.row; v <= SPORT.row; v += 0.5) set(p.x + ox * v, p.y + oy * v, ROW)
        continue
      }
      const wide = this.#toMain(p, -ox, -oy, near)
      for (let v = 0.5; v <= SPORT.outside / cellM; v += 0.5) set(p.x + ox * v, p.y + oy * v, v <= SPORT.row ? ROW : OUTSIDE)
      if (wide === null) continue
      for (let v = 0.25; v < wide; v += 0.5) set(p.x - ox * v, p.y - oy * v, IN)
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

  /** On top of what a cell costs for its length. */
  extra(cell: number): number {
    const kind = this.kinds[cell]
    return kind === ROW ? SPORT.cost.row : kind === OUTSIDE ? SPORT.cost.outside : 0
  }

  /** Whether a lane for pleasure craft leads there. */
  isLane(cell: number): boolean {
    return this.kinds[cell] === IN
  }

  /** Between marks: the shore beside says nothing there. */
  mark(marked: Uint8Array): void {
    for (let i = 0; i < marked.length; i++) if (this.kinds[i] === IN) marked[i] = 1
  }
}
