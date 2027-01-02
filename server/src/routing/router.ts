import { createHash } from 'node:crypto'
import FlatQueue from 'flatqueue'
import { SPARE_M } from '../seascape/along.ts'
import { DRYING, UNKNOWN } from '../seascape/tiles.ts'
import { closed, deepestAround, distanceFrom, DOUBTFUL, type Grid } from './grid.ts'
import type { Lanes } from './lanes.ts'
import { BLOCK, mostFor, Outlook } from './outlook.ts'
import type { Schemes } from './schemes.ts'
import { Walls } from './walls.ts'
import { BESIDE_COST, BESIDE_WALL, CHANGE_COST, CHANNEL_COST, DEEPER, DOUBTFUL_COST, DRIES_M, HIGH_WATER_COST, IN_FAIRWAY, LEAST_COST, MARKED_LESS, MARKED_SHALLOW, MOVED_MAX_M, NETWORK_LATER, NETWORK_M, OPEN_TENTHS, SHORE_M, SLOW_COST, UNKNOWN_COST, UNKNOWN_TIMES, WATER_M2, type Costs } from './rules.ts'

/**
 * The search for a route on a grid (release 0.33): A* in sixteen directions (in eight, a way round
 * a bank counted as long as the straight one: Cuxhaven to Helgoland north of the Vogelsand). Every cell costs its length, times:
 * - tight water more the shallower it is, so that a route goes round it for a small detour but not for a long one
 * - too shallow water (`red`) only where asked for, by what is missing
 * - water of unknown depth and doubtful water (grid.ts) more: for harbours and entrances, no shortcut
 * - water with deeper water close by more, by how much deeper that is
 * - near land and too shallow water up to half more: a preference, so narrow entrances stay possible
 * - a marked channel (`channel`, seamap/channels.ts) hardly more than deep water, whatever the depth there says
 * Never over land, ground that falls dry or `blocked` cells (rocks), nor diagonally between two of them, nor across `walls`.
 * Where the grid shows no water, a network of lines (canals.ts, release 0.34) goes on: its points are numbered on from the
 * grid's cells, and it is entered and left wherever one of them lies in an open cell. One search uses both.
 */
export interface Network {
  /** The points, in cells from the grid's corner. */
  x: number[]
  y: number[]
  ways: { a: number; b: number }[]
  /** The ways at each point. */
  at: number[][]
  /** What each way costs, all of it (in cells); Infinity: closed. */
  cost: Float64Array
}

/** `barred`: closed whatever else is there (a barrier, a bridge too low), a bridge to open, one of unknown height, one too low while looking for what closes the way. */
export const BARRED = { closed: 1, opens: 2, unknown: 3, low: 4 }

interface Step {
  dx: number
  dy: number
  /** In cells. */
  length: number
  /** The cells it passes; null: straight to the next. */
  by: [{ dx: number; dy: number }, { dx: number; dy: number }] | null
}

/** A number for an object, the same for as long as it lives. */
const ids = new WeakMap<object, number>()
let lastId = 0
const idOf = (o: object): number => ids.get(o) ?? (ids.set(o, ++lastId), lastId)

/** Straight and diagonally, then (from 8 on) the eight between those: two cells ahead and one aside. */
const STEPS: Step[] = [
  ...[-1, 0, 1].flatMap((dy) => [-1, 0, 1].filter((dx) => dx || dy).map((dx): Step => ({ dx, dy, length: Math.hypot(dx, dy), by: dx && dy ? [{ dx, dy: 0 }, { dx: 0, dy }] : null }))),
  ...[-2, -1, 1, 2].flatMap((dy) =>
    [-2, -1, 1, 2]
      .filter((dx) => Math.abs(dx) !== Math.abs(dy))
      .map((dx): Step => ({ dx, dy, length: Math.sqrt(5), by: [Math.abs(dx) > 1 ? { dx: dx / 2, dy: 0 } : { dx: 0, dy: dy / 2 }, { dx: Math.sign(dx), dy: Math.sign(dy) }] })),
  ),
]

/** The same as numbers side by side, for the innermost loop. */
const DX = Int32Array.from(STEPS, (s) => s.dx)
const DY = Int32Array.from(STEPS, (s) => s.dy)
const BETWEEN = Uint8Array.from(STEPS, (s) => (s.by ? 1 : 0))

/** A `FlatQueue` over typed arrays that grow: the same order, for many millions of cells. */
class Queue extends FlatQueue<number> {
  constructor() {
    super(1 << 16, Float64Array, Int32Array)
  }

  override push(item: number, priority: number): void {
    if (this.length === this.capacity) {
      this.capacity *= 2
      const [ids, values] = [new Int32Array(this.capacity), new Float64Array(this.capacity)]
      ids.set(this.ids)
      values.set(this.values)
      // as `FlatQueue` keeps those of a fixed size
      this.ids = ids as unknown as number[]
      this.values = values as unknown as number[]
    }
    super.push(item, priority)
  }

  /** Only asked while there is one. */
  override pop(): number {
    return super.pop()!
  }
}

/** A search that looks at more cells than this is worth an outlook (outlook.ts) first, and the next ones are too. */
const SMALL = 700_000
/** It leaves out enough where the way found in the corridor costs at most so many times what the blocks tell. */
const PAYS = 1.03

/** Everything about one grid and draft; `blocked` (1: closed) and `channel` (1: between the marks) can be changed between searches. */
export class Router {
  readonly grid: Grid
  readonly blocked: Uint8Array
  readonly channel: Uint8Array
  /** 1: just outside a channel's marks, where a coarse survey is worth least. */
  readonly beside: Uint8Array
  /** 1: between a channel's marks and clear of them, whatever the depth. */
  readonly marked: Uint8Array
  /** What else makes a cell dearer or cheaper: an index into `SLOW_COST`, 0: nothing. */
  readonly slow: Uint8Array
  /** By `BARRED`; 0: nothing. And what a bridge costs in each of its cells. */
  readonly barred: Uint8Array
  barredCost = [0, 0, 0, 0, 0]
  /** Breakwaters: no step and no line crosses one. */
  readonly walls: Walls
  /** Traffic separation schemes: what they cost depends on the course. */
  schemes: Schemes | null = null
  /** Rows of buoys for pleasure craft. */
  lanes: Lanes | null = null
  readonly #draft: number
  /** What each cell costs in the last `search` (−1: not asked for yet), for what is worked out from its way. */
  readonly #known: Float64Array
  #knownFor: Costs | null = null
  /** The same for other costs, only while a line is moved to the middle of its fairways (`keep`). */
  #kept: { costs: Costs; known: Float64Array } | null = null
  readonly #away: Uint8Array
  readonly #far: number
  /** How much deeper the water close by is (cm), as far as it matters. */
  readonly #deeper: Int16Array
  /** The same as far as it matters in open water. */
  readonly #deeperOut: Int16Array
  /** Within `DEEPER.near` of a marked channel. */
  #besideMarked: Uint8Array
  /** The least any open cell costs, by `BLOCK` (Infinity: all closed, −1: not asked for yet), and in it with the blocks around it. */
  readonly #leastIn: Float64Array
  readonly #leastAround: Float64Array
  readonly #outlook: Outlook
  /** Whether it leaves out enough of the water; null: no search here has looked at more than `SMALL` yet. */
  #outlookPays: boolean | null = null
  readonly #small: number
  /** The traffic in each block (`Schemes.trafficIn`, −1: not asked for yet). */
  readonly #lanesIn = new WeakMap<Schemes, Int32Array>()
  /** Cells, then the network's points. */
  #cost: Float32Array
  /** The step into a cell; −1: from a point of the network. */
  readonly #from: Int8Array
  #done: Uint8Array
  #network: Network | null = null
  /** The network's points by cell, and 1 where a cell has some. */
  readonly #within = new Map<number, number[]>()
  #hasPoints: Uint8Array
  /** `STEPS` on this grid, as numbers side by side: the cells to go on to, and those a step passes. */
  readonly #steps: { to: Int32Array; first: Int32Array; second: Int32Array; length: Float64Array }
  /** Where routes start and end, by what it was worked out from (`state`): a few numbers each. */
  readonly #ends = new Map<string, [number, number] | 'none' | 'apart'>()
  /** Where the search goes on, kept between searches with the room it has grown to. */
  readonly #queue = new Queue()
  /** The last search and what it was worked out from. */
  #last: { state: string; found: { path: number[]; costs: number[] } | null } | null = null

  /** `small`: other than `SMALL`, for tests. */
  constructor(grid: Grid, draftM: number, small = SMALL) {
    this.grid = grid
    this.#small = small
    this.walls = new Walls(grid.width, grid.height)
    this.#draft = Math.round(draftM * 100)
    this.#far = Math.min(255, Math.round((SHORE_M / grid.cellM) * 10))
    this.#away = distanceFrom(grid.width, grid.height, (i) => closed(grid.depth[i]!) || grid.depth[i]! < this.#draft, this.#far)
    const cells = grid.width * grid.height
    const deeperBy = (metres: number) => {
      const enough = this.#draft + (SPARE_M + metres) * 100
      return deepestAround(grid, Math.round(DEEPER.near / grid.cellM), enough).map((d, i) => d - Math.min(enough, Math.max(0, grid.depth[i]!)))
    }
    this.#deeper = deeperBy(DEEPER.channel)
    this.#deeperOut = deeperBy(DEEPER.open)
    this.#besideMarked = new Uint8Array(cells)
    this.blocked = new Uint8Array(cells)
    this.channel = new Uint8Array(cells)
    this.beside = new Uint8Array(cells)
    this.slow = new Uint8Array(cells)
    this.marked = new Uint8Array(cells)
    this.barred = new Uint8Array(cells)
    this.#outlook = new Outlook(grid.width, grid.height)
    this.#leastIn = new Float64Array(this.#outlook.blocks * Math.ceil(grid.height / BLOCK))
    this.#leastAround = new Float64Array(this.#leastIn.length)
    this.#known = new Float64Array(cells)
    this.#cost = new Float32Array(cells)
    this.#from = new Int8Array(cells)
    this.#hasPoints = new Uint8Array(cells)
    const offsets = (of: (s: Step) => { dx: number; dy: number }) => Int32Array.from(STEPS, (s) => of(s).dy * grid.width + of(s).dx)
    const none = { dx: 0, dy: 0 }
    this.#steps = { to: offsets((s) => s), first: offsets((s) => s.by?.[0] ?? none), second: offsets((s) => s.by?.[1] ?? none), length: Float64Array.from(STEPS, (s) => s.length) }
    this.#done = new Uint8Array(cells)
  }

  get cells(): number {
    return this.blocked.length
  }

  get network(): Network | null {
    return this.#network
  }

  /** Lines to go on where the grid shows no water; only their costs may change afterwards. */
  connect(network: Network): void {
    this.#network = network
    this.#within.clear()
    this.#hasPoints.fill(0)
    network.x.forEach((x, point) => {
      const cell = this.#cellAt(x, network.y[point]!)
      if (cell < 0) return
      this.#hasPoints[cell] = 1
      const there = this.#within.get(cell)
      if (there) there.push(point)
      else this.#within.set(cell, [point])
    })
    this.#cost = new Float32Array(this.cells + network.x.length)
    this.#done = new Uint8Array(this.cells + network.x.length)
  }

  #cellAt(x: number, y: number): number {
    const { width, height } = this.grid
    return x >= 0 && y >= 0 && x < width && y < height ? Math.floor(y) * width + Math.floor(x) : -1
  }

  /** Where a cell's middle or a point of the network lies, in cells from the grid's corner. */
  positionOf(i: number): { x: number; y: number } {
    const { width } = this.grid
    if (i >= this.cells) return { x: this.#network!.x[i - this.cells]!, y: this.#network!.y[i - this.cells]! }
    return { x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 }
  }

  placeOf(i: number): [number, number] {
    if (i < this.cells) return this.grid.placeOf(i)
    const { x, y } = this.positionOf(i)
    return this.grid.placeAt(x, y)
  }

  /** The cheapest way from one point of the network to the next. */
  wayBetween(a: number, b: number): number {
    const { ways, at, cost } = this.#network!
    let best = -1
    for (const k of at[a - this.cells]!) {
      const w = ways[k]!
      if (w.a + w.b === a + b - 2 * this.cells && (w.a === b - this.cells || w.b === b - this.cells) && (best < 0 || cost[k]! < cost[best]!)) best = k
    }
    return best
  }

  /** Whether the straight line between two cells or points of the network crosses a breakwater. */
  walled(a: number, b: number): boolean {
    if (!this.walls.count) return false
    const [p, q] = [this.positionOf(a), this.positionOf(b)]
    return this.walls.crossed(p.x, p.y, q.x, q.y)
  }

  /** Whether a step from a cell near a breakwater crosses it, by the cells its path goes through. */
  #stepWalled(i: number, j: number, { by, length }: Step): boolean {
    if (length <= Math.SQRT2) return this.walled(i, j)
    const half = i + by![1].dy * this.grid.width + by![1].dx
    return this.walled(i, half) || this.walled(half, j)
  }

  /** On top by `slow` for a line of the network. */
  slowCostOf = (i: number) => (this.slow[i] === BESIDE_WALL || this.slow[i]! >= IN_FAIRWAY ? 0 : SLOW_COST[this.slow[i]!]!)

  /** On top of `costOf` in a scheme, by the course (`dx`, `dy`, y to the south), and at the rows of buoys for pleasure craft. */
  courseCost(i: number, dx: number, dy: number): number {
    const { schemes, lanes } = this
    // nearly all water lies in neither
    if (!(schemes !== null && schemes.kinds[i]) && !(lanes !== null && lanes.kinds[i])) return 0
    return dx || dy ? (schemes?.extra(i, dx, dy) ?? 0) + (lanes?.extra(i) ?? 0) : 0
  }

  /** What a cell costs per cell of length; 0: closed. */
  costOf(i: number, costs: Costs): number {
    const bar = this.barred[i]!
    if (bar === BARRED.closed) return 0
    const c = this.#waterCost(i, costs)
    return c && bar ? c + this.barredCost[bar]! : c
  }

  /** Whether a cell is open: the same as whether `costOf` is more than 0. */
  #opens(i: number, costs: Costs): boolean {
    if (this.barred[i] === BARRED.closed) return false
    if (this.channel[i]) return true
    const d = this.grid.depth[i]!
    return !closed(d) && !this.blocked[i] && (d >= this.#draft || costs.red !== null)
  }

  /** What cells cost by the last search's costs, as far as `costThen` knows (−1: not asked for yet); null: by others. */
  knownBy(costs: Costs): Float64Array | null {
    return costs === this.#knownFor ? this.#known : null
  }

  /** From now on `costThen` keeps what it works out by these costs as well, until the next search or `keep`. */
  keep(costs: Costs): void {
    this.#kept = { costs, known: (this.#kept?.known ?? new Float64Array(this.cells)).fill(-1) }
  }

  /** The same as when the last search began; nothing may have been closed, opened or priced since. */
  costThen(i: number, costs: Costs): number {
    if (costs !== this.#knownFor) {
      if (costs !== this.#kept?.costs) return this.costOf(i, costs)
      const { known } = this.#kept
      return known[i]! < 0 ? (known[i] = this.costOf(i, costs)) : known[i]!
    }
    const c = this.#known[i]!
    return c < 0 ? (this.#known[i] = this.costOf(i, costs)) : c
  }

  /** No open cell up to `BLOCK` from this place costs less, by the last search's costs; Infinity: none is open. As `costThen`, right after the search only. */
  leastNear = (x: number, y: number): number => this.#least(Math.floor(y / BLOCK) * this.#outlook.blocks + Math.floor(x / BLOCK))

  /** The same for a block and those around it. */
  #least = (block: number): number => {
    const known = this.#leastAround[block]!
    if (known >= 0) return known
    const across = this.#outlook.blocks
    const [bx, by] = [block % across, Math.floor(block / across)]
    let least = Infinity
    for (let y = Math.max(0, by - 1); y <= by + 1; y++) {
      for (let x = Math.max(0, bx - 1); x <= Math.min(across - 1, bx + 1); x++) {
        const there = y * across + x
        if (there >= this.#leastIn.length) continue
        if (this.#leastIn[there]! < 0) this.#leastIn[there] = this.#leastOf(x * BLOCK, y * BLOCK)
        if (this.#leastIn[there]! < least) least = this.#leastIn[there]!
      }
    }
    return (this.#leastAround[block] = least)
  }

  #leastOf(x0: number, y0: number): number {
    const { width, height } = this.grid
    const { schemes, lanes } = this
    let least = Infinity
    for (let y = y0; y < Math.min(height, y0 + BLOCK); y++) {
      for (let i = y * width + x0; i < y * width + Math.min(width, x0 + BLOCK); i++) {
        const c = this.#known[i]! < 0 ? this.costOf(i, this.#knownFor!) : this.#known[i]!
        if (!c) continue
        // what comes on top on any course
        const all = c + (schemes ? schemes.leastExtra(i) : 0) + (lanes ? lanes.extra(i) : 0)
        if (all < least) least = all
      }
    }
    return least
  }

  #waterCost(i: number, costs: Costs): number {
    if (this.channel[i]) return CHANNEL_COST + SLOW_COST[this.slow[i]!]!
    const d = this.grid.depth[i]!
    if (closed(d) || this.blocked[i]) return 0
    const away = this.#away[i]!
    // between marks the shore beside says nothing: that is where the way is (Lemmer, along the dyke)
    const guided = this.marked[i] || this.slow[i] === IN_FAIRWAY
    const shore = (guided ? 0 : costs.shore * (1 - away / this.#far)) + (away && away <= 14 ? costs.edge : 0) + (this.beside[i] ? BESIDE_COST : 0) - (this.marked[i] ? MARKED_LESS : 0) + SLOW_COST[this.slow[i]!]!
    if (d === UNKNOWN) return this.marked[i] ? 1 + MARKED_SHALLOW + shore : (UNKNOWN_COST + shore) * UNKNOWN_TIMES
    if (d === DOUBTFUL) return DOUBTFUL_COST + shore
    // between marks the way is known
    const deeper = guided ? 0 : costs.deeper * Math.min(this.#deeper[i]! / (DEEPER.channel * 100), this.#besideMarked[i] || this.grid.coarse[i] ? 1 : this.#deeperOut[i]! / (DEEPER.open * 100)) ** 2
    // the marks count more than the chart's depth: it needs tide (owner, 2027-01-02)
    if (d < this.#draft && this.marked[i]) return 1 + (MARKED_SHALLOW * (this.#draft - d)) / 100 + shore
    if (d < this.#draft) return costs.red ? costs.red[0] + (costs.red[1] * (this.#draft - d)) / 100 + shore + deeper : 0
    const raised = this.grid.raised?.[i]
    // there at high water: the shallower for the way in, the dearer
    if (raised) return 1 + HIGH_WATER_COST * (Math.max(0, this.#draft + raised - d) / raised) ** 2 + shore + deeper
    const spare = SPARE_M * 100 + this.grid.uncertainty[i]!
    if (d >= this.#draft + spare) return 1 + shore + deeper
    return costs.tight[0] + ((costs.tight[1] - costs.tight[0]) * (this.#draft + spare - d)) / spare + shore + deeper
  }

  /** Once the marked channels are known, or others. */
  markedAnew(): void {
    const { width, height, cellM } = this.grid
    const reach = Math.min(255, Math.round((DEEPER.near / cellM) * 10))
    this.#besideMarked = distanceFrom(width, height, (i) => !!this.marked[i], reach).map((v) => (v < reach ? 1 : 0))
  }

  /** Whether the water here is too shallow for the draft. */
  isRed = (i: number) => this.grid.depth[i]! < this.#draft

  /** Whether it is only just deep enough, or not even that. */
  isTight = (i: number) => this.grid.depth[i]! < this.#draft + SPARE_M * 100

  /** How much water is missing for the draft (m), where the survey is fine enough to tell. */
  missing = (i: number) => (this.grid.coarse[i] ? 0 : Math.max(0, this.#draft - this.grid.depth[i]!) / 100)

  /** The same only with water enough for the boat right beside it; on a bank falling dry, how high nobody says, all of the draft and `DRIES_M`. */
  missingBeside = (i: number): number => {
    const { depth, coarse, width } = this.grid
    const missing = coarse[i] ? 0 : depth[i] === DRYING ? this.#draft / 100 + DRIES_M : this.missing(i)
    if (!missing) return 0
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
      const d = depth[i + y * width + x]
      if (d !== undefined && d >= this.#draft && d < DOUBTFUL) return missing
    }
    return 0
  }

  /** Whether a channel is needed here: too shallow, closed or not known without it. */
  needsChannel = (i: number) => this.isRed(i) || this.grid.depth[i]! >= DOUBTFUL

  /** Whether there is enough water here and in the cells around (`OPEN_TENTHS`): nothing to be guided past. */
  open = (i: number) => !this.needsChannel(i) && this.#away[i]! >= OPEN_TENTHS

  /** Everything a search depends on, as a short text: the same again finds the same way. */
  state(start: number, end: number, costs: Costs): string {
    const hash = createHash('sha1')
    for (const cells of [this.blocked, this.channel, this.beside, this.marked, this.slow, this.barred, this.#besideMarked]) hash.update(cells)
    const net = this.#network
    if (net) hash.update(new Uint8Array(net.cost.buffer, net.cost.byteOffset, net.cost.byteLength))
    // schemes, lanes and the network are replaced, never changed; but which schemes are closed is
    const which = [this.schemes, this.lanes, net].map((o) => (o ? idOf(o) : 0))
    hash.update(JSON.stringify([start, end, costs, this.barredCost, this.walls.count, which]))
    return hash.digest('base64')
  }

  /** The cheapest way between two cells or points of the network, as those passed one after the other; null: there is none. */
  search(start: number, end: number, costs: Costs): { path: number[]; costs: number[] } | null {
    const state = this.state(start, end, costs)
    if (this.#last?.state === state) {
      // what `costThen` was asked since may be of other water
      this.#forget(costs)
    } else {
      this.#forget(costs)
      // the outlook takes longer than a small search
      const found = this.#outlookPays === true ? undefined : this.#searched(start, end, costs, null, this.#outlookPays === null ? this.#small : Infinity)
      this.#last = { state, found: found === undefined ? this.#narrowed(start, end, costs) : found }
    }
    return this.#last.found
  }

  /** What was known of the cells' costs. */
  #forget(costs: Costs): void {
    this.#known.fill(-1)
    this.#leastIn.fill(-1)
    this.#leastAround.fill(-1)
    this.#knownFor = costs
  }

  /** The search without the water where no better way can lead (outlook.ts). */
  #narrowed(start: number, end: number, costs: Costs): { path: number[]; costs: number[] } | null {
    const { width } = this.grid
    const across = this.#outlook.blocks
    const blockOf = (cell: number) => Math.floor(Math.floor(cell / width) / BLOCK) * across + Math.floor((cell % width) / BLOCK)
    const node = (i: number) => (i < this.cells ? blockOf(i) : this.#leastIn.length + i - this.cells)
    const net = this.#network
    const at = Int32Array.from(net?.x ?? [], (x, p) => {
      const cell = this.#cellAt(x, net!.y[p]!)
      return cell < 0 ? -1 : blockOf(cell)
    })
    const ahead = this.#outlook.towards(node(start), node(end), this.#least, this.schemes && this.#traffic(this.schemes), net, at)
    // the blocks are never more closed than their cells
    if (!ahead) return this.#searched(start, end, costs, null)
    const first = this.#searched(start, end, costs, { left: ahead.corridor, most: Number.MAX_VALUE })
    const most = first && mostFor(first.costs.at(-1)!)
    // else nearly as much is left to look at as without: traffic lanes and locks cost more than the blocks tell
    this.#outlookPays = most !== null && most <= ahead.left[node(start)]! * PAYS
    return this.#searched(start, end, costs, most !== null && this.#outlookPays ? { left: ahead.left, most } : null)
  }

  /** What traffic lanes cost on top at least in a block and those around it, by the course. */
  #traffic(schemes: Schemes): (block: number, dx: number, dy: number) => number {
    const across = this.#outlook.blocks
    const known = this.#lanesIn.get(schemes) ?? new Int32Array(this.#leastIn.length).fill(-1)
    this.#lanesIn.set(schemes, known)
    const inside = (block: number) => (known[block]! < 0 ? (known[block] = schemes.trafficIn((block % across) * BLOCK, Math.floor(block / across) * BLOCK, BLOCK)) : known[block]!)
    return (block, dx, dy) => {
      if (!inside(block)) return 0
      let least = Infinity
      let last = 0
      for (const by of [0, -across - 1, -across, -across + 1, -1, 1, across - 1, across, across + 1]) {
        const there = block + by
        const traffic = there >= 0 && there < known.length ? inside(there) : 0
        if (!traffic) return 0
        if (traffic !== last) least = Math.min(least, schemes.extraIn(traffic, dx, dy))
        last = traffic
      }
      return least
    }
  }

  /** `within`: only where what is left from a block (or a point of the network) and the way so far come to at most so much. Undefined: more than so many cells (`giveUp`) looked at. */
  #searched(start: number, end: number, costs: Costs, within: { left: Float64Array; most: number } | null): { path: number[]; costs: number[] } | null
  #searched(start: number, end: number, costs: Costs, within: null, giveUp: number): { path: number[]; costs: number[] } | null | undefined
  #searched(start: number, end: number, costs: Costs, within: { left: Float64Array; most: number } | null, giveUp = Infinity): { path: number[]; costs: number[] } | null | undefined {
    const { width, height } = this.grid
    const known = this.#known
    const hasPoints = this.#hasPoints
    const { to, first: firstOf, second: secondOf, length: lengthOf } = this.#steps
    const across = this.#outlook.blocks
    const blocks = this.#leastIn.length
    const rest = within?.left ?? null
    const most = within?.most ?? Infinity
    const cost = this.#cost.fill(Infinity)
    const from = this.#from.fill(-1)
    const done = this.#done.fill(0)
    const queue = this.#queue
    queue.length = 0
    const net = this.#network
    const cells = this.cells
    // nearly all water lies in neither
    const [inScheme, inLane] = [this.schemes?.kinds ?? null, this.lanes?.kinds ?? null]
    /** Where a point was reached from; and a cell reached from a point. */
    const before = new Int32Array(net?.x.length ?? 0)
    const entered = new Map<number, number>()
    const { x: endX, y: endY } = this.positionOf(end)
    const leftAt = (atX: number, atY: number) => {
      const x = Math.abs(atX - endX)
      const y = Math.abs(atY - endY)
      const long = x > y ? x : y
      const short = x > y ? y : x
      return (long > 2 * short ? long + (Math.sqrt(5) - 2) * short : (Math.sqrt(5) - Math.SQRT2) * long + (2 * Math.SQRT2 - Math.sqrt(5)) * short) * LEAST_COST
    }
    const left = (i: number) => (i < cells ? leftAt((i % width) + 0.5, Math.floor(i / width) + 0.5) : leftAt(net!.x[i - cells]!, net!.y[i - cells]!))
    let looked = 0
    cost[start] = 0
    queue.push(start, left(start))
    while (queue.length) {
      const i = queue.pop()
      if (done[i]) continue
      done[i] = 1
      if (i === end) break
      if (++looked > giveUp) return undefined
      if (i >= cells) {
        const point = i - cells
        for (const k of net!.at[point]!) {
          const w = net!.ways[k]!
          const next = w.a === point ? w.b : w.a
          if (done[cells + next]) continue
          const g = cost[i]! + net!.cost[k]!
          if (g < cost[cells + next]! && !(rest && g + rest[blocks + next]! > most)) {
            cost[cells + next] = g
            before[next] = i
            queue.push(cells + next, g + left(cells + next))
          }
        }
        const cell = this.#cellAt(net!.x[point]!, net!.y[point]!)
        const g = cost[i]! + CHANGE_COST
        if (cell >= 0 && !done[cell] && g < cost[cell]! && this.costThen(cell, costs) && !this.walled(i, cell)) {
          cost[cell] = g
          from[cell] = -1
          entered.set(cell, i)
          queue.push(cell, g + left(cell))
        }
        continue
      }
      for (const point of net && hasPoints[i] ? this.#within.get(i)! : []) {
        const g = cost[i]! + CHANGE_COST
        if (done[cells + point] || (rest && g + rest[blocks + point]! > most) || g >= cost[cells + point]! || this.walled(i, cells + point)) continue
        cost[cells + point] = g
        before[point] = i
        queue.push(cells + point, g + left(cells + point))
      }
      const x = i % width
      const y = (i - x) / width
      const near = this.walls.isNear(i)
      const inside = x > 1 && y > 1 && x < width - 2 && y < height - 2
      const soFar = cost[i]!
      // the innermost loop of all: a few million cells times sixteen
      for (let k = 0; k < 16; k++) {
        const j = i + to[k]!
        const dx = DX[k]!
        const dy = DY[k]!
        if (!inside) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
        }
        if (done[j]) continue
        let c = known[j]!
        if (c < 0) c = known[j] = this.costOf(j, costs)
        if (!c) continue
        const length = lengthOf[k]!
        if (BETWEEN[k]) {
          // no better however cheap the cells beside are
          if (soFar + length * (k >= 8 ? c / 2 : c) >= cost[j]!) continue
          // the two cells beside the step must be open too; a long one leads through them
          const f = i + firstOf[k]!
          let first = known[f]!
          if (first < 0) first = known[f] = this.costOf(f, costs)
          if (!first) continue
          const s = i + secondOf[k]!
          let second = known[s]!
          if (second < 0) second = known[s] = this.costOf(s, costs)
          if (!second) continue
          if (k >= 8) c = c / 2 + (first + second) / 4
        }
        if ((inScheme !== null && inScheme[j]) || (inLane !== null && inLane[j])) c += this.courseCost(j, dx, dy)
        const g = soFar + length * c
        if (g < cost[j]! && !(rest !== null && g + rest[((y + dy) >> 2) * across + ((x + dx) >> 2)]! > most) && !(near && this.#stepWalled(i, j, STEPS[k]!))) {
          cost[j] = g
          from[j] = k
          queue.push(j, g + leftAt(x + dx + 0.5, y + dy + 0.5))
        }
      }
    }
    if (!done[end]) return null
    const path = [end]
    const spent = [cost[end]!]
    for (let i = end; i !== start; ) {
      if (i >= cells) i = before[i - cells]!
      else if (from[i]! < 0) i = entered.get(i)!
      else {
        const { dx, dy, by } = STEPS[from[i]!]!
        const back = i - dy * width - dx
        // a long step's cell halfway: the path goes from cell to cell
        if (from[i]! >= 8) {
          path.push(back + by![1].dy * width + by![1].dx)
          spent.push((cost[i]! + cost[back]!) / 2)
        }
        i = back
      }
      path.push(i)
      spent.push(cost[i]!)
    }
    return { path: path.reverse(), costs: spent.reverse() }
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
      if (this.walled(path[a]!, path[b]!)) return false
      const clean = before[b + 1]! === before[a]!
      const [p, q] = [this.positionOf(path[a]!), this.positionOf(path[b]!)]
      let sum = 0
      return this.#walk(path[a]!, path[b]!, (i, length) => {
        const c = this.costOf(i, costs)
        if (!c || (clean && doubtful(i))) return false
        sum += (c + this.courseCost(i, q.x - p.x, q.y - p.y)) * length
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

  /** Each separate water (4 neighbours; beside breakwaters by the search's own steps, as an entrance may be open slantwise only) that `costs` can sail, numbered from 0, and its size in cells; −1: closed. */
  waters(costs: Costs): { water: Int32Array; sizes: number[] } {
    const { width } = this.grid
    const cells = this.blocked.length
    const water = new Int32Array(cells).fill(-1)
    const stack = new Int32Array(cells)
    const sizes: number[] = []
    /** 1: open, 2: closed. */
    const seen = new Uint8Array(cells)
    const open = (i: number) => (seen[i] ||= this.#opens(i, costs) ? 1 : 2) === 1
    for (let start = 0; start < cells; start++) {
      if (water[start]! >= 0 || !open(start)) continue
      let top = 0
      let size = 0
      stack[top++] = start
      water[start] = sizes.length
      while (top) {
        const i = stack[--top]!
        size++
        const x = i % width
        if (this.walls.isNear(i)) {
          for (const step of STEPS) {
            const { dx, dy, by } = step
            const j = i + dy * width + dx
            if (x + dx < 0 || x + dx >= width || j < 0 || j >= cells || water[j]! >= 0 || !open(j)) continue
            if ((by && !by.every((c) => open(i + c.dy * width + c.dx))) || this.#stepWalled(i, j, step)) continue
            water[j] = sizes.length
            stack[top++] = j
          }
          continue
        }
        for (let k = 0; k < 4; k++) {
          const j = k === 0 ? (x ? i - 1 : -1) : k === 1 ? (x < width - 1 ? i + 1 : -1) : k === 2 ? i - width : i + width
          if (j < 0 || j >= cells || water[j]! >= 0 || !open(j)) continue
          water[j] = sizes.length
          stack[top++] = j
        }
      }
      sizes.push(size)
    }
    return { water, sizes }
  }

  /**
   * The cells a route from one place to another starts and ends at (or points of the network): both in one water large
   * enough, the pair moved least. Waters the network leads between are one. `none`: no such water near one of them; `apart`: only in different ones.
   */
  ends(from: number, to: number, costs: Costs): [number, number] | 'none' | 'apart' {
    const state = this.state(from, to, costs)
    let found = this.#ends.get(state)
    if (!found) this.#ends.set(state, (found = this.#endsIn(from, to, costs)))
    return found
  }

  #endsIn(from: number, to: number, costs: Costs): [number, number] | 'none' | 'apart' {
    const { water, sizes } = this.waters(costs)
    const least = WATER_M2 / this.grid.cellM ** 2
    const net = this.#network
    // waters, then the network's points, joined as far as there is an open way
    const joined = Int32Array.from({ length: sizes.length + (net?.x.length ?? 0) }, (_, i) => i)
    const whole = (i: number): number => {
      while (joined[i] !== i) i = joined[i] = joined[joined[i]!]!
      return i
    }
    net?.ways.forEach((w, k) => {
      if (net.cost[k]! < Infinity) joined[whole(sizes.length + w.a)] = whole(sizes.length + w.b)
    })
    for (const [cell, points] of net ? this.#within : []) if (water[cell]! >= 0) for (const p of points) if (!this.walled(cell, this.cells + p)) joined[whole(sizes.length + p)] = whole(water[cell]!)
    const large = new Float64Array(joined.length)
    sizes.forEach((size, w) => (large[whole(w)]! += size / least))
    net?.ways.forEach((w, k) => {
      if (net.cost[k]! < Infinity) large[whole(sizes.length + w.a)]! += (Math.hypot(net.x[w.a]! - net.x[w.b]!, net.y[w.a]! - net.y[w.b]!) * this.grid.cellM) / NETWORK_M
    })
    const [a, b] = [from, to].map((i) => this.#nearest(i, water, sizes.length, whole, (w) => large[w]! >= 1)) as [Map<number, Near>, Map<number, Near>]
    if (!a.size || !b.size) return 'none'
    let best: { ends: [number, number]; off: number } | null = null
    for (const [w, start] of a) {
      const end = b.get(w)
      if (end && (!best || start.off + end.off < best.off)) best = { ends: [start.cell, end.cell], off: start.off + end.off }
    }
    return best?.ends ?? 'apart'
  }

  /** The nearest cell or point of each water within `MOVED_MAX_M`. */
  #nearest(at: number, water: Int32Array, waters: number, whole: (water: number) => number, large: (water: number) => boolean): Map<number, Near> {
    const { width, height, cellM } = this.grid
    const reach = Math.ceil(MOVED_MAX_M / cellM)
    const [cx, cy] = [at % width, Math.floor(at / width)]
    const found = new Map<number, Near>()
    for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) {
        const cell = y * width + x
        const off = Math.hypot(x - cx, y - cy)
        if (off > reach) continue
        const near = (i: number, water: number, off: number) => {
          const w = whole(water)
          if (large(w) && off < (found.get(w)?.off ?? Infinity)) found.set(w, { cell: i, off })
        }
        if (water[cell]! >= 0) near(cell, water[cell]!, off)
        for (const point of (this.#network && this.#within.get(cell)) ?? []) {
          // one no way leads from is none
          if (this.#network!.at[point]!.some((k) => this.#network!.cost[k]! < Infinity)) near(this.cells + point, waters + point, off + NETWORK_LATER)
        }
      }
    }
    return found
  }
}

interface Near {
  cell: number
  off: number
}
