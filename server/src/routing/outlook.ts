import FlatQueue from 'flatqueue'
import type { Network } from './router.ts'
import { CHANGE_COST, LEAST_COST } from './rules.ts'

/** Blocks of so many cells. */
export const BLOCK = 4
/** Within a block the way left differs by up to so many cells. */
const INSIDE = 6
/** The corridor in which a first way is looked for: so many blocks to either side of the coarse one. */
const BESIDE = 6
/** Blocks are looked at up to so much more than the way itself costs, and so many cells. */
const FURTHER = { share: 0.1, cells: 100 }
/** Coarse and exact ways differ a little at every bend: left open on top of what the best way can cost. */
const SPARE = { share: 0.005, cells: 24 }

/** The sixteen steps of the search, from block to block. */
const STEPS = [-2, -1, 0, 1, 2].flatMap((dy) => [-2, -1, 0, 1, 2].filter((dx) => (dx || dy) && Math.max(Math.abs(dx), Math.abs(dy)) - Math.min(Math.abs(dx), Math.abs(dy)) < 2 && Math.abs(dx) + Math.abs(dy) < 4).filter((dx) => Math.abs(dx) + Math.abs(dy) !== 2 || dx * dy !== 0).map((dx) => ({ dx, dy, length: Math.hypot(dx, dy) * BLOCK })))

/**
 * Which cells a search need not look at (31 December 2026): blocks of 4 × 4 cells, each as cheap as the cheapest cell in it and around it, tell at least what is left to
 * the end from everywhere. Where that and the way so far come to more than a way already found in a corridor along the coarse one, no better way leads. The search still goes cell by cell in its own
 * order, so it finds what it would have found without: only the water it never came back to is left out.
 */
export class Outlook {
  readonly #width: number
  readonly #height: number
  /** By block, then by point of the network: at least what is left to the end from there (in cells). */
  #left = new Float64Array(0)

  /** Of a grid of so many cells. */
  constructor(width: number, height: number) {
    this.#width = Math.ceil(width / BLOCK)
    this.#height = Math.ceil(height / BLOCK)
  }

  /** How many blocks lie side by side. */
  get blocks(): number {
    return this.#width
  }

  /**
   * What is left from everywhere to the end, and the corridor along the coarse way (0; elsewhere Infinity); null: there is none. `least`: what the cheapest cell in and around a block costs, Infinity: all closed.
   * `across`: what a course there costs on top at least (0: nothing anywhere).
   * `start` and `end`: a block, or a point of the network numbered on from the blocks; `at`: the block of each such point, −1: none.
   */
  towards(start: number, end: number, least: (block: number) => number, across: ((block: number, dx: number, dy: number) => number) | null, net: Network | null, at: Int32Array): { left: Float64Array; corridor: Float64Array } | null {
    const [width, height] = [this.#width, this.#height]
    const blocks = width * height
    const nodes = blocks + at.length
    if (this.#left.length !== nodes) this.#left = new Float64Array(nodes)
    const left = this.#left.fill(Infinity)
    const next = new Int32Array(nodes).fill(-1)
    const done = new Uint8Array(nodes)
    const points = new Map<number, number[]>()
    at.forEach((block, p) => {
      if (block < 0) return
      const there = points.get(block)
      if (there) there.push(p)
      else points.set(block, [p])
    })
    /** From the middle of its block to a point: were it free, a way would gain a little at every point it changes at. */
    const aside = (p: number) => Math.hypot(net!.x[p]! / BLOCK - (at[p]! % width) - 0.5, net!.y[p]! / BLOCK - Math.floor(at[p]! / width) - 0.5) * BLOCK * LEAST_COST + CHANGE_COST
    const queue = new FlatQueue<number>()
    left[end] = 0
    queue.push(end, 0)
    let most = Infinity
    let reached = 0
    const reach = (i: number, from: number, cost: number) => {
      if (cost >= left[i]!) return
      left[i] = cost
      next[i] = from
      queue.push(i, cost)
    }
    while (queue.length) {
      const i = queue.pop()!
      if (done[i]) continue
      done[i] = 1
      const here = left[i]!
      reached = here
      if (here > most) break
      if (i === start) most = here * (1 + FURTHER.share) + FURTHER.cells
      if (i >= blocks) {
        const point = i - blocks
        for (const k of net!.at[point]!) {
          const w = net!.ways[k]!
          reach(blocks + (w.a === point ? w.b : w.a), i, here + net!.cost[k]!)
        }
        const block = at[point]!
        if (block >= 0 && least(block) < Infinity) reach(block, i, here + aside(point))
        continue
      }
      for (const p of points.get(i) ?? []) reach(blocks + p, i, here + aside(p))
      const x = i % width
      const y = (i - x) / width
      const own = least(i)
      for (const { dx, dy, length } of STEPS) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
        const j = i + dy * width + dx
        if (done[j]) continue
        const there = least(j)
        if (there === Infinity) continue
        // looked at from the end: the boat comes the other way
        const more = across ? across(i, -dx, -dy) + across(j, -dx, -dy) : 0
        reach(j, i, here + (length * ((own < Infinity ? own + there : 2 * there) + more)) / 2)
      }
    }
    if (left[start] === Infinity) return null
    const corridor = new Float64Array(nodes).fill(Infinity)
    for (let i = start; i >= 0; i = next[i]!) {
      corridor[i] = 0
      const block = i < blocks ? i : at[i - blocks]!
      if (block < 0) continue
      const [cx, cy] = [block % width, Math.floor(block / width)]
      for (let y = Math.max(0, cy - BESIDE); y <= Math.min(height - 1, cy + BESIDE); y++) corridor.fill(0, y * width + Math.max(0, cx - BESIDE), y * width + Math.min(width - 1, cx + BESIDE) + 1)
      // the network's lines there are part of it
      for (let y = Math.max(0, cy - 1); y <= Math.min(height - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(width - 1, cx + 1); x++) for (const p of points.get(y * width + x) ?? []) corridor[blocks + p] = 0
    }
    for (let i = 0; i < nodes; i++) {
      // not reached: further than everything looked at
      const known = done[i] ? left[i]! : reached
      left[i] = i < blocks && known < Infinity ? Math.max(0, known - INSIDE * Math.min(least(i), known)) : known
    }
    return { left, corridor }
  }
}

/** The most a way may come to that is looked at, once one of so much is known. */
export const mostFor = (cost: number): number => cost * (1 + SPARE.share) + SPARE.cells
