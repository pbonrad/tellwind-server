import { distances, nearestOn, perDegree } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import { betweenMarks, linked, namedLegs, numberedLegs, wingsOf, type Between, type NamedLeg } from '../seamap/between.ts'
import { breakwatersIn } from '../seamap/breakwaters.ts'
import { alternatesIn, cardinalsIn, gatesIn, isolatedIn, lateralsIn, oppositeOf, wideFairwaysIn, type Cardinal, type Channel, type Lateral, tracksIn } from '../seamap/channels.ts'
import { decodeTile, type RockDetails } from '../seamap/features.ts'
import { landEdgesIn, landIn } from '../seamap/land.ts'
import { ROCK_SPARE_M } from '../seamap/on-the-way.ts'
import { areasAt, openAtTimes, passableIn, restrictedIn } from '../seamap/restricted.ts'
import { sportBuoysIn, sportRowsIn, type SportRows } from '../seamap/sport.ts'
import { structuresIn } from '../seamap/structures.ts'
import { SEAMAP_ZOOM, tilesAlong } from '../seamap/tiles.ts'
import type { GetSeamap } from '../seascape/along.ts'
import { UNKNOWN } from '../seascape/tiles.ts'
import { Bars } from './bars.ts'
import type { Canals } from './canals.ts'
import { Fairways, type WideLeg } from './fairways.ts'
import { closed as shut } from './grid.ts'
import { Lanes } from './lanes.ts'
import type { Road, Row } from './network.ts'
import type { Router } from './router.ts'
import { Reasons } from './reasons.ts'
import { AHEAD_M, BESIDE_CHANNEL_M, CARDINAL_FACTOR, CARDINAL_ROUND, CARDINAL_SIDE_M, CHANNEL_HALF_M, MARK_ROW, MARK_SIDE, NAMED_GAP_M, ODD_MARK, MIDDLE, MOST_AREA_TILES, type OVER_BAR, ROOM_M, STRUCTURE_M, THIN_LAND, type Costs } from './rules.ts'
import { insideShoals } from './shoals.ts'
import type { Behind } from './sides.ts'

/** What the lines found so far do that a later one better does not (steps.ts), on top of what the map shows. */
export interface Avoid {
  /** Traffic separation schemes to go round. */
  schemes: readonly number[]
  /** Neighbours in rows of marks that are dear to cross: the line found without would weave through them. */
  woven: readonly [Lateral, Lateral][]
  /** Rows to go round, though crossed only once. */
  round: readonly [Lateral, Lateral][]
  /** Single marks not to pass behind (sides.ts). */
  behind: readonly Behind[]
  /** Cells right outside of a mapped fairway a line better does not leave (`Fairways.leftBy`). */
  edges: readonly number[]
  /** What bars cost outside of the marks (null: nothing). */
  overBar: (typeof OVER_BAR)[number] | null
}
const NOTHING: Avoid = { schemes: [], woven: [], round: [], behind: [], edges: [], overBar: null }

interface Rock {
  /** In cells. */
  x: number
  y: number
}

/**
 * What the Seamap tiles along the lines looked at so far show, on the router's grid: rocks, land, marks, structures and areas
 * with entry prohibited close cells or make them dearer; breakwaters are the router's `walls`; marked channels open them where the depths show no way.
 * `look` reads more tiles, `block` puts everything known on the grid.
 */
export class Obstacles {
  readonly #router: Router
  readonly #opts: { seamap?: GetSeamap | undefined; draft: number; signal?: AbortSignal | undefined }
  readonly #canals: Canals | null
  /** The places asked for, as cells. */
  readonly #asked: readonly number[]
  readonly #seen = new Set<string>()
  readonly #rocks = new Map<string, Rock>()
  readonly #land = new Set<number>()
  /** Edges of land whose other side lies in a tile not read yet. */
  #edges: [[number, number], [number, number]][] = []
  /** Cells in areas with entry prohibited, and with it restricted (the router's `slow`), but for those open at times (firing ranges). */
  readonly closed = new Set<number>()
  /** Which prohibited areas each of those cells lies in. */
  readonly #closedBy = new Map<number, (number | null)[]>()
  readonly limited = new Set<number>()
  /** Those of them in swimming areas and marine farms only: no matter in a marked channel or a fairway. */
  readonly #passable = new Set<number>()
  /** The last resort: through a prohibited area rather than no way at all ("On the way" says so). */
  through = false
  readonly cardinals = new Map<string, Cardinal>()
  readonly piles = new Map<string, [number, number]>()
  readonly #structures = new Map<string, Rock>()
  readonly laterals = new Map<string, Lateral>()
  /** Those where channels part, as marks of the other side. */
  readonly #junctions = new Map<string, Lateral>()
  /** Every tile read, for the channels: their marks may lie in several. */
  readonly read: Tile[] = []
  /** What a later line is to keep off; replaced, never changed. */
  avoid: Avoid = NOTHING
  /** Why each cell is dearer or cheaper. */
  readonly #reasons: Reasons
  /** The recommended tracks on the map. */
  tracks: [[number, number], [number, number]][] = []
  #onTracks: { of: number; cells: Set<number> } | null = null
  /** Replaced, never changed, once the tiles show others. */
  channels: Channel[] = []
  #ahead: { channels: Channel[]; cells: Set<number> } | null = null
  /** From gate to gate, where marks stand too far apart for a channel, and between those that stand by turns. */
  #gates: (ReturnType<typeof gatesIn>[number] & { byTurns?: boolean; tri?: boolean; edge?: [Lateral, Lateral] })[] = []
  /** The wide ones, too wide for a channel. */
  readonly fairways: Fairways
  /** Those of the whole area are known from the start. */
  readonly #allFairways: boolean
  /** Tiles were out of reach: rocks are not known. */
  failed = false
  #areaTiles = 0
  /** Buoys for pleasure craft beside a fairway, kept as clear of as piles, and passed on the fairway's side. */
  readonly sport = new Map<string, ReturnType<typeof sportBuoysIn>[number]>()
  #rowsKnown: SportRows | null = null
  /** The bars before inlets. */
  readonly bars: Bars
  /** The cells inside the marks around a shoal. */
  readonly #shoals: Set<number>

  /** `marks`: the cardinal marks of the whole area; `fairways`: its wide fairways, null: only those in the tiles read; `inFairways`: the cells of those mapped as areas. */
  constructor(router: Router, opts: { seamap?: GetSeamap | undefined; draft: number; signal?: AbortSignal | undefined }, asked: readonly number[], canals: Canals | null, marks: Cardinal[], fairways: WideLeg[] | null, inFairways: Set<number>) {
    this.#router = router
    this.#opts = opts
    this.#asked = asked
    this.#canals = canals
    this.#shoals = insideShoals(router.grid, marks)
    this.#reasons = new Reasons(router.cells)
    this.fairways = new Fairways(router, opts.draft, inFairways)
    this.bars = new Bars(router.grid, opts.draft, this.fairways)
    this.#allFairways = fairways !== null
    if (fairways) {
      this.fairways.set(fairways)
      this.fairways.between([])
    }
  }

  /** Whether a mark is one of a pair in a row of gates. */
  inGate({ place }: Lateral): boolean {
    return this.#gates.some(({ a, b, half, byTurns, tri }) => !byTurns && !tri && [a, b].some((gate) => distances([gate, place])[1]! <= half + MARK_SIDE.beside))
  }

  /** How many marks and structures are known. */
  get marks(): number {
    return this.cardinals.size + this.laterals.size + this.#structures.size + this.piles.size + this.sport.size
  }

  /** What the canals cost, with what is closed now. */
  price(costs: Costs): void {
    if (!this.#canals) return
    const { blocked, channel } = this.#router
    const around = this.#around()
    // over water the grid shows, as closed as the grid; elsewhere its cells are too large to say more than "prohibited"
    this.#canals.price(costs, (cell, water) => (water && blocked[cell] && !channel[cell] && !this.#land.has(cell)) || (this.closed.has(cell) && !this.through && !around.has(cell)))
  }

  /** Everything known on the grid: closed as far as `radius` (m) round rocks, dearer beside marks; and what the canals cost with it. */
  block(radius: number, ends: [number, number], costs: Costs): void {
    const { grid, blocked, marked, channel } = this.#router
    const { width, height, cellM } = grid
    const reasons = this.#reasons
    blocked.fill(0)
    for (const i of this.#land) blocked[i] = 1
    for (const [i, c, m] of this.#shut) [channel[i], marked[i]] = [c, m]
    this.#shut = []
    reasons.clear()
    for (const i of this.limited) if (!this.#passable.has(i) || !(marked[i] || channel[i] || this.fairways.maps(i))) reasons.add(i, 'restricted')
    const around = this.#around()
    for (const i of this.closed) {
      if (this.through || around.has(i)) reasons.add(i, 'restricted')
      else {
        blocked[i] = 1
        // marks beside it open none (off Amsterdam Centraal); kept for the last resort, which goes through
        if (channel[i] || marked[i]) this.#shut.push([i, channel[i]!, marked[i]!])
        channel[i] = marked[i] = 0
      }
    }
    const reach = radius / cellM + 0.5
    for (const { x, y } of radius ? this.#rocks.values() : []) {
      for (let cy = Math.max(0, Math.floor(y - reach)); cy <= Math.min(height - 1, y + reach); cy++) {
        for (let cx = Math.max(0, Math.floor(x - reach)); cx <= Math.min(width - 1, x + reach); cx++) {
          if (Math.hypot(cx + 0.5 - x, cy + 0.5 - y) < reach) blocked[cy * width + cx] = 1
        }
      }
    }
    // close round a cardinal mark, and further the quarter on its dangerous side
    const wide = radius * CARDINAL_FACTOR
    // but not where a marked channel leads past it
    const ahead = this.#cellsAhead()
    const open = (cell: number) => ahead.has(cell)
    this.#avoidMarks(open)
    for (const cell of this.#router.walls.cells) if (!marked[cell] && !this.fairways.maps(cell)) reasons.add(cell, 'besideWall')
    if (this.avoid.overBar) for (const { cell, on } of this.bars.outside()) if (!marked[cell]) reasons.add(cell, on ? 'bar' : 'nearBar')
    this.fairways.note(reasons)
    reasons.settle(this.#router.slow, this.avoid.overBar)
    for (const { safe, place } of radius ? this.cardinals.values() : []) {
      const at = grid.positionOf(place[0], place[1])
      const r = wide / cellM
      for (let cy = Math.max(0, Math.floor(at.y - r)); cy <= Math.min(height - 1, at.y + r); cy++) {
        for (let cx = Math.max(0, Math.floor(at.x - r)); cx <= Math.min(width - 1, at.x + r); cx++) {
          const [dx, dy] = [cx + 0.5 - at.x, cy + 0.5 - at.y]
          const across = safe === 'north' || safe === 'south' ? dx : dy
          const danger = safe === 'north' ? dy : safe === 'south' ? -dy : safe === 'east' ? -dx : dx
          const cell = cy * width + cx
          const off = Math.hypot(dx, dy)
          if ((off >= r * (CARDINAL_ROUND.factor / CARDINAL_FACTOR) && (danger <= 0 || danger < Math.abs(across) || off >= r)) || (off * cellM >= CARDINAL_ROUND.channel && open(cell))) continue
          blocked[cell] = 1
        }
      }
    }
    this.#router.schemes?.block(blocked, this.avoid.schemes)
    for (const i of ends) if (i < blocked.length) blocked[i] = 0
    this.price(costs)
  }

  /** The cells straight on from the ends of the channels (`AHEAD_M`): worked out once for the same channels, as every cell near a mark asks. */
  #cellsAhead(): Set<number> {
    if (this.#ahead?.channels === this.channels) return this.#ahead.cells
    const { grid } = this.#router
    const { width, height, cellM } = grid
    const cells = new Set<number>()
    for (const { line, half, ends } of this.channels) {
      for (const { from: a, to: b, half: side } of ends ?? [{ from: line[1]!, to: line[0]!, half: half[0]! }, { from: line.at(-2)!, to: line.at(-1)!, half: half.at(-1)! }]) {
        const f = AHEAD_M / (distances([a, b])[1]! || 1)
        const end: [number, number] = [b[0] + (b[0] - a[0]) * f, b[1] + (b[1] - a[1]) * f]
        const reach = Math.max(side, 1.25 * cellM)
        const [p, q] = [grid.positionOf(...b), grid.positionOf(...end)]
        // with room to spare: a cell's size changes with the latitude
        const more = (reach / cellM) * 1.25 + 2
        for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
            const cell = y * width + x
            if (nearestOn(b, end, grid.placeOf(cell)).off <= reach) cells.add(cell)
          }
        }
      }
    }
    this.#ahead = { channels: this.channels, cells }
    return cells
  }

  /** Cells between marks in prohibited areas: closed all the same (`block`), with what they were as a channel. */
  #shut: [cell: number, channel: number, marked: number][] = []

  /** The pieces of fairway known by their marks. */
  #ways: (Omit<NamedLeg, 'of'> & { of?: string })[] = []

  #network: { roads: Road[]; rows: Row[]; wings: Row[] } = { roads: [], rows: [], wings: [] }

  /** The fairways as roads, the rows of marks along them, and what lies behind their pairs (network.ts). */
  get network() {
    return this.#network
  }

  #networkOf(marks: Lateral[], legs: Between[], named: NamedLeg[]): { roads: Road[]; rows: Row[]; wings: Row[] } {
    const all = linked(legs, Infinity)
    const roads: Road[] = all.map(({ line, half }) => ({ line, half }))
    for (const l of named) {
      const last = roads.at(-1), end = last?.line.at(-1)
      if (last && end![0] === l.a[0] && end![1] === l.a[1]) {
        last.line.push(l.b)
        last.half.push(l.half)
      } else roads.push({ line: [l.a, l.b], half: [l.half] })
    }
    for (const l of numberedLegs(marks, landIn(this.read))) roads.push({ line: [l.a, l.b], half: [l.half] })
    return { roads, rows: all.flatMap((c) => c.edges.map(([a, b]): Row => [a.place, b.place])), wings: wingsOf(marks) }
  }

  /** The fairways followed from mark to mark, each as one line. */
  get chains(): { line: [number, number][]; half: number; of?: string }[] {
    const out: { line: [number, number][]; half: number; of?: string }[] = []
    for (const w of this.#ways) {
      if (!w.of) continue
      const last = out.at(-1), end = last?.line.at(-1)
      if (last && last.of === w.of && end![0] === w.a[0] && end![1] === w.a[1]) { last.line.push(w.b); last.half = Math.max(last.half, w.half) }
      else out.push({ line: [w.a, w.b], half: w.half, of: w.of })
    }
    return [...out, ...this.channels.map((c) => ({ line: c.line, half: Math.max(...c.half) }))]
  }

  /** How much of a line outside of every road is too shallow (m): between the marks they count more than the chart's depth. */
  shallowOffRoads(line: [number, number][], shallow: (p: [number, number]) => boolean): number {
    const legs = this.#network.roads.flatMap((r) => r.half.map((half, k) => ({ a: r.line[k]!, b: r.line[k + 1]!, half })))
    let sum = 0
    line.slice(1).forEach((b, k) => {
      const a = line[k]!, m = distances([a, b])[1]!, n = Math.max(1, Math.ceil(m / 30))
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number]
        if (shallow(p) && !legs.some((l) => nearestOn(l.a, l.b, p).off <= l.half + 30)) sum += m / n
      }
    })
    return sum
  }

  /** How much of a line lies in them (m). */
  inFairwaysM(line: [number, number][]): number {
    const step = 40
    const boxes = this.#ways.map((w) => ({ ...w, far: w.half + 20 }))
    let sum = 0
    line.slice(1).forEach((b, k) => {
      const a = line[k]!, m = distances([a, b])[1]!, n = Math.max(1, Math.ceil(m / step))
      const near = boxes.filter((w) => {
        const [latM, lonM] = perDegree(w.a[1])
        return Math.min(a[0], b[0]) <= Math.max(w.a[0], w.b[0]) + w.far / lonM && Math.max(a[0], b[0]) >= Math.min(w.a[0], w.b[0]) - w.far / lonM
          && Math.min(a[1], b[1]) <= Math.max(w.a[1], w.b[1]) + w.far / latM && Math.max(a[1], b[1]) >= Math.min(w.a[1], w.b[1]) - w.far / latM
      })
      for (let i = 0; near.length && i < n; i++) {
        const t = (i + 0.5) / n, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number]
        if (near.some((w) => nearestOn(w.a, w.b, p).off <= w.far)) sum += m / n
      }
    })
    return sum
  }

  /** Opens the cells between the marks, on the legs where the depths are coarse and show no way for this draft. */
  #open(): void {
    const { grid, channel, beside, marked } = this.#router
    const { width, height, cellM } = grid
    channel.fill(0)
    beside.fill(0)
    marked.fill(0)
    this.#shut = []
    const inside = new Uint8Array(beside.length)
    const { walls } = this.#router
    /** Nor is water behind the two marks of a colour beside it. */
    const behindMarks = (x: number, y: number, a: [number, number], b: [number, number], t: number, edge: [Lateral, Lateral] | undefined) => {
      if (!edge) return false
      const [p, q, r] = [grid.positionOf(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), grid.positionOf(...edge[0].place), grid.positionOf(...edge[1].place)]
      const side = (u: { x: number; y: number }) => (r.x - q.x) * (u.y - q.y) - (r.y - q.y) * (u.x - q.x)
      return side(p) * side({ x: x + 0.5, y: y + 0.5 }) < 0
    }
    /** Water behind a breakwater is none of the fairway in front of it (La Rochelle). */
    const behindWall = (x: number, y: number, a: [number, number], b: [number, number], t: number) => {
      if (!walls.count) return false
      const p = grid.positionOf(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
      return walls.crossed(x + 0.5, y + 0.5, p.x, p.y)
    }
    const land = landIn(this.read)
    /** Whether the land lies at a cell or between it and the fairway's middle: islands in a wide fairway (Haugesund). */
    const ashore = (i: number, a: [number, number], b: [number, number], t: number) => {
      const from = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number], to = grid.placeOf(i)
      const n = Math.max(1, Math.ceil(distances([from, to])[1]! / 20))
      for (let k = n; k > 0; k--) if (land(from[0] + ((to[0] - from[0]) * k) / n, from[1] + ((to[1] - from[1]) * k) / n)) return true
      return false
    }
    for (const { line, half, sides } of this.channels) {
      half.forEach((side, k) => {
        const [a, b] = [line[k]!, line[k + 1]!]
        // three quarters of a cell: a way without gaps, however narrow the channel
        const reach = Math.max(side, 0.75 * cellM)
        const [p, q] = [grid.positionOf(a[0], a[1]), grid.positionOf(b[0], b[1])]
        const more = Math.max(reach, BESIDE_CHANNEL_M) / cellM + 1
        const cells: number[] = []
        for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
            const i = y * width + x
            const { off, t } = nearestOn(a, b, grid.placeOf(i))
            if (off <= reach) {
              if (behindWall(x, y, a, b, t) || (off > 0.75 * cellM && (behindMarks(x, y, a, b, t, sides?.[k]) || ashore(i, a, b, t)))) continue
              cells.push(i)
              inside[i] = 1
              if (off <= Math.max(side * MIDDLE, 0.75 * cellM)) marked[i] = 1
            } else if (off <= BESIDE_CHANNEL_M && grid.coarse[i]) beside[i] = 1
          }
        }
        if (cells.some((i) => grid.coarse[i] && this.#router.needsChannel(i))) for (const i of cells) if (grid.coarse[i] || !this.#router.needsChannel(i)) channel[i] = 1
      })
    }
    for (const { a, b, half, byTurns, edge, ...g } of this.#gates) {
      const shy = 'of' in g && distances([a, b])[1]! > NAMED_GAP_M
      const reach = Math.max(half * MIDDLE, 0.75 * cellM)
      const [p, q] = [grid.positionOf(a[0], a[1]), grid.positionOf(b[0], b[1])]
      const more = reach / cellM + 1
      for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
          const cell = y * width + x
          // where a fine survey shows enough water, marks that stand by turns are no reason to leave the straight line (Markermeer)
          if (byTurns && !grid.coarse[cell]) continue
          if (shy && this.#router.needsChannel(cell)) continue
          // a fairway known by its marks counts more than the depths, but in open water it draws no line to it (the Vrouwezand, 2027-01-02); between shallows it does (the lagoon of Venice)
          if (g.tri && this.#router.open(cell)) continue
          const n = nearestOn(a, b, grid.placeOf(cell))
          if (n.off <= reach && !behindWall(x, y, a, b, n.t) && (n.off <= 0.75 * cellM || (!behindMarks(x, y, a, b, n.t, edge) && !ashore(cell, a, b, n.t)))) marked[cell] = 1
        }
      }
    }
    this.#router.lanes?.mark(marked)
    this.#router.markedAnew()
    // one channel's inside may lie beside another
    for (let i = 0; i < inside.length; i++) if (inside[i]) beside[i] = 0
  }

  /** The cells of the prohibited areas the places asked for lie in: a way out of them, or into them, is always open. Not of others beside them (Helgoland, 2026-12-25: the harbour's touches the reserve round the island). */
  #around(): Set<number> {
    const { width } = this.#router.grid
    const found = new Set<number>()
    const stack = this.#asked.filter((i) => this.closed.has(i))
    const theirs = new Set(stack.flatMap((i) => this.#closedBy.get(i)!))
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
      if (found.has(i) || !this.#closedBy.get(i)?.every((id) => theirs.has(id))) continue
      found.add(i)
      stack.push(i - 1, i + 1, i - width, i + width)
    }
    return found
  }

  /** The cells of the recommended tracks on the map: they lead close past marks on purpose (in to Esbjerg, between a red and a cardinal one 285 m apart; owner, 2027-01-01). */
  #cellsOnTracks(): Set<number> {
    if (this.#onTracks?.of === this.tracks.length) return this.#onTracks.cells
    const { grid } = this.#router
    const { width, height, cellM } = grid
    const cells = new Set<number>()
    const r = MARK_SIDE.track / cellM
    for (const [a, b] of this.tracks) {
      const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
      for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - r)); y <= Math.min(height - 1, Math.max(p.y, q.y) + r); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - r)); x <= Math.min(width - 1, Math.max(p.x, q.x) + r); x++) {
          if (nearestOn(a, b, grid.placeOf(y * width + x)).off <= MARK_SIDE.track) cells.add(y * width + x)
        }
      }
    }
    this.#onTracks = { of: this.tracks.length, cells }
    return cells
  }

  /** Inside the marks around a shoal, and in the quarter on a cardinal mark's dangerous side, out to `CARDINAL_SIDE_M` or land, it is dearer; where another mark is nearer, that one counts. Close to any mark a little on every side. */
  #avoidMarks(open: (cell: number) => boolean): void {
    const { grid, marked } = this.#router
    const reasons = this.#reasons
    const { width, height, cellM } = grid
    const large = STRUCTURE_M / cellM
    for (const s of this.#structures.values()) {
      for (let y = Math.max(0, Math.floor(s.y - large)); y <= Math.min(height - 1, s.y + large); y++) {
        for (let x = Math.max(0, Math.floor(s.x - large)); x <= Math.min(width - 1, s.x + large); x++) {
          if (!marked[y * width + x] && Math.hypot(x + 0.5 - s.x, y + 0.5 - s.y) < large) reasons.add(y * width + x, 'structure')
        }
      }
    }
    for (const cell of this.#shoals) if (!marked[cell] && !open(cell)) reasons.add(cell, 'shoal')
    const far = CARDINAL_SIDE_M / cellM
    const marks = [...this.cardinals.values()].map(({ safe, place }) => ({ safe, ...grid.positionOf(place[0], place[1]) }))
    // y grows to the south
    const danger = { north: Math.PI / 2, east: Math.PI, south: -Math.PI / 2, west: 0 }
    const rays = Math.ceil(far * Math.PI)
    const laterals = [...this.laterals.values()]
    const near = [...marks.map((m) => ({ ...m, room: ROOM_M.cardinal / cellM })), ...laterals.map((l) => ({ ...grid.positionOf(...l.place), room: (oppositeOf(l, laterals) ? ROOM_M.lateral : ROOM_M.fairway) / cellM }))]
    const beside = ROOM_M.lateral / cellM
    const onTrack = this.#cellsOnTracks()
    for (const { room, ...m } of near) {
      for (let y = Math.max(0, Math.floor(m.y - room)); y <= Math.min(height - 1, m.y + room); y++) {
        for (let x = Math.max(0, Math.floor(m.x - room)); x <= Math.min(width - 1, m.x + room); x++) {
          const cell = y * width + x
          const off = Math.hypot(x + 0.5 - m.x, y + 0.5 - m.y)
          if (off < (this.fairways.guides(cell) ? Math.min(room, beside) : room) && !marked[cell] && !open(cell) && !onTrack.has(cell)) reasons.add(cell, 'closeToMark')
        }
      }
    }
    for (const [[a, b], why] of [...this.avoid.round.map((r) => [r, 'acrossRow'] as const), ...this.avoid.woven.map((r) => [r, 'inRow'] as const)]) {
      const [p, q] = [grid.positionOf(...a.place), grid.positionOf(...b.place)]
      const parts = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) * 3)
      let last: { x: number; y: number } | null = null
      for (let k = 0; k <= parts; k++) {
        const [x, y] = [Math.floor(p.x + ((q.x - p.x) * k) / parts), Math.floor(p.y + ((q.y - p.y) * k) / parts)]
        if (x < 0 || y < 0 || x >= width || y >= height) continue
        // without gaps: no step leads through between two of its cells that meet at a corner
        for (const cell of last && last.x !== x && last.y !== y ? [y * width + x, last.y * width + x] : [y * width + x]) {
          if (why === 'acrossRow' || (!marked[cell] && !open(cell))) reasons.add(cell, why)
        }
        last = { x, y }
      }
    }
    for (const { mark, away, width: fairway, odd } of this.avoid.behind) {
      const at = grid.positionOf(...mark.place)
      // behind one found by the marks around it all of that side, or the line only slips past nearer to it (D 1 off Norderney)
      const turns = odd ? [-1, -0.5, 0, 0.5, 1].map((k) => (k * ODD_MARK.fan * Math.PI) / 180) : [0]
      for (const turn of turns) {
        const [dx, dy] = [away[0] * Math.cos(turn) - away[1] * Math.sin(turn), away[0] * Math.sin(turn) + away[1] * Math.cos(turn)]
        let last: { x: number; y: number } | null = null
        for (let off = 0; off <= (fairway * MARK_SIDE.wider) / cellM; off += 0.3) {
          const [x, y] = [Math.floor(at.x + dx * off), Math.floor(at.y - dy * off)]
          const cell = y * width + x
          // up to land, or another channel beside
          if (x < 0 || y < 0 || x >= width || y >= height || this.#land.has(cell) || (!odd && off > 1.5 && marked[cell])) break
          for (const c of last && last.x !== x && last.y !== y ? [cell, last.y * width + x] : [cell]) reasons.add(c, 'behindMark')
          last = { x, y }
        }
      }
    }
    for (const cell of this.avoid.edges) if (!marked[cell] && !open(cell)) reasons.add(cell, 'edge')
    for (const m of marks) {
      const others = marks.filter((o) => o !== m && Math.hypot(o.x - m.x, o.y - m.y) < 2 * far)
      for (let k = 0; k <= rays; k++) {
        const angle = danger[m.safe] + ((k / rays - 0.5) * Math.PI) / 2
        for (let off = 0.5; off <= far; off += 0.5) {
          const [x, y] = [m.x + Math.cos(angle) * off, m.y + Math.sin(angle) * off]
          if (x < 0 || y < 0 || x >= width || y >= height) break
          const cell = Math.floor(y) * width + Math.floor(x)
          if (this.#land.has(cell)) break
          // what it warns of lies before the fairway beside it, not in it (off Helsinki, Den Helder)
          if (marked[cell] || this.fairways.guides(cell) || others.some((o) => Math.hypot(o.x - x, o.y - y) < off) || open(cell)) continue
          reasons.add(cell, 'dangerSide')
        }
      }
    }
  }

  /** Neighbours in a row of marks of one colour (`MARK_ROW`): each is one of the two nearest to the other. Two that both have one of the other colour across are a channel's; a row goes on up to its first one (off Kornwerderzand, 2026-12-27: behind BO 1).
   * A mark where channels part ends the rows of both colours; those of a harbour's entrance belong to none (off Stavoren, 2026-12-28). */
  #rows(): [Lateral, Lateral][] {
    const all = [...this.laterals.values()].filter((l) => l.at !== 'harbour')
    const paired = all.map((l) => oppositeOf(l, all) !== null)
    const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
    const next = all.map((l) => all.flatMap((o, k) => (o !== l && o.side === l.side && apart(o, l) <= MARK_ROW.apart ? [{ k, off: apart(o, l) }] : [])).sort((a, b) => a.off - b.off).slice(0, 2).map(({ k }) => k))
    const pairs = all.flatMap((l, i) => next[i]!.filter((k) => k > i && next[k]!.includes(i) && !(paired[i] && paired[k])).map((k): [Lateral, Lateral] => [l, all[k]!]))
    const known = new Map<Lateral, number>()
    for (const l of pairs.flat()) known.set(l, (known.get(l) ?? 0) + 1)
    for (const [key, l] of this.laterals) {
      if (l.at !== 'junction') continue
      const others = all.filter((o) => o.side !== l.side && apart(o, l) <= MARK_ROW.close)
      if (!others.length) continue
      const nearest = others.reduce((a, b) => (apart(b, l) < apart(a, l) ? b : a))
      if (known.get(nearest) !== 1) continue
      if (!this.#junctions.has(key)) this.#junctions.set(key, { ...l, side: nearest.side })
      pairs.push([nearest, this.#junctions.get(key)!])
    }
    return pairs
  }

  /** The rows of marks a line crosses out and back within `MARK_ROW.hop`, but for those `known`. */
  wovenBy(line: [number, number][], known: readonly [Lateral, Lateral][] = []): [Lateral, Lateral][] {
    const { pairs, crossings, whole } = this.#crossings(line)
    const hops = (row: Lateral) => {
      const there = (crossings.get(row) ?? []).sort((x, y) => x - y)
      return there.some((x, k) => k > 0 && x - there[k - 1]! <= MARK_ROW.hop)
    }
    return pairs.filter(([a, b]) => hops(whole(a)) && !known.some(([c, d]) => c === a && d === b))
  }

  /** The rows of marks a line crosses, each whole. */
  rowsAcross(line: [number, number][]): [Lateral, Lateral][][] {
    const { pairs, crossings, whole } = this.#crossings(line)
    return [...crossings.keys()].map((row) => pairs.filter(([a]) => whole(a) === row))
  }

  /** The rows, and where a line crosses each (m from its start). */
  #crossings(line: [number, number][]) {
    const { grid } = this.#router
    const pairs = this.#rows()
    const row = new Map<Lateral, Lateral>()
    const whole = (l: Lateral): Lateral => (row.has(l) ? whole(row.get(l)!) : l)
    for (const [a, b] of pairs) if (whole(a) !== whole(b)) row.set(whole(a), whole(b))
    const at = line.map((p) => grid.positionOf(...p))
    type At = { x: number; y: number }
    const side = (p: At, q: At, r: At) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
    const along = distances(line)
    /** Where the line crosses each row (m from its start). */
    const crossings = new Map<Lateral, number[]>()
    for (const [a, b] of pairs) {
      const [p, q] = [grid.positionOf(...a.place), grid.positionOf(...b.place)]
      at.slice(1).forEach((d, i) => {
        const c = at[i]!
        const [before, after] = [side(p, q, c), side(p, q, d)]
        if (before * after >= 0 || side(c, d, p) * side(c, d, q) >= 0) return
        const here = along[i]! + (along[i + 1]! - along[i]!) * (before / (before - after))
        crossings.set(whole(a), [...(crossings.get(whole(a)) ?? []), here])
      })
    }
    return { pairs, crossings, whole }
  }

  /** Reads the tiles along a line that were not read yet. */
  async look(line: [number, number][], buffer: number): Promise<void> {
    await this.#lookAt(tilesAlong(line, buffer))
  }

  async #lookAt(ids: { x: number; y: number }[]): Promise<void> {
    const wanted = ids.filter((t) => !this.#seen.has(`${t.x}/${t.y}`))
    if (!this.#opts.seamap || this.failed || !wanted.length) return
    let tiles: Tile[]
    try {
      tiles = await this.#opts.seamap(wanted, this.#opts.signal)
    } catch (err) {
      if (this.#opts.signal?.aborted) throw err
      // out of reach: the line stands, and it is said that rocks were not checked
      this.failed = true
      return
    }
    this.#canals?.read(tiles)
    const { grid } = this.#router
    const areas = new Map<string, { x: number; y: number }>()
    for (const t of tiles) {
      this.#seen.add(`${t.x}/${t.y}`)
      if (!t.data) continue
      for (const c of decodeTile(t.data, t.x, t.y)) {
        const { type, coordinates } = c.geometry as { type?: string; coordinates?: unknown }
        if (c.kind !== 'rock' || type !== 'Point') continue
        const { depth } = c.details as RockDetails
        if (depth !== null && depth >= this.#opts.draft + ROCK_SPARE_M) continue
        const [lon, lat] = coordinates as [number, number]
        const at = grid.positionOf(lon, lat)
        this.#rocks.set(`${lon.toFixed(5)},${lat.toFixed(5)}`, at)
      }
      // a danger nobody mapped by itself, as most in Norway and Sweden (owner, 2026-12-28)
      for (const place of isolatedIn([t])) this.#rocks.set(place.map((v) => v.toFixed(5)).join(), grid.positionOf(...place))
      for (const s of sportBuoysIn([t], SEAMAP_ZOOM)) this.sport.set(s.place.map((v) => v.toFixed(5)).join(), s)
      for (const { large, place } of structuresIn(t)) {
        const key = place.map((v) => v.toFixed(5)).join()
        if (!large) this.piles.set(key, place)
        else {
          this.#rocks.set(key, grid.positionOf(...place))
          this.#structures.set(key, grid.positionOf(...place))
        }
      }
      for (const { legs } of breakwatersIn(t)) for (const [a, b] of legs) this.#router.walls.add(grid.positionOf(...a), grid.positionOf(...b))
      this.#landOf(t)
      for (const n of this.#areasOf(t)) if (!this.#seen.has(`${n.x}/${n.y}`)) areas.set(`${n.x}/${n.y}`, n)
      this.read.push(t)
    }
    this.#thinLand(tiles)
    this.#areaTiles += areas.size
    if (areas.size && this.#areaTiles <= MOST_AREA_TILES) await this.#lookAt([...areas.values()])
    for (const l of lateralsIn(tiles)) this.laterals.set(l.place.map((v) => v.toFixed(5)).join(), l)
    for (const c of cardinalsIn(tiles)) this.cardinals.set(c.place.map((v) => v.toFixed(5)).join(), c)
    this.tracks.push(...tracksIn(tiles))
    const marks = [...this.laterals.values()], onLand = landIn(this.read)
    const legs = betweenMarks(marks, onLand), named = namedLegs(marks, onLand)
    const channels = linked(legs, CHANNEL_HALF_M)
    const wide = legs.filter((l) => l.half > CHANNEL_HALF_M)
    this.#ways = [...named.filter((l) => distances([l.a, l.b])[1]! >= NAMED_GAP_M), ...legs]
    this.#network = this.#networkOf(marks, legs, named)
    const gates = [...wide.map((l) => ({ ...l, tri: true })), ...named.map((l) => ({ ...l, tri: true })), ...gatesIn(this.read), ...alternatesIn(this.read).map((g) => ({ ...g, byTurns: true }))]
    // from these tiles: those at zoom 11 leave out some of their buoys
    const rows = this.sport.size ? sportRowsIn(this.read, SEAMAP_ZOOM) : null
    const lanes = JSON.stringify(rows) !== JSON.stringify(this.#rowsKnown)
    if (lanes) {
      this.#rowsKnown = rows
      this.#router.lanes = rows && Lanes.on(grid, rows)
    }
    if (!this.#allFairways) {
      this.fairways.set(wideFairwaysIn(this.read))
      this.fairways.between(this.channels)
    }
    if (!lanes && JSON.stringify([channels, gates]) === JSON.stringify([this.channels, this.#gates])) return
    this.channels = channels
    this.fairways.between(channels)
    this.#gates = gates
    this.#open()
  }

  /** The cells of a tile in areas with entry prohibited or restricted; returns the tiles beside it such an area goes on in. */
  #areasOf(tile: Tile): { x: number; y: number }[] {
    const found = restrictedIn(tile)
    if (!found?.areas.length) return []
    const { grid } = this.#router
    const at = areasAt([tile])
    for (const cell of this.#cellsOf(tile)) {
      const all = at(...grid.placeOf(cell))
      const area = all[0]
      if (area?.entry === 'closed') {
        this.closed.add(cell)
        this.#closedBy.set(cell, all.filter((a) => a.entry === 'closed').map((a) => a.osmId))
      } else if (area && !openAtTimes(area)) {
        this.limited.add(cell)
        if (all.every(passableIn)) this.#passable.add(cell)
      }
    }
    return found.areas.flatMap(({ box }) => [
      ...(box[0] <= 0 ? [{ x: tile.x - 1, y: tile.y }] : []),
      ...(box[1] <= 0 ? [{ x: tile.x, y: tile.y - 1 }] : []),
      ...(box[2] >= found.extent ? [{ x: tile.x + 1, y: tile.y }] : []),
      ...(box[3] >= found.extent ? [{ x: tile.x, y: tile.y + 1 }] : []),
    ])
  }

  /** The cells of a tile whose middle is land on the map. */
  #landOf(tile: Tile): void {
    const onLand = landIn([tile])
    for (const cell of this.#cellsOf(tile)) if (onLand(...this.#router.grid.placeOf(cell))) this.#land.add(cell)
  }

  /**
   * Land too narrow to close cells: its edges are walls, as a breakwater's (Cherbourg, 2026-12-25: 3.6 km of stones 15 m wide,
   * on the map as land only). Only between waters the depths show, doubtful ones too (the mole of Hohe Düne, Warnemünde): along canals and in basins quays and piers are as narrow.
   * Also the bank between such water and a canal's line, or a route left the canal over it just before the sea lock (Clachnaharry, 2027-01-02).
   */
  #thinLand(tiles: Tile[]): void {
    const { grid, walls } = this.#router
    const onLand = landIn(this.read)
    const at = (x: number, y: number) => onLand(...grid.placeAt(x, y))
    const beside = 1 / grid.cellM
    /** 2: water the depths show, 1: water of no known depth, 0: none. */
    const water = (x: number, y: number) => {
      const cell = grid.cellAt(...grid.placeAt(x, y))
      return cell < 0 || shut(grid.depth[cell]!) ? 0 : grid.depth[cell] === UNKNOWN ? 1 : 2
    }
    /** Between two such waters, or a canal's line on one side and any water on the other. */
    const between = (x: number, y: number, n: { nx: number; ny: number }, off: number) => {
      const [here, there] = [water(x - n.nx, y - n.ny), water(x + n.nx * (off + 1), y + n.ny * (off + 1))]
      if (here === 2 && there === 2) return true
      const side = this.#canals?.sideOf({ x, y }, n) ?? 0
      return side < 0 ? there > 0 : side > 0 && here > 0
    }
    const waiting: [[number, number], [number, number]][] = []
    for (const [from, to] of [...this.#edges, ...tiles.flatMap(landEdgesIn)]) {
      const [a, b] = [grid.positionOf(...from), grid.positionOf(...to)]
      const [dx, dy] = [b.x - a.x, b.y - a.y]
      const length = Math.hypot(dx, dy)
      if (!length) continue
      const parts = Math.ceil(length)
      let unknown = false
      for (let k = 0; k < parts; k++) {
        const [x, y] = [a.x + (dx * (k + 0.5)) / parts, a.y + (dy * (k + 0.5)) / parts]
        const sides = [1, -1].map((s) => ({ nx: (-dy / length) * s, ny: (dx / length) * s })).map((n) => ({ ...n, land: at(x + n.nx * beside, y + n.ny * beside) }))
        const land = sides.find((s) => s.land)
        // land on both sides: where a tile cuts it
        if (!land || sides.every((s) => s.land)) continue
        const across = [THIN_LAND / 2, THIN_LAND].map((off) => ({ off, land: at(x + land.nx * off, y + land.ny * off) }))
        const open = across.find((s) => s.land === false)
        if (open) {
          if (between(x, y, land, open.off)) walls.add({ x: a.x + (dx * k) / parts, y: a.y + (dy * k) / parts }, { x: a.x + (dx * (k + 1)) / parts, y: a.y + (dy * (k + 1)) / parts })
        } else if (across.some((s) => s.land === null)) unknown = true
      }
      if (unknown) waiting.push([from, to])
    }
    this.#edges = waiting
  }

  /** The grid's cells whose middle lies in a tile. */
  *#cellsOf(tile: Tile): Generator<number> {
    const { grid } = this.#router
    const n = 2 ** SEAMAP_ZOOM
    const a = grid.positionOf(mercatorLon(tile.x, n), mercatorLat(tile.y, n))
    const b = grid.positionOf(mercatorLon(tile.x + 1, n), mercatorLat(tile.y + 1, n))
    for (let y = Math.max(0, Math.floor(a.y)); y < Math.min(grid.height, b.y); y++) {
      for (let x = Math.max(0, Math.floor(a.x)); x < Math.min(grid.width, b.x); x++) yield y * grid.width + x
    }
  }
}
