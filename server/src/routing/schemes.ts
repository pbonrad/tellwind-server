import type { MappedSchemes } from '../seamap/schemes.ts'
import type { Grid } from './grid.ts'
import { SCHEME } from './rules.ts'

interface At {
  x: number
  y: number
}

const LANE = 1
const ZONE = 2
const BESIDE = 3

/**
 * Traffic separation schemes on the grid (0.38, owner, 2026-12-28), after rule 10 of the collision regulations: gone round where that is hardly longer
 * (suggest.ts, `roundSchemes`), else crossed at about a right angle to the traffic; never along a lane, and with room to spare beside them and at their ends, where ships turn.
 * So water here costs by the course: `extra` is asked with it by the search and for every straight line. The rule is about the
 * boat's heading, the line is her way over ground: across a tide the two differ.
 */
export class Schemes {
  readonly #grid: Grid
  /** By cell: the lane's leg whose direction counts there, 0: none. */
  readonly #leg: Uint16Array
  /** By cell; 0: none, nothing is dearer there (`extra`). */
  readonly kinds: Uint8Array
  /** By cell: which scheme, from 1; 255: all the rest. */
  readonly #scheme: Uint8Array
  /** Each leg's direction, the way its traffic goes. */
  readonly #ux = [0]
  readonly #uy = [0]
  /** −1: the line is worked out from its end (suggest.ts), the boat goes the other way. */
  readonly #sign: 1 | -1
  /** Schemes a route must go round. */
  readonly closed = new Set<number>()

  /** null: there are none here. */
  static on(grid: Grid, mapped: MappedSchemes, back = false): Schemes | null {
    if (!mapped.lanes.length) return null
    const schemes = new Schemes(grid, mapped, back)
    return schemes.#ux.length > 1 ? schemes : null
  }

  private constructor(grid: Grid, mapped: MappedSchemes, back: boolean) {
    this.#sign = back ? -1 : 1
    this.#grid = grid
    const cells = grid.width * grid.height
    this.#leg = new Uint16Array(cells)
    this.kinds = new Uint8Array(cells)
    this.#scheme = new Uint8Array(cells)
    const at = (line: [number, number][]) => line.map((p) => grid.positionOf(...p))
    const legs = this.#lanes(mapped.lanes.map(at), mapped.edges.map(at))
    this.#zones(mapped.zones.map((rings) => rings.map(at)), legs)
    this.#number()
    this.#beside()
  }

  /** The cells of each lane, out to what bounds it on either side. */
  #lanes(lanes: At[][], edges: At[][]): { a: At; b: At; leg: number }[] {
    const { width, height, cellM } = this.#grid
    const most = SCHEME.widest / cellM
    const sides = edges.flatMap((l) => l.slice(1).map((b, k) => [l[k]!, b] as const))
    /** How far it is to the first of them that way (cells). */
    const ray = (p: At, dx: number, dy: number) => {
      let best = Infinity
      for (const [a, b] of sides) {
        const [ex, ey, wx, wy] = [b.x - a.x, b.y - a.y, a.x - p.x, a.y - p.y]
        const d = dx * ey - dy * ex
        if (!d) continue
        const t = (wx * ey - wy * ex) / d
        const s = (wx * dy - wy * dx) / d
        if (t > 0 && t < best && s >= 0 && s <= 1) best = t
      }
      return best
    }
    const near = new Uint8Array(this.#leg.length).fill(255)
    const legs: { a: At; b: At; leg: number }[] = []
    for (const [a, b] of lanes.flatMap((l) => l.slice(1).map((b, k) => [l[k]!, b] as const))) {
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length < 0.5) continue
      const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length]
      const parts = Math.ceil(length / 6)
      const half = length / parts / 2 + 0.8
      let leg = 0
      for (let i = 0; i < parts; i++) {
        const p = { x: a.x + ((b.x - a.x) * (i + 0.5)) / parts, y: a.y + ((b.y - a.y) * (i + 0.5)) / parts }
        // y grows to the south: port is (uy, −ux)
        const [port, starboard] = [ray(p, uy, -ux), ray(p, -uy, ux)]
        const least = Math.min(port, starboard)
        // nothing beside it: a lane by itself, as on the Hollandsch Diep, is no scheme at sea
        if (least > most) continue
        if (!leg) {
          leg = this.#ux.push(ux) - 1
          this.#uy.push(uy)
          legs.push({ a, b, leg })
        }
        for (const [side, far] of [[1, port], [-1, starboard]] as const) {
          for (let off = 0; off <= (far > most ? least : far); off += 0.7) {
            for (let along = -half; along <= half; along += 0.7) {
              const x = Math.floor(p.x + uy * side * off + ux * along)
              const y = Math.floor(p.y - ux * side * off + uy * along)
              if (x < 0 || y < 0 || x >= width || y >= height) continue
              const cell = y * width + x
              if (off >= near[cell]!) continue
              near[cell] = Math.ceil(off)
              this.#leg[cell] = leg
              this.kinds[cell] = LANE
            }
          }
        }
      }
    }
    return legs
  }

  /** The cells of the separation zones, each with the direction of the nearest lane. */
  #zones(zones: At[][][], legs: { a: At; b: At; leg: number }[]): void {
    const { width, height, cellM } = this.#grid
    for (const rings of zones) {
      const sides = rings.flatMap((r) => r.map((b, k) => [r.at(k - 1)!, b] as const))
      const ys = sides.map(([, b]) => b.y)
      for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(height - 1, Math.max(...ys)); y++) {
        const across = sides.filter(([a, b]) => a.y > y + 0.5 !== b.y > y + 0.5).map(([a, b]) => a.x + ((b.x - a.x) * (y + 0.5 - a.y)) / (b.y - a.y)).sort((p, q) => p - q)
        for (let k = 0; k + 1 < across.length; k += 2) {
          for (let x = Math.max(0, Math.ceil(across[k]! - 0.5)); x <= Math.min(width - 1, across[k + 1]! - 0.5); x++) {
            let best = { off: SCHEME.widest / cellM, leg: 0 }
            for (const { a, b, leg } of legs) {
              const [dx, dy] = [b.x - a.x, b.y - a.y]
              const t = Math.max(0, Math.min(1, ((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / (dx * dx + dy * dy)))
              const off = Math.hypot(a.x + t * dx - x - 0.5, a.y + t * dy - y - 0.5)
              if (off < best.off) best = { off, leg }
            }
            if (!best.leg) continue
            this.#leg[y * width + x] = best.leg
            this.kinds[y * width + x] = ZONE
          }
        }
      }
    }
  }

  /** Lanes and zones that touch are one scheme. */
  #number(): void {
    const { width } = this.#grid
    let number = 0
    for (let start = 0; start < this.#leg.length; start++) {
      if (!this.#leg[start] || this.#scheme[start]) continue
      number = Math.min(255, number + 1)
      this.#scheme[start] = number
      const stack = [start]
      for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
        const x = i % width
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const j = i + dy * width + dx
            if (x + dx < 0 || x + dx >= width || j < 0 || j >= this.#leg.length || !this.#leg[j] || this.#scheme[j]) continue
            this.#scheme[j] = number
            stack.push(j)
          }
        }
      }
    }
  }

  /** The cells up to `SCHEME.beside` around them. */
  #beside(): void {
    const { width, height, cellM } = this.#grid
    const reach = SCHEME.beside / cellM
    const kind = this.kinds
    for (let i = 0; i < kind.length; i++) {
      if (!this.#leg[i]) continue
      const [x, y] = [i % width, Math.floor(i / width)]
      if (x && x < width - 1 && y && y < height - 1 && this.#leg[i - 1] && this.#leg[i + 1] && this.#leg[i - width] && this.#leg[i + width]) continue
      for (let cy = Math.max(0, Math.ceil(y - reach)); cy <= Math.min(height - 1, y + reach); cy++) {
        const half = Math.floor(Math.sqrt(reach ** 2 - (cy - y) ** 2))
        for (let j = cy * width + Math.max(0, x - half); j <= cy * width + Math.min(width - 1, x + half); j++) if (!kind[j]) kind[j] = BESIDE
      }
    }
  }

  /** On top of what a cell costs for its length, on a course (`dx`, `dy`, y to the south) of any length. */
  extra(cell: number, dx: number, dy: number): number {
    const kind = this.kinds[cell]
    if (!kind) return 0
    if (kind === BESIDE) return SCHEME.near
    const leg = this.#leg[cell]!
    const cos = (this.#sign * (dx * this.#ux[leg]! + dy * this.#uy[leg]!)) / Math.hypot(dx, dy)
    return cos * cos * (cos < 0 && kind === LANE ? SCHEME.against : SCHEME.along)
  }

  /** The least of it on any course. */
  leastExtra = (cell: number): number => (this.kinds[cell] === BESIDE ? SCHEME.near : 0)

  /** A number for the traffic in a square of cells where it is the same in all of them; 0: it is not, or there is none. */
  trafficIn(x0: number, y0: number, size: number): number {
    const { width, height } = this.#grid
    let same = -1
    for (let y = y0; y < Math.min(height, y0 + size); y++) {
      for (let cell = y * width + x0; cell < y * width + Math.min(width, x0 + size); cell++) {
        const kind = this.kinds[cell]
        const traffic = kind === LANE || kind === ZONE ? this.#leg[cell]! * 4 + kind : 0
        if (!traffic || (same >= 0 && same !== traffic)) return 0
        same = traffic
      }
    }
    return Math.max(0, same)
  }

  /** What a course against or along such traffic costs on top, as `extra`. */
  extraIn(traffic: number, dx: number, dy: number): number {
    const leg = traffic >> 2
    const cos = (this.#sign * (dx * this.#ux[leg]! + dy * this.#uy[leg]!)) / Math.hypot(dx, dy)
    return cos * cos * (cos < 0 && (traffic & 3) === LANE ? SCHEME.against : SCHEME.along)
  }

  /** Whether a place lies in a lane or a zone, where a line better does not turn. */
  inside(place: [number, number]): boolean {
    const cell = this.#grid.cellAt(...place)
    return cell >= 0 && this.#leg[cell]! > 0
  }

  /** Closes those a route must go round. */
  block(blocked: Uint8Array): void {
    if (this.closed.size) for (let i = 0; i < blocked.length; i++) if (this.closed.has(this.#scheme[i]!)) blocked[i] = 1
  }

  /** The schemes a line leads through, one after the other. */
  crossedBy(line: [number, number][]): number[] {
    const found = new Set<number>()
    this.#along(line, (cell) => found.add(this.#scheme[cell]!))
    return [...found]
  }

  /** The lanes a line crosses one after the other, with the angle between it and the traffic (degrees; 90: right across, 180: against it) and how far (m). */
  lanesOn(line: [number, number][]): { angle: number; length: number }[] {
    const found: { angle: number; length: number; leg: number }[] = []
    let open = false
    this.#along(line, (cell, dx, dy, length) => {
      if (this.kinds[cell] !== LANE) return void (open = false)
      const leg = this.#leg[cell]!
      const angle = (Math.acos(Math.max(-1, Math.min(1, (dx * this.#ux[leg]! + dy * this.#uy[leg]!) / Math.hypot(dx, dy)))) * 180) / Math.PI
      const last = found.at(-1)
      const same = last && open && this.#ux[last.leg]! * this.#ux[leg]! + this.#uy[last.leg]! * this.#uy[leg]! > 0.5
      if (!same) found.push({ angle, length, leg })
      else {
        // the worst angle counts
        if (Math.abs(angle - 90) > Math.abs(last.angle - 90)) last.angle = angle
        last.length += length
      }
      open = true
    })
    return found.map(({ angle, length }) => ({ angle, length }))
  }

  /** Every cell of lanes and zones along a line, half a cell apart. */
  #along(line: [number, number][], visit: (cell: number, dx: number, dy: number, metres: number) => void): void {
    const { width, height, cellM } = this.#grid
    const at = line.map((p) => this.#grid.positionOf(...p))
    for (let k = 1; k < at.length; k++) {
      const [a, b] = [at[k - 1]!, at[k]!]
      const [dx, dy] = [b.x - a.x, b.y - a.y]
      const parts = Math.ceil(Math.hypot(dx, dy) * 2)
      for (let i = 0; i < parts; i++) {
        const [x, y] = [Math.floor(a.x + (dx * (i + 0.5)) / parts), Math.floor(a.y + (dy * (i + 0.5)) / parts)]
        const cell = x >= 0 && y >= 0 && x < width && y < height ? y * width + x : -1
        if (cell >= 0 && this.#leg[cell]) visit(cell, dx, dy, (Math.hypot(dx, dy) / parts) * cellM)
      }
    }
  }
}
