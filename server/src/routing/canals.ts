import { mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import { keyOf, plainName, type Closure, type Listing } from '../registers/register.ts'
import { markedFairways } from '../seamap/channels.ts'
import { decodeTile } from '../seamap/features.ts'
import { landIn } from '../seamap/land.ts'
import { SEAMAP_ZOOM } from '../seamap/tiles.ts'
import { barriersIn, canalsThroughLakes, GATE_M, gatesIn, LEAD_M, noEntryIn, Waterways, WATERWAYS_ZOOM, WIDEST_M } from '../seamap/waterways.ts'
import { LAND } from '../seascape/tiles.ts'
import { closed, type Grid } from './grid.ts'
import { Passages, type Bridge, type ClosedLock } from './passages.ts'
import { BARRED, type Router } from './router.ts'
import { BEAM_M, BESIDE_CHAMBER_M, CLOSED_TOLL, CLOSES_LINES, DIRECTIONS, FAIRWAY_SHALLOW, IN_LINE, JOINED, LOCK_SIDE_M, LONGEST_M, NARROW, NARROW_M, NARROW_RUN_M, NO_ENTRY_M, NO_ENTRY_ROW_M, ON_GATE_M, PUDDLE_M2, SAME_LOCK_M, SINGLE_M, SLUICE_M, SPAN_M, TALL_M, THROUGH_RED, TOLL, TO_LAND, WIDER_M, type Costs } from './rules.ts'

/**
 * Canals, rivers and fairways beside the grid of depths (release 0.34, suggested routes): the network of their lines
 * (seamap/waterways.ts) with its bridges and locks (passages.ts), put on the search (router.ts), and on the grid the
 * bridges and barriers over open water. Made from the tiles of a whole area at zoom 11, then corrected by those at
 * zoom 14 along each line found (`read`): culverts, canals too narrow for the boat, more bridges and clearances.
 * Owner's decisions 2026-12-24: open water rather than canals; a bridge of unknown height only without a reasonable way else;
 * boats higher than `TALL_M` keep out of narrow canals, whose bridges are often not mapped, unless there is no way else.
 */
export interface Boat {
  /** m; null: not known, bridges say nothing. */
  airHeight: number | null
  beam: number | null
}

/** What a line passes on canals and under bridges. */
export interface Passed {
  /** m on the network. */
  canals: number
  /** Of these in canals so narrow that bridges may be missing on the map, for a high boat (m). */
  narrow: number
  locks: { name: string | null }[]
  /** Those to open, of unknown height, or (`blockers`) too low. */
  bridges: { name: string | null; verdict: Bridge['verdict']; clearance: number | null; /** Out of service now. */ closure: Closure | null; /** [lon, lat] */ at: [number, number] }[]
  /** Locks out of service now; when looking for what closes the way also those not worked, or too narrow. */
  closedLocks: { name: string | null; closure: Closure | null; at: [number, number] }[]
}

interface P {
  x: number
  y: number
}

const middleOf = (points: P[]): P => points[Math.floor(points.length / 2)]!
const apart = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)

/** How far a place is from a leg. */
const beside = (p: P, a: P, b: P): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
}

/** Whether two legs cross. */
const cross = (a: P, b: P, c: P, d: P): boolean => {
  const side = (p: P, q: P, r: P) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
}

export class Canals {
  readonly net: Waterways
  readonly #router: Router
  readonly #grid: Grid
  readonly #boat: Boat
  readonly #passages: Passages
  /** Closed for the whole length of the cells they cross. */
  readonly #barriers: [P, P][] = []
  /** Ways a dam, a weir or a row of buoys that say no entry crosses. One beside a canal, as at most locks, leaves its line open. */
  readonly #dammed = new Set<number>()
  /** Closed by a bridge, without the barriers. */
  #walled: Uint8Array = new Uint8Array(0)
  /** Fairways between red and green marks. */
  readonly #marked = new Set<number>()
  readonly #gates: P[] = []
  readonly #noEntry: P[] = []
  readonly #leads: [P, P][] = []
  /** The ways whose middle lies in each tile at zoom 14. */
  readonly #byTile = new Map<string, number[]>()
  readonly #lands = new Map<string, ReturnType<typeof landIn>>()
  readonly #cost: Float64Array
  /** In canals too narrow for the boat, or (a high one) better avoided. */
  readonly #shut = new Set<number>()
  readonly #narrow = new Set<number>()
  #extra: Float64Array
  #bridges: Map<number, Bridge[]> = new Map()
  #closedLocks: Map<number, ClosedLock> = new Map()
  readonly #doors = new Map<number, Bridge>()
  /** What a bridge too low or a closed lock costs (m); null: no way through. */
  #closedToll: number | null = null
  /** Whether tiles were read since the bridges and locks were judged: done once their prices are asked for. */
  #stale = true

  /** `closing`: what is out of service now closes its way (passages.ts). */
  constructor(router: Router, tiles: Tile[], boat: Boat, register?: Listing[], closing = false) {
    const { grid } = router
    this.#router = router
    this.#grid = grid
    this.#boat = boat
    const plane = { unit: grid.cellM, at: grid.positionOf, place: grid.placeAt }
    const { water, sizes } = router.waters(THROUGH_RED)
    const least = PUDDLE_M2 / grid.cellM ** 2
    this.net = new Waterways(tiles, WATERWAYS_ZOOM, plane, (p) => {
      const cell = this.#cellOf(p)
      return cell >= 0 && water[cell]! >= 0 && sizes[water[cell]!]! >= least
    })
    this.#passages = new Passages(plane, boat.airHeight, { register, beam: boat.beam, closing })
    for (const t of tiles) if (t.data) this.#passages.add(decodeTile(t.data, t.x, t.y, WATERWAYS_ZOOM), WATERWAYS_ZOOM)
    this.#addBarriers(tiles, WATERWAYS_ZOOM)
    this.#closeAcrossChambers()
    this.#findMarked(tiles)
    this.net.ways.forEach((_, way) => {
      const key = this.#tileOf(way)
      const there = this.#byTile.get(key)
      if (there) there.push(way)
      else this.#byTile.set(key, [way])
    })
    this.#cost = new Float64Array(this.net.ways.length)
    this.#extra = new Float64Array(this.net.ways.length)
    router.connect({ x: this.net.x, y: this.net.y, ways: this.net.ways, at: this.net.at, cost: this.#cost })
  }

  #findMarked(tiles: Tile[]): void {
    for (const { a, b, half } of markedFairways(tiles, WATERWAYS_ZOOM)) {
      const [p, q] = [this.#grid.positionOf(...a), this.#grid.positionOf(...b)]
      const parts = Math.max(1, Math.ceil(apart(p, q)))
      for (let k = 0; k <= parts; k++) {
        for (const { way } of this.net.near({ x: p.x + ((q.x - p.x) * k) / parts, y: p.y + ((q.y - p.y) * k) / parts }, half)) this.#marked.add(way)
      }
    }
  }

  /** On which side of a shore at `p` the nearest canal runs, `n` to land: −1 before it, 1 beyond; 0: none within a cell. */
  sideOf(p: P, { nx, ny }: { nx: number; ny: number }): number {
    let best = { off: Infinity, side: 0 }
    for (const { way, off } of this.net.near(p, this.#grid.cellM)) {
      const w = this.net.ways[way]!
      if (w.line < 0 || w.fairway || off >= best.off) continue
      const m = this.#middle(way)
      best = { off, side: Math.sign((m.x - p.x) * nx + (m.y - p.y) * ny) }
    }
    return best.side
  }

  #middle(way: number): P {
    const { a, b } = this.net.ways[way]!
    return { x: (this.net.x[a]! + this.net.x[b]!) / 2, y: (this.net.y[a]! + this.net.y[b]!) / 2 }
  }

  #tileOf(way: number): string {
    const { x, y } = this.#middle(way)
    const [lon, lat] = this.#grid.placeAt(x, y)
    const n = 2 ** SEAMAP_ZOOM
    return `${Math.floor(mercatorX(lon, n))}/${Math.floor(mercatorY(lat, n))}`
  }

  #cellOf({ x, y }: P): number {
    const { width, height } = this.#grid
    return x >= 0 && y >= 0 && x < width && y < height ? Math.floor(y) * width + Math.floor(x) : -1
  }

  readonly #onLand = (lon: number, lat: number): boolean | null => {
    const n = 2 ** SEAMAP_ZOOM
    return this.#lands.get(`${Math.floor(mercatorX(lon, n))}/${Math.floor(mercatorY(lat, n))}`)?.(lon, lat) ?? null
  }

  /** Where the map's land does not close a line. */
  readonly #passable = (lon: number, lat: number): boolean => {
    if (this.#passages.inLock(lon, lat)) return true
    return this.#onGate(lon, lat) || this.#onLead(lon, lat)
  }

  readonly #onGate = (lon: number, lat: number): boolean => {
    const p = this.#grid.positionOf(lon, lat)
    return this.#gates.some((g) => apart(g, p) * this.#grid.cellM <= GATE_M)
  }

  /** Right beside a canal drawn as a flow line only. */
  readonly #onLead = (lon: number, lat: number): boolean => {
    const p = this.#grid.positionOf(lon, lat)
    return this.#leads.some(([a, b]) => beside(p, a, b) * this.#grid.cellM <= LEAD_M)
  }

  /** What tiles at zoom 14 say about the lines and bridges in them. */
  read(tiles: Tile[]): void {
    const [changes, barriers] = [this.#passages.changes, this.#barriers.length]
    const fresh: number[] = []
    for (const t of tiles) {
      const key = `${t.x}/${t.y}`
      if (!t.data || this.#lands.has(key)) continue
      this.#lands.set(key, landIn([t]))
      this.#passages.add(decodeTile(t.data, t.x, t.y), SEAMAP_ZOOM)
      fresh.push(...(this.#byTile.get(key) ?? []))
      for (const p of noEntryIn(t, SEAMAP_ZOOM)) this.#closeAt(this.#grid.positionOf(...p))
    }
    this.#addBarriers(tiles, SEAMAP_ZOOM)
    const gates = gatesIn(tiles, SEAMAP_ZOOM).map((p) => this.#grid.positionOf(...p))
    this.#gates.push(...gates)
    this.#closeSluices(gates)
    for (const [a, b] of canalsThroughLakes(tiles, SEAMAP_ZOOM)) this.#leads.push([this.#grid.positionOf(...a), this.#grid.positionOf(...b)])
    // in the order they were made, those of a line follow each other
    this.#compare(fresh.sort((a, b) => a - b))
    if (this.#passages.changes > changes || this.#barriers.length > barriers) this.#stale = true
  }

  /** Ways one after the other against the map's land: over it, or too narrow. */
  #compare(ways: number[]): void {
    const { net } = this
    net.check(this.#onLand, this.#passable, ways, (lon, lat) => (this.#onLead(lon, lat) ? 'lead' : this.#onGate(lon, lat) ? 'gate' : null))
    const least = (this.#boat.beam ?? BEAM_M) + WIDER_M
    const tall = (this.#boat.airHeight ?? 0) > TALL_M
    for (const way of ways) if (net.ways[way]!.width === null) net.measure(way, this.#onLand)
    const mark = (below: number, to: Set<number>) => {
      let run: number[] = []
      let length = 0
      const end = () => {
        if (length >= NARROW_RUN_M) for (const way of run) to.add(way)
        run = []
        length = 0
      }
      ways.forEach((way, k) => {
        const w = net.ways[way]!
        const last = k ? net.ways[ways[k - 1]!]! : null
        if (last && last.a !== w.a && last.b !== w.a && last.a !== w.b && last.b !== w.b) end()
        const { x, y } = this.#middle(way)
        // a join is measured at its middle only, which may lie in a gate; whether it leads over land is known
        if (w.width === null || w.width >= below || (w.line < 0 && w.width === 0) || w.fairway || this.#passages.lockAt(x, y)) return end()
        run.push(way)
        length += w.length
      })
      end()
    }
    mark(Math.min(least, WIDEST_M), this.#shut)
    if (tall) mark(NARROW_M, this.#narrow)
  }

  #addBarriers(tiles: Tile[], zoom: number): void {
    for (const { kind, leg } of barriersIn(tiles, zoom)) {
      const [a, b] = leg.map((p) => this.#grid.positionOf(...p)) as [P, P]
      this.#barriers.push([a, b])
      if (!CLOSES_LINES.has(kind)) continue
      this.#closeAcross(a, b)
    }
  }

  /** Closes the lines that cross a leg. */
  #closeAcross(a: P, b: P): void {
    const { x, y, ways } = this.net
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    for (const { way } of this.net.near(middle, (apart(a, b) / 2) * this.#grid.cellM + 1)) {
      const w = ways[way]!
      if (cross(a, b, { x: x[w.a]!, y: y[w.a]! }, { x: x[w.b]!, y: y[w.b]! })) this.#dammed.add(way)
    }
  }

  /** A buoy that says no entry: the lines right past it, and through its row. */
  #closeAt(p: P): void {
    const { cellM } = this.#grid
    for (const { way } of this.net.near(p, NO_ENTRY_M)) this.#dammed.add(way)
    for (const other of this.#noEntry) if (apart(p, other) * cellM <= NO_ENTRY_ROW_M) this.#closeAcross(p, other)
    this.#noEntry.push(p)
  }

  /**
   * Beside a lock whose chambers a register lists, a line through gates in none of them is a weir's, a sluice's or a fish
   * pass's (owner, 2026-12-25: the two passages beside the Oranjesluizen).
   */
  #closeSluices(gates: P[]): void {
    const { x, y, ways } = this.net
    const { cellM } = this.#grid
    const { chambers } = this.#passages
    if (!chambers.length) return
    for (const gate of gates) {
      // those before a lock, as against storms, are on its own way
      const near = chambers.filter((c) => c.from(gate) * cellM <= SLUICE_M && c.abreast(gate, ON_GATE_M / cellM))
      if (!near.length) continue
      for (const { way } of this.net.near(gate, ON_GATE_M)) {
        const w = ways[way]!
        const [a, b] = [{ x: x[w.a]!, y: y[w.a]! }, { x: x[w.b]!, y: y[w.b]! }]
        // a line drawn a little beside its chamber is still the chamber's; of any: two side by side may be set off, so that the gate
        // at one's end is abreast of the other only (the Houtribsluizen, 2026-12-25)
        if (!chambers.some((c) => c.beside(a, b) * cellM <= BESIDE_CHAMBER_M)) this.#dammed.add(way)
      }
    }
  }

  /** A join across a chamber that has a line of its own, from outside to outside, leads over its walls (the Oranjesluizen again). */
  #closeAcrossChambers(): void {
    const { x, y, ways } = this.net
    const { cellM } = this.#grid
    for (const c of this.#passages.chambers) {
      const there = this.net.near(c.middle, c.reach * cellM).filter(({ way }) => {
        const w = ways[way]!
        return c.beside({ x: x[w.a]!, y: y[w.a]! }, { x: x[w.b]!, y: y[w.b]! }) === 0
      })
      if (!there.some(({ way }) => ways[way]!.line >= 0)) continue
      for (const { way } of there) {
        const w = ways[way]!
        if (w.line < 0 && c.from({ x: x[w.a]!, y: y[w.a]! }) > 0 && c.from({ x: x[w.b]!, y: y[w.b]! }) > 0) this.#dammed.add(way)
      }
    }
  }

  /** Bridges and locks again, on the lines and over open water. */
  #judge(): void {
    this.#stale = false
    const { extra, bridges, closedLocks } = this.#passages.tolls(this.net)
    this.#extra = extra
    this.#bridges = bridges
    this.#closedLocks = closedLocks
    this.#bar()
  }

  /** Whether the depths show water a boat may be in, so that the search goes there by itself. */
  #isWater(cell: number): boolean {
    return cell >= 0 && !closed(this.#grid.depth[cell]!)
  }

  /** Bridges over open water as walls on the grid with a door at each span the boat may pass, and barriers as walls without. */
  #bar(): void {
    const { barred, barredCost } = this.#router
    const { cellM } = this.#grid
    barred.fill(0)
    this.#doors.clear()
    // a door is about three cells deep
    barredCost[BARRED.opens] = TOLL.opens / 3 / cellM
    barredCost[BARRED.unknown] = TOLL.unknown / 3 / cellM
    barredCost[BARRED.low] = (this.#closedToll ?? 0) / 3 / cellM
    const passable = (b: Bridge) => b.verdict !== 'tooLow' || this.#closedToll !== null
    const doors: { at: P; bridge: Bridge }[] = []
    const all = this.#passages.bridges.filter((b) => b.points.some((p) => this.#beside(p)))
    const alone = new Set(all)
    for (const spans of this.#long(all)) {
      for (const b of spans) alone.delete(b)
      if (spans.every((b) => b.verdict === 'fits')) continue
      const at = spans.map((b) => middleOf(b.points))
      const [first, last] = [at[0]!, at.at(-1)!]
      const length = apart(first, last)
      const [ux, uy] = [(last.x - first.x) / length, (last.y - first.y) / length]
      const most = Math.min(TO_LAND.most / cellM, Math.max(TO_LAND.least / cellM, length * TO_LAND.times))
      this.#wall(first, this.#toLand(first, -ux, -uy, most) ?? first)
      this.#wall(last, this.#toLand(last, ux, uy, most) ?? last)
      for (let k = 1; k < at.length; k++) this.#wall(at[k - 1]!, at[k]!)
      // the span that opens may have a name of its own: it lies on the wall
      spans.forEach((bridge, k) => passable(bridge) && doors.push({ at: at[k]!, bridge }))
    }
    for (const bridge of alone) {
      if (bridge.verdict === 'fits') continue
      const at = middleOf(bridge.points)
      const across = this.#across(bridge)
      if (across) this.#wall(...across)
      // one with a span beside it that opens: that one is the door
      if (bridge.verdict !== 'mustOpen' && this.#passages.opensBeside(bridge)) continue
      if (passable(bridge)) doors.push({ at, bridge })
      else if (!across) this.#wall(at, at)
    }
    // the one that opens last: it counts where both lie close together
    const rank = { tooLow: 0, unknown: 1, mustOpen: 2, fits: 3 }
    const kind = { tooLow: BARRED.low, unknown: BARRED.unknown, mustOpen: BARRED.opens, fits: 0 }
    doors.sort((a, b) => rank[a.bridge.verdict] - rank[b.bridge.verdict])
    for (const { at, bridge } of doors) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cell = this.#cellOf({ x: at.x + dx, y: at.y + dy })
          if (cell < 0) continue
          barred[cell] = kind[bridge.verdict]
          if (bridge.verdict === 'fits') this.#doors.delete(cell)
          else this.#doors.set(cell, bridge)
        }
      }
    }
    this.#walled = Uint8Array.from(barred)
    for (const [a, b] of this.#barriers) this.#wall(a, b)
    // a wide chamber looks like open water in the depths (IJmuiden, 70 m): through it only on its line, as a lock
    const most = LOCK_SIDE_M / cellM
    for (const { from, to, ux, uy } of this.#passages.lockLines(this.net)) {
      const steps = Math.ceil(apart(from, to) * 2)
      // all of it: the line may not be joined between its gates either
      for (let k = 0; k <= steps; k++) {
        const at = { x: from.x + ((to.x - from.x) * k) / (steps || 1), y: from.y + ((to.y - from.y) * k) / (steps || 1) }
        if (!this.#beside(at)) continue
        const [a, b] = [this.#toLand(at, -uy, ux, most), this.#toLand(at, uy, -ux, most)]
        this.#wall(a ?? at, b ?? at)
      }
    }
  }

  #beside({ x, y }: P): boolean {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (this.#isWater(this.#cellOf({ x: x + dx, y: y + dy }))) return true
    return false
  }

  /** Spans of one name in a row, in order along it. */
  #long(all: Bridge[]): Bridge[][] {
    const { cellM } = this.#grid
    const named = new Map<string, Bridge[]>()
    for (const b of all) {
      const name = b.name?.replace(/[,(].*/, '').trim()
      if (!name) continue
      const there = named.get(name)
      if (there) there.push(b)
      else named.set(name, [b])
    }
    const at = (b: Bridge) => middleOf(b.points)
    /** In order from one end; and which way they run. */
    const inOrder = (row: Bridge[]): Bridge[] => {
      const farthest = (from: Bridge) => row.reduce((best, b) => (apart(at(b), at(from)) > apart(at(best), at(from)) ? b : best), from)
      const end = farthest(row[0]!)
      return [...row].sort((a, b) => apart(at(a), at(end)) - apart(at(b), at(end)))
    }
    const rows: Bridge[][] = []
    for (const list of named.values()) {
      const left = new Set(list)
      const own: Bridge[][] = []
      while (left.size) {
        const start = [...left][0]!
        left.delete(start)
        const row = [start]
        for (const b of row) {
          for (const o of left) {
            if (apart(at(b), at(o)) * cellM > SPAN_M) continue
            left.delete(o)
            row.push(o)
          }
        }
        // less than a cell or so: one bridge mapped twice
        const sorted = inOrder(row)
        if (apart(at(sorted[0]!), at(sorted.at(-1)!)) >= 1.5) own.push(sorted)
      }
      // only the spans at both ends are mapped (Zeelandbrug): rows that point at each other are one
      for (let i = 0; i < own.length; i++) {
        for (let k = i + 1; k < own.length; k++) {
          const [a, b] = [own[i]!, own[k]!]
          const [from, to] = [at(a[0]!), at(b[0]!)]
          const along = (row: Bridge[]) => {
            const [p, q] = [at(row[0]!), at(row.at(-1)!)]
            const [dx, dy, ex, ey] = [q.x - p.x, q.y - p.y, to.x - from.x, to.y - from.y]
            return Math.abs(dx * ey - dy * ex) / (Math.hypot(dx, dy) * Math.hypot(ex, ey)) < IN_LINE
          }
          if (apart(from, to) * cellM > LONGEST_M || !along(a) || !along(b)) continue
          own[i] = inOrder([...a, ...b])
          own.splice(k, 1)
          k = i
        }
      }
      rows.push(...own)
    }
    return rows
  }

  /** The way from shore to shore a single bridge takes: along its line, else (a point) where the water is narrowest. */
  #across(bridge: Bridge): [P, P] | null {
    const most = SINGLE_M / this.#grid.cellM
    const at = middleOf(bridge.points)
    const along = (ux: number, uy: number): [P, P] | null => {
      const [a, b] = [this.#toLand(at, -ux, -uy, most), this.#toLand(at, ux, uy, most)]
      return a && b && apart(a, b) <= most ? [a, b] : null
    }
    const [first, last] = [bridge.points[0]!, bridge.points.at(-1)!]
    const length = apart(first, last)
    if (length > 0.5) return along((last.x - first.x) / length, (last.y - first.y) / length)
    let best: [P, P] | null = null
    for (let k = 0; k < DIRECTIONS; k++) {
      const angle = (k / DIRECTIONS) * Math.PI
      const found = along(Math.cos(angle), Math.sin(angle))
      if (found && (!best || apart(...found) < apart(...best))) best = found
    }
    return best
  }

  /** The nearest land from a place in one direction. */
  #toLand(from: P, ux: number, uy: number, most: number): P | null {
    for (let k = 0; k <= most; k += 0.5) {
      const p = { x: from.x + ux * k, y: from.y + uy * k }
      const cell = this.#cellOf(p)
      if (cell < 0) return null
      if (this.#grid.depth[cell] === LAND && this.#isShore(p)) return p
    }
    return null
  }

  /** Land, not a bridge's pillar: at least as much of it around as at a straight shore. */
  #isShore({ x, y }: P): boolean {
    let land = 0
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (this.#grid.depth[this.#cellOf({ x: x + dx, y: y + dy })] === LAND) land++
    return land >= 10
  }

  #wall(a: P, b: P): void {
    const { barred } = this.#router
    const { width } = this.#grid
    const parts = Math.max(1, Math.ceil(apart(a, b) * 8))
    let last = -1
    for (let k = 0; k <= parts; k++) {
      const cell = this.#cellOf({ x: a.x + ((b.x - a.x) * k) / parts, y: a.y + ((b.y - a.y) * k) / parts })
      if (cell < 0) continue
      barred[cell] = BARRED.closed
      // no gap at the corner between two cells
      if (last >= 0 && last !== cell && last % width !== cell % width && Math.floor(last / width) !== Math.floor(cell / width)) barred[Math.floor(last / width) * width + (cell % width)] = BARRED.closed
      last = cell
    }
  }

  /**
   * From now on under bridges too low as well, at a price: to find out which one closes the way.
   */
  openAll(toll = CLOSED_TOLL): void {
    this.#closedToll = toll
    this.#judge()
  }

  /** A join may be longer than a cell: whether it leads through a bridge's wall anywhere. */
  #overWall(a: number, b: number): boolean {
    const { x, y } = this.net
    const [dx, dy] = [x[b]! - x[a]!, y[b]! - y[a]!]
    const parts = Math.ceil(Math.hypot(dx, dy) * 2)
    for (let k = 0; k <= parts; k++) {
      const cell = this.#cellOf({ x: x[a]! + (dx * k) / parts, y: y[a]! + (dy * k) / parts })
      if (this.#isWater(cell) && this.#walled[cell] === BARRED.closed) return true
    }
    return false
  }

  /** Whether a join leads over a breakwater. Not asked of a mapped line: that is where boats go. */
  #overBreakwater({ line, a, b }: { line: number; a: number; b: number }): boolean {
    const { x, y } = this.net
    return line < 0 && this.#router.walls.crossed(x[a]!, y[a]!, x[b]!, y[b]!)
  }

  /** What each way costs now. `shut`: cells no line may go through, whatever the map draws there. */
  price(costs: Costs, shut: (cell: number, water: boolean) => boolean): void {
    if (this.#stale) this.#judge()
    const { cellM } = this.#grid
    const { barredCost, slowCostOf } = this.#router
    /** Counted on a line already: not again where the line goes on over its door on the grid. */
    const onLines = new Set([...this.#bridges.values()].flat())
    this.net.ways.forEach((w, way) => {
      const cell = this.#cellOf(this.#middle(way))
      const water = this.#isWater(cell)
      let extra = this.#extra[way]!
      if (this.#closedToll !== null && extra === Infinity && !w.land) extra = this.#closedToll
      const bar = w.line < 0 && this.#overWall(w.a, w.b) ? BARRED.closed : cell >= 0 && water ? this.#walled[cell]! : 0
      if (cell < 0 || w.land || this.#dammed.has(way) || this.#shut.has(way) || extra === Infinity || bar === BARRED.closed || shut(cell, water) || this.#overBreakwater(w)) {
        this.#cost[way] = Infinity
        return
      }
      // a join over open water never cheaper than that water: no way out and back over two of them (Hamford Water, 2026-12-28)
      const factor = w.line < 0 ? Math.max(JOINED, water ? this.#router.costOf(cell, costs) : 0) : this.#narrow.has(way) ? NARROW : costs.canal
      // through open water the depths decide, not a line on the map alone, fairway or river: channels move. Where marks agree with it, they do
      // a river's line only with water enough right beside: elsewhere it may be the only way (the Biesbosch)
      const missing = this.#marked.has(way) ? 0 : water && w.fairway ? this.#router.missing(cell) : this.#router.missingBeside(cell)
      // never cheaper than water just deep enough beside it (before Den Oever, 2026-12-25)
      const shallow = missing ? Math.max(costs.tight[1] + costs.edge, FAIRWAY_SHALLOW * missing) : 0
      this.#cost[way] = (w.length * (factor + shallow + slowCostOf(cell) + (extra || (w.line >= 0 && onLines.has(this.#doors.get(cell)!)) ? 0 : (barredCost[bar] ?? 0))) + extra) / cellM
    })
  }

  /** The ways between points of the network one after the other. */
  #waysOf(points: number[]): number[] {
    return points.slice(1).map((b, k) => this.#router.wayBetween(points[k]!, b))
  }

  /** What a part of a path costs now. */
  costOf(points: number[]): number {
    return this.#waysOf(points).reduce((sum, way) => sum + this.#cost[way]!, 0)
  }

  /** Compares a part of a path with the map again, now that its ways are known to follow each other. */
  checkAlong(points: number[]): void {
    this.#compare(this.#waysOf(points))
  }

  /** Where a part of a path goes through a lock or under a bridge. */
  passagesOn(points: number[]): [number, number][] {
    return this.#waysOf(points).flatMap((way) => {
      const { x, y } = this.#middle(way)
      return this.#bridges.has(way) || this.#passages.lockAt(x, y) ? [this.#grid.placeAt(x, y)] : []
    })
  }

  /** What a route passes: its parts on the network, and its lines over open water. */
  passed(onNet: number[][], lines: [number, number][][]): Passed {
    const bridges = new Set<Bridge>()
    const locks: { name: string | null; at: P }[] = []
    const closedLocks = new Set<ClosedLock>()
    let [canals, narrow] = [0, 0]
    for (const points of onNet) {
      for (const way of this.#waysOf(points)) {
        const w = this.net.ways[way]!
        const at = this.#middle(way)
        // a fairway through open water is none
        if (!w.fairway || !this.#isWater(this.#cellOf(at))) canals += w.length
        if (this.#narrow.has(way)) narrow += w.length
        for (const b of this.#bridges.get(way) ?? []) bridges.add(b)
        const shut = this.#closedLocks.get(way)
        if (shut) closedLocks.add(shut)
        const lock = this.#passages.lockAt(at.x, at.y)
        if (!lock || lock.open) continue
        const same = locks.find((l) => (l.name !== null && l.name === lock.name) || apart(l.at, at) * this.#grid.cellM < SAME_LOCK_M)
        if (same) {
          same.name ??= lock.name
          same.at = at
        } else locks.push({ name: lock.name, at })
      }
    }
    for (const line of lines) {
      for (let k = 1; k < line.length; k++) {
        const [p, q] = [this.#grid.positionOf(...line[k - 1]!), this.#grid.positionOf(...line[k]!)]
        const parts = Math.max(1, Math.ceil(apart(p, q) * 3))
        for (let i = 0; i <= parts; i++) {
          const b = this.#doors.get(this.#cellOf({ x: p.x + ((q.x - p.x) * i) / parts, y: p.y + ((q.y - p.y) * i) / parts }))
          if (b) bridges.add(b)
        }
      }
    }
    // several spans of one name are one bridge, and those of a road's carriageways ("(b)"), as on the way (registers/merge.ts)
    const named = new Map<string, Bridge>()
    for (const b of bridges) {
      if (!b.name || !b.details.register) {
        named.set(b.name ?? `${middleOf(b.points).x}`, b)
        continue
      }
      const key = `${plainName(b.name)}/${b.details.opens}`
      const other = named.get(key)
      // the lower one counts, under the name without brackets
      const lower = other && (other.details.clearance ?? Infinity) < (b.details.clearance ?? Infinity) ? other : b
      named.set(key, { ...lower, closure: b.closure ?? other?.closure ?? null, name: other?.name && other.name.length < b.name.length ? other.name : b.name })
    }
    // its low spans right beside the one that opens do not close it (Schellingwouderbrug)
    const opening = [...named.values()].filter((b) => b.verdict === 'mustOpen')
    const same = (a: Bridge, b: Bridge) => (a.name !== null && a.name === b.name) || (!!a.details.register && !!b.details.register && keyOf(a.details.register) === keyOf(b.details.register))
    const met = [...named.values()].filter((b) => b.verdict !== 'tooLow' || !opening.some((o) => same(o, b)))
    const place = ({ x, y }: P) => this.#grid.placeAt(x, y)
    return {
      canals,
      narrow,
      locks: locks.map(({ name }) => ({ name })),
      bridges: met.map((b) => ({ name: b.name, verdict: b.verdict, clearance: b.details.clearance, closure: b.closure ?? null, at: place(middleOf(b.points)) })),
      closedLocks: [...closedLocks].map(({ name, closure, at }) => ({ name, closure, at: place(middleOf(at)) })),
    }
  }
}
