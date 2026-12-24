import FlatQueue from 'flatqueue'
import { SPARE_M } from '../seascape/along.ts'
import { UNKNOWN } from '../seascape/tiles.ts'
import { closed, distanceFrom, DOUBTFUL, type Grid } from './grid.ts'

/**
 * The search for a route on a grid (release 0.33): A* in eight directions. Every cell costs its length, times:
 * - tight water more the shallower it is, so that a route goes round it for a small detour but not for a long one
 * - too shallow water (`red`) only where asked for, by what is missing
 * - water of unknown depth and doubtful water (grid.ts) more: for harbours and entrances, no shortcut
 * - near land and too shallow water up to half more: a preference, so narrow entrances stay possible
 * - a marked channel (`channel`, seamap/channels.ts) hardly more than deep water, whatever the depth there says
 * Never over land, ground that falls dry or `blocked` cells (rocks), nor diagonally between two of them.
 */
export interface Costs {
  /** Tight water: at its upper limit, and at the draft. */
  tight: [number, number]
  /** Too shallow water: at the draft, and for each metre missing on top; null: closed. */
  red: [number, number] | null
  /** Beside land, on top. */
  shore: number
  /** On top in the cell right beside land or too shallow water: the line would run along its edge. */
  edge: number
}

export const RECOMMENDED: Costs = { tight: [2, 4], red: null, shore: 0.5, edge: 3 }
/** When there is no way without it: too shallow as briefly, and as little, as possible. */
export const THROUGH_RED: Costs = { tight: [2, 4], red: [10, 20], shore: 0.5, edge: 3 }
export const SHORTEST: Costs = { tight: [1, 1.05], red: [1.6, 1.5], shore: 0.1, edge: 0.5 }

const UNKNOWN_COST = 2
const DOUBTFUL_COST = 5
/** Between the marks of a channel that the depths don't show. */
const CHANNEL_COST = 1.1
/** On top, just outside of them. */
const BESIDE_COST = 2
/** Less between a marked channel's marks, in deep water too: rather there than alongside. Not dearer beside it: that would drive a line away from it. */
const MARKED_LESS = 0.15
/** The least any cell can cost. */
export const LEAST_COST = 1 - MARKED_LESS
/** On top by `slow`. */
const SLOW_COST = [0, 0.3, 5, 1.5, 1]
const SHORE_M = 300
/** Water smaller than this (m²) is a harbour basin or a pond: no route starts there. */
const WATER_M2 = 10_000_000
/** A route's end is moved at most this far to such water (m). */
export const MOVED_MAX_M = 3704

/** Everything about one grid and draft; `blocked` (1: closed) and `channel` (1: between the marks) can be changed between searches. */
export class Router {
  readonly grid: Grid
  readonly blocked: Uint8Array
  readonly channel: Uint8Array
  /** 1: just outside a channel's marks, where a coarse survey is worth least. */
  readonly beside: Uint8Array
  /** 1: between a channel's marks and clear of them, whatever the depth. */
  readonly marked: Uint8Array
  /** Restricted entry: 1: an area open at times (a firing range), 2: any other; also the dangerous side of a cardinal mark and near wind turbines: round it unless that is far; 3: close to a mark; 4: in a fairway for ships: outside of it, or square across. */
  readonly slow: Uint8Array
  readonly #draft: number
  readonly #away: Uint8Array
  readonly #far: number
  readonly #cost: Float32Array
  readonly #from: Int8Array
  readonly #done: Uint8Array

  constructor(grid: Grid, draftM: number) {
    this.grid = grid
    this.#draft = Math.round(draftM * 100)
    this.#far = Math.min(255, Math.round((SHORE_M / grid.cellM) * 10))
    this.#away = distanceFrom(grid.width, grid.height, (i) => closed(grid.depth[i]!) || grid.depth[i]! < this.#draft, this.#far)
    const cells = grid.width * grid.height
    this.blocked = new Uint8Array(cells)
    this.channel = new Uint8Array(cells)
    this.beside = new Uint8Array(cells)
    this.slow = new Uint8Array(cells)
    this.marked = new Uint8Array(cells)
    this.#cost = new Float32Array(cells)
    this.#from = new Int8Array(cells)
    this.#done = new Uint8Array(cells)
  }

  /** What a cell costs per cell of length; 0: closed. */
  costOf(i: number, costs: Costs): number {
    if (this.channel[i]) return CHANNEL_COST + SLOW_COST[this.slow[i]!]!
    const d = this.grid.depth[i]!
    if (closed(d) || this.blocked[i]) return 0
    const away = this.#away[i]!
    // between marks the shore beside says nothing: that is where the way is (Lemmer, along the dyke)
    const shore = (this.marked[i] ? 0 : costs.shore * (1 - away / this.#far)) + (away && away <= 14 ? costs.edge : 0) + (this.beside[i] ? BESIDE_COST : 0) - (this.marked[i] ? MARKED_LESS : 0) + SLOW_COST[this.slow[i]!]!
    if (d === UNKNOWN) return UNKNOWN_COST + shore
    if (d === DOUBTFUL) return DOUBTFUL_COST + shore
    if (d < this.#draft) return costs.red ? costs.red[0] + (costs.red[1] * (this.#draft - d)) / 100 + shore : 0
    const spare = SPARE_M * 100 + this.grid.uncertainty[i]!
    if (d >= this.#draft + spare) return 1 + shore
    return costs.tight[0] + ((costs.tight[1] - costs.tight[0]) * (this.#draft + spare - d)) / spare + shore
  }

  /** Whether the water here is too shallow for the draft. */
  isRed = (i: number) => this.grid.depth[i]! < this.#draft

  /** Whether a channel is needed here: too shallow, closed or not known without it. */
  needsChannel = (i: number) => this.isRed(i) || this.grid.depth[i]! >= DOUBTFUL

  /** The cheapest way between two cells, as cells one after the other; null: there is none. */
  search(start: number, end: number, costs: Costs): { path: number[]; costs: number[] } | null {
    const { width, height } = this.grid
    const cost = this.#cost.fill(Infinity)
    const from = this.#from.fill(-1)
    const done = this.#done.fill(0)
    const steps = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1]
    const queue = new FlatQueue<number>()
    const endX = end % width
    const endY = Math.floor(end / width)
    const left = (i: number) => {
      const x = Math.abs((i % width) - endX)
      const y = Math.abs(Math.floor(i / width) - endY)
      return (Math.max(x, y) + (Math.SQRT2 - 1) * Math.min(x, y)) * LEAST_COST
    }
    cost[start] = 0
    queue.push(start, left(start))
    while (queue.length) {
      const i = queue.pop()!
      if (done[i]) continue
      done[i] = 1
      if (i === end) break
      const x = i % width
      const y = Math.floor(i / width)
      for (let k = 0; k < 8; k++) {
        const dy = k < 3 ? -1 : k < 5 ? 0 : 1
        const dx = steps[k]! - dy * width
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
        const j = i + steps[k]!
        if (done[j]) continue
        const c = this.costOf(j, costs)
        if (!c || (dx && dy && (!this.costOf(i + dx, costs) || !this.costOf(i + dy * width, costs)))) continue
        const g = cost[i]! + (dx && dy ? Math.SQRT2 : 1) * c
        if (g < cost[j]!) {
          cost[j] = g
          from[j] = k
          queue.push(j, g + left(j))
        }
      }
    }
    if (!done[end]) return null
    const path = [end]
    for (let i = end; i !== start; ) path.push((i -= steps[from[i]!]!))
    path.reverse()
    return { path, costs: path.map((i) => cost[i]!) }
  }

  /**
   * A path's corners only: straight wherever that costs hardly more than the bent way did (else it would be pulled back
   * to the shore) and enters nothing closed, too shallow, unknown or doubtful that the path did not.
   */
  straighten({ path, costs: spent }: { path: number[]; costs: number[] }, costs: Costs): number[] {
    const { depth } = this.grid
    // red, unknown and doubtful cells up to each point of the path
    const doubtful = (i: number) => (depth[i]! >= DOUBTFUL || this.isRed(i) ? 1 : 0)
    const before = [0]
    for (const i of path) before.push(before[before.length - 1]! + doubtful(i))
    const fits = (a: number, b: number): boolean => {
      const straight = spent[b]! - spent[a]!
      // on a long leg a hundredth would be more than what a channel or a mark is worth
      const most = straight + Math.min(straight * 0.01, 2) + 0.5
      const clean = before[b + 1]! === before[a]!
      let sum = 0
      return this.#walk(path[a]!, path[b]!, (i, length) => {
        const c = this.costOf(i, costs)
        if (!c || (clean && doubtful(i))) return false
        sum += c * length
        return sum <= most
      })
    }
    const out = [path[0]!]
    let a = 0
    while (a < path.length - 1) {
      // as far as it goes, in growing, then shrinking steps
      let b = a + 1
      let step = 1
      while (step && b < path.length - 1) {
        const next = Math.min(path.length - 1, b + step)
        if (fits(a, next)) {
          b = next
          step *= 2
        } else step = step > 1 ? step >> 1 : 0
      }
      out.push(path[b]!)
      a = b
    }
    return out
  }

  /** Every cell between two, with how much of the way lies in it (in cells). False as soon as `visit` says so. */
  #walk(a: number, b: number, visit: (i: number, length: number) => boolean): boolean {
    const { width } = this.grid
    const [ax, ay] = [(a % width) + 0.5, Math.floor(a / width) + 0.5]
    const [dx, dy] = [(b % width) + 0.5 - ax, Math.floor(b / width) + 0.5 - ay]
    const length = Math.hypot(dx, dy)
    const parts = Math.max(1, Math.ceil(length * 3))
    for (let k = 0; k <= parts; k++) {
      if (!visit(Math.floor(ay + (dy * k) / parts) * width + Math.floor(ax + (dx * k) / parts), length / (parts + 1))) return false
    }
    return true
  }

  /** Each separate water (4 neighbours) that `costs` can sail, numbered from 0, and its size in cells; −1: closed. */
  waters(costs: Costs): { water: Int32Array; sizes: number[] } {
    const { width } = this.grid
    const cells = this.blocked.length
    const water = new Int32Array(cells).fill(-1)
    const stack = new Int32Array(cells)
    const sizes: number[] = []
    for (let start = 0; start < cells; start++) {
      if (water[start]! >= 0 || !this.costOf(start, costs)) continue
      let top = 0
      let size = 0
      stack[top++] = start
      water[start] = sizes.length
      while (top) {
        const i = stack[--top]!
        size++
        const x = i % width
        for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (j < 0 || j >= cells || water[j]! >= 0 || !this.costOf(j, costs)) continue
          water[j] = sizes.length
          stack[top++] = j
        }
      }
      sizes.push(size)
    }
    return { water, sizes }
  }

  /**
   * The cells a route from one place to another starts and ends at: both in one water large enough, the pair moved least.
   * `none`: no such water near one of them; `apart`: only in different ones.
   */
  ends(from: number, to: number, costs: Costs): [number, number] | 'none' | 'apart' {
    const { water, sizes } = this.waters(costs)
    const least = WATER_M2 / this.grid.cellM ** 2
    const [a, b] = [from, to].map((i) => this.#nearest(i, water, (w) => sizes[w]! >= least)) as [Map<number, Near>, Map<number, Near>]
    if (!a.size || !b.size) return 'none'
    let best: { ends: [number, number]; off: number } | null = null
    for (const [w, start] of a) {
      const end = b.get(w)
      if (end && (!best || start.off + end.off < best.off)) best = { ends: [start.cell, end.cell], off: start.off + end.off }
    }
    return best?.ends ?? 'apart'
  }

  /** The nearest cell of each water within `MOVED_MAX_M`. */
  #nearest(at: number, water: Int32Array, large: (water: number) => boolean): Map<number, Near> {
    const { width, height, cellM } = this.grid
    const reach = Math.ceil(MOVED_MAX_M / cellM)
    const [cx, cy] = [at % width, Math.floor(at / width)]
    const found = new Map<number, Near>()
    for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) {
        const w = water[y * width + x]!
        const off = Math.hypot(x - cx, y - cy)
        if (w < 0 || off > reach || !large(w) || off >= (found.get(w)?.off ?? Infinity)) continue
        found.set(w, { cell: y * width + x, off })
      }
    }
    return found
  }
}

interface Near {
  cell: number
  off: number
}
