import { closed, DOUBTFUL } from './grid.ts'
import { SPARE_M } from '../seascape/along.ts'
import type { Router } from './router.ts'
import { BEHIND_BANK, FAIRWAY_M, PORT_SIDE, STARBOARD_SIDE } from './rules.ts'

/** From one gate of a wide fairway to the next (seamap/channels.ts). */
export interface WideLeg {
  a: [number, number]
  b: [number, number]
  /** From the middle to the marks (m). */
  half: number
}

interface Leg {
  /** In cells. */
  ax: number
  ay: number
  dx: number
  dy: number
  length: number
  half: number
  /** 1: the route goes from a to b, −1: the other way, 0: not known (yet). */
  heading: -1 | 0 | 1
}

/**
 * Fairways too wide for a channel (0.37, owner, 2026-12-27): on their starboard side, not outside of them as before
 * (Den Helder to Harlingen: through an unmarked gully beside the Texelstroom). Which side that is, a line found tells (`follow`): it is searched
 * again. A gully that a bank parts from such a fairway is dear however deep: gullies move, and nobody marks them.
 */
export class Fairways {
  readonly #router: Router
  readonly #draft: number
  #known = ''
  #legs: Leg[] = []
  /** Cells between the marks: the nearest leg, and whether they lie to starboard of its middle from a to b. */
  readonly #inside = new Map<number, { leg: Leg; starboard: boolean }>()
  /** Cells in a gully, with a bank between them and the nearest leg. */
  readonly #behind = new Map<number, Leg>()

  /** `draft` in m. */
  constructor(router: Router, draft: number) {
    this.#router = router
    this.#draft = draft * 100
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
      return length ? [{ ax: p.x, ay: p.y, dx, dy, length, half: half / cellM, heading: 0 as const }] : []
    })
    const nearest = new Map<number, { leg: Leg; off: number; x: number; y: number }>()
    const reach = FAIRWAY_M.beside / cellM
    for (const leg of this.#legs) {
      const more = leg.half + reach
      for (let y = Math.max(0, Math.floor(Math.min(leg.ay, leg.ay + leg.dy) - more)); y <= Math.min(height - 1, Math.max(leg.ay, leg.ay + leg.dy) + more); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(leg.ax, leg.ax + leg.dx) - more)); x <= Math.min(width - 1, Math.max(leg.ax, leg.ax + leg.dx) + more); x++) {
          const t = Math.max(0, Math.min(1, ((x + 0.5 - leg.ax) * leg.dx + (y + 0.5 - leg.ay) * leg.dy) / leg.length ** 2))
          const at = { x: leg.ax + t * leg.dx, y: leg.ay + t * leg.dy }
          const off = Math.hypot(at.x - x - 0.5, at.y - y - 0.5)
          const i = y * width + x
          if (off <= more && off - leg.half < (nearest.get(i) ? nearest.get(i)!.off - nearest.get(i)!.leg.half : Infinity)) nearest.set(i, { leg, off, ...at })
        }
      }
    }
    for (const [i, { leg, off, x, y }] of nearest) {
      const [cx, cy] = [(i % width) + 0.5, Math.floor(i / width) + 0.5]
      // y grows to the south
      if (off <= leg.half) this.#inside.set(i, { leg, starboard: leg.dx * (cy - leg.ay) - leg.dy * (cx - leg.ax) > 0 })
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

  /** Dearer and cheaper cells in `slow`, where nothing else is said. */
  price(): void {
    const { slow, marked, grid } = this.#router
    const enough = this.#draft + SPARE_M * 100
    for (const [i, { leg, starboard }] of this.#inside) {
      // rather in the middle than over shallow water to starboard
      if (leg.heading && !slow[i] && !marked[i] && grid.depth[i]! >= enough) slow[i] = starboard === leg.heading > 0 ? STARBOARD_SIDE : PORT_SIDE
    }
    // a route that only crosses the fairway is no way beside it (IJsselmeer: south of the Vrouwezand)
    for (const [i, leg] of this.#behind) if (leg.heading && !slow[i] && !marked[i]) slow[i] = BEHIND_BANK
  }

  /** Learns from a line which way it goes along each fairway, or beside it; true: something new, search again. */
  follow(line: [number, number][]): boolean {
    const { grid } = this.#router
    const reach = FAIRWAY_M.beside / grid.cellM
    const at = line.map((p) => grid.positionOf(...p))
    let found = false
    for (const leg of this.#legs) {
      if (leg.heading) continue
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
      leg.heading = along > 0 ? 1 : -1
      found = true
    }
    return found
  }
}
