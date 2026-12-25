import { crossing } from '../seamap/breakwaters.ts'

/** A step of the search reaches two cells, and what is filed lies a cell beside. */
const NEAR = 3

/**
 * Breakwaters on the search's grid (2026-12-25) as the lines they are, not as closed cells: a harbour's entrance is often no
 * wider than a cell (46 m) and would be closed with them. Everything in cells from the grid's corner.
 */
export class Walls {
  readonly #width: number
  readonly #height: number
  readonly #legs: [number, number, number, number][] = []
  readonly #known = new Set<string>()
  /** The legs in each cell and the ones around it. */
  readonly #filed = new Map<number, number[]>()
  /** 1: a step from here may cross one. Made with the first. */
  #near: Uint8Array | null = null

  constructor(width: number, height: number) {
    this.#width = width
    this.#height = height
  }

  /** How many legs there are: goes up with each new one. */
  get count(): number {
    return this.#legs.length
  }

  /** The cells they lie in, with those around. */
  get cells(): Iterable<number> {
    return this.#filed.keys()
  }

  isNear(cell: number): boolean {
    return this.#near !== null && this.#near[cell] === 1
  }

  add(a: { x: number; y: number }, b: { x: number; y: number }): void {
    // tiles repeat what lies at their edges
    const key = [a.x, a.y, b.x, b.y].map((v) => v.toFixed(3)).join()
    if (this.#known.has(key)) return
    this.#known.add(key)
    this.#near ??= new Uint8Array(this.#width * this.#height)
    const leg = this.#legs.push([a.x, a.y, b.x, b.y]) - 1
    const parts = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2))
    for (let k = 0; k <= parts; k++) {
      const [cx, cy] = [Math.floor(a.x + ((b.x - a.x) * k) / parts), Math.floor(a.y + ((b.y - a.y) * k) / parts)]
      for (let y = Math.max(0, cy - NEAR); y <= Math.min(this.#height - 1, cy + NEAR); y++) {
        for (let x = Math.max(0, cx - NEAR); x <= Math.min(this.#width - 1, cx + NEAR); x++) {
          const cell = y * this.#width + x
          this.#near[cell] = 1
          if (Math.abs(x - cx) > 1 || Math.abs(y - cy) > 1) continue
          const there = this.#filed.get(cell)
          if (!there) this.#filed.set(cell, [leg])
          else if (there.at(-1) !== leg) there.push(leg)
        }
      }
    }
  }

  /** Whether a straight line crosses one. */
  crossed(ax: number, ay: number, bx: number, by: number): boolean {
    if (!this.#legs.length) return false
    const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 2))
    let last = -1
    for (let k = 0; k <= parts; k++) {
      const [x, y] = [Math.floor(ax + ((bx - ax) * k) / parts), Math.floor(ay + ((by - ay) * k) / parts)]
      if (x < 0 || y < 0 || x >= this.#width || y >= this.#height) continue
      const cell = y * this.#width + x
      if (cell === last || !this.#near![cell]) continue
      last = cell
      for (const leg of this.#filed.get(cell) ?? []) {
        const [cx, cy, dx, dy] = this.#legs[leg]!
        if (crossing(ax, ay, bx, by, cx, cy, dx, dy) !== null) return true
      }
    }
    return false
  }
}
