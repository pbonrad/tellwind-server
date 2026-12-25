import { distances, nearestOn, part, perDegree, simplify } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import { cardinalsIn, channelsIn, gatesIn, lateralsIn, oppositeOf, type Cardinal, type Channel, type Lateral } from '../seamap/channels.ts'
import type { RegisterObject } from '../registers/register.ts'
import { decodeTile, type RockDetails } from '../seamap/features.ts'
import { landIn } from '../seamap/land.ts'
import { openAtTimes, restrictedAt, restrictedIn } from '../seamap/restricted.ts'
import { structuresIn } from '../seamap/structures.ts'
import { SEAMAP_ZOOM, tilesAlong } from '../seamap/tiles.ts'
import { ROCK_SPARE_M } from '../seamap/on-the-way.ts'
import type { GetSeamap } from '../seascape/along.ts'
import type { SeascapeTiles } from '../seascape/tiles.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import { Canals, type Passed } from './canals.ts'
import { areaAround, depthGrid, type Area, type Grid } from './grid.ts'
import { LEAST_COST, RECOMMENDED, Router, SHORTEST, THROUGH_RED, type Costs } from './router.ts'

/**
 * Suggested routes on open water (release 0.33, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible. Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land, the wrong side of cardinal marks and areas with entry prohibited; round those with entry restricted where that is not far (a firing range, open at times, is crossed). Where the depths show no way, it follows channels marked in red and
 * green (seamap/channels.ts, owner's decision 2026-12-24). What is tight or too shallow is not said here: "On the way" does, for the line as it is.
 * Through locks, canals and under bridges it goes on over the network of canals.ts (release 0.34).
 * A suggestion to check on a chart, never for navigation: no tide, no traffic schemes.
 */
export interface SuggestedRoute {
  kind: 'recommended' | 'shortest'
  line: [number, number][]
  /** m */
  length: number
  /** Mapped rocks: how far it keeps from them (m; 0: no clear way), null: they could not be looked up. */
  clearOfRocks: number | null
  /** It goes through an area with entry prohibited: there was no way else. */
  prohibited: boolean
  /** Canals, locks and bridges on it; null: they could not be looked up. */
  passed: Passed | null
}

export type Suggestion =
  /** shallow: no way without too shallow water. `moved`: how far each end lies from where it was asked for (m). */
  | { status: 'ok' | 'shallow'; routes: SuggestedRoute[]; moved: [number, number] }
  /** no_way: separate waters (a dam, a bridge too low, a lock not worked: `blockers`); no_water: none near an end; too_far: beyond the largest area. */
  | { status: 'no_way' | 'no_water' | 'too_far'; blockers?: Blocker[] }

/** The shortest is offered when it saves at least this much. */
const SAVES = { metres: 5556, share: 0.2 }
/** Kept from mapped rocks (m); less only where there is no way else. */
const ROCK_RADII = [100, 50]
/** Areas with entry restricted are read whole, so that the search goes round them at once: at most so many tiles. */
const MOST_AREA_TILES = 200
const MOST_SEARCHES = 12
/** With canals, whose culverts and widths are only known once looked at. */
const MOST_WITH_CANALS = 25
/** A canal's line needs no more points than keep it this near (m): few enough to edit, and for a plotter. */
const CANAL_LINE_M = 3
/** Along canals a leg may be this far from their mapped lines (m) where there is as much water on both sides of it, but not at a lock or bridge: no point more than needed (owner, 2026-12-25). */
const STRAIGHT_M = 10
/** What is given up, one after the other, when there is no way without: the distance from rocks, at the very last staying out of areas with entry prohibited. */
interface Last {
  through: boolean
  radii: readonly number[]
}
const LASTS: Last[] = [
  { through: false, radii: ROCK_RADII },
  { through: false, radii: [0] },
  { through: true, radii: [...ROCK_RADII, 0] },
]
/** Marked channels are looked for this far around both ends and the shortest way (m), at most so often. */
const CHANNELS_M = { ends: 2000, way: 700 }
const MOST_LOOKS = 4
/** The wrong side of a cardinal mark is closed this many times as far as rocks are. */
const CARDINAL_FACTOR = 1.5
/** Further out on that side, up to this far from the mark or to land, the water is gone round unless that is far (m): it may mark a bank that wide. */
const CARDINAL_SIDE_M = 1000
/** Where there is room a line rather keeps this far from a mark on every side (m): cardinal, red or green, and one of a wide fairway: beside it, clear of its marks and of the ships (owner, 2026-12-24: the Elbe). */
const ROOM_M = { cardinal: 250, lateral: 50, fairway: 150 }
/** Tiles are read this far around a line, so that such a mark is known. */
const TILE_BUFFER_M = CARDINAL_SIDE_M
/** All round it, so many times as far as rocks; beside a marked channel that leads past it, this many metres. */
const CARDINAL_ROUND = { factor: 0.75, channel: 25 }
/** Straight on from a channel's end the water stays open beside cardinal marks, this far (m). */
const AHEAD_M = 500
/** Near a channel and near its corners a line may turn anywhere: a place to do so this often, up to this far from them (m); elsewhere so many over its whole length. */
const TURNS = { every: 40, near: 600, corner: 200, along: 100 }
/** A line is made straighter at most so often: each time it finds new places to turn on the straighter one. */
const MOST_ROUNDS = 5
/** Outside a channel's marks up to this far from its middle a coarse survey is worth least: the line rather stays between them (m). */
const BESIDE_M = 150
/** A line rather goes in this much of a channel's width, not along the row of its marks. */
const MIDDLE = 0.7
/** Round wind turbines and platforms, so far (m), not between those of a farm; unless that is far, or a marked channel leads past. */
const STRUCTURE_M = 500
/** A corner more has to save this much (m): the course is changed only where that is worth it (owner, 2026-12-25; 100 before: in and out between marks west of Den Oever). */
const CORNER_M = 250

/** What closes the way: a bridge too low, or a lock not worked for boats passing through or too narrow. */
export interface Blocker {
  kind: 'bridge' | 'lock'
  name: string | null
  clearance: number | null
}

export interface SuggestOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by id; none: rocks and the map's land are not checked. */
  seamap?: GetSeamap | undefined
  /** Those of a whole area at zoom 11, for the canals; none: open water only. */
  waterways?: GetSeamap | undefined
  /** The bridges and locks of official registers in a box (west, south, east, north), with the canals. */
  register?: ((box: [number, number, number, number]) => Promise<RegisterObject[]>) | undefined
  /** The boat's draft (m). */
  draft: number
  /** m; null or left out: not known. */
  airHeight?: number | null
  beam?: number | null
  signal?: AbortSignal | undefined
}

export async function suggestRoutes(from: number[], to: number[], opts: SuggestOptions): Promise<Suggestion> {
  const area = areaAround(from, to)
  if (!area) return { status: 'too_far' }
  const n = 2 ** WATERWAYS_ZOOM
  const box: [number, number, number, number] = [mercatorLon(area.x, n), mercatorLat(area.y + area.rows, n), mercatorLon(area.x + area.columns, n), mercatorLat(area.y, n)]
  const [grid, canals, register] = await Promise.all([depthGrid(opts.tiles, area, opts.signal), canalTiles(area, opts), opts.register?.(box)])
  return suggestOn(grid, from, to, opts, canals, register)
}

async function canalTiles(area: Area, { waterways, signal }: SuggestOptions): Promise<Tile[] | null> {
  if (!waterways) return null
  const wanted = Array.from({ length: area.columns * area.rows }, (_, i) => ({ x: area.x + (i % area.columns), y: area.y + Math.floor(i / area.columns) }))
  try {
    return await waterways(wanted, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    // out of reach: open water only, as for the rocks
    return null
  }
}

/** The same on a grid that is there (tests). `canals`: the Seamap tiles of its area at zoom 11. */
export async function suggestOn(grid: Grid, from: number[], to: number[], opts: Omit<SuggestOptions, 'tiles' | 'waterways' | 'register'>, canals: Tile[] | null = null, register?: RegisterObject[]): Promise<Suggestion> {
  const router = new Router(grid, opts.draft)
  const asked = [grid.cellAt(from[0]!, from[1]!), grid.cellAt(to[0]!, to[1]!)] as const
  if (asked[0] < 0 || asked[1] < 0) return { status: 'too_far' }
  let nothing: 'no_way' | 'no_water' = 'no_way'
  /** A line from cell to cell, its ends exactly where they were asked for unless they had to be moved. */
  const places = (cells: number[]): [number, number][] =>
    cells.map((cell, i) => {
      const end = i === 0 ? 0 : i === cells.length - 1 ? 1 : null
      return end !== null && cell === asked[end] ? ([from, to][end]!.slice(0, 2) as [number, number]) : grid.placeOf(cell)
    })
  const network = canals ? new Canals(router, canals, { airHeight: opts.airHeight ?? null, beam: opts.beam ?? null }, register) : null
  const obstacles = new Obstacles(router, opts, places, network)
  await obstacles.findChannels(from, to, asked)
  // rather through shallow water than right past rocks or through an area with entry prohibited (sailor review, 2026-12-24: Stralsund to Vitte)
  for (const last of LASTS) {
    for (const costs of [RECOMMENDED, THROUGH_RED]) {
      const ends = obstacles.ends(costs, last)
      nothing = ends === 'none' ? 'no_water' : 'no_way'
      if (typeof ends === 'string') continue
      const best = await obstacles.route('recommended', ends, costs, last)
      if (!best) continue
      const routes = [best]
      const enough = Math.max(SAVES.metres, best.length * SAVES.share)
      // straight across land it would not save enough: not looked for
      const least = distances([best.line[0]!, best.line.at(-1)!])[1]! * 0.99
      const short = best.length - least < enough ? null : await obstacles.route('shortest', ends, SHORTEST, last)
      if (short && best.length - short.length >= enough) routes.push(short)
      const moved = (end: 0 | 1, place: number[]) => (ends[end] === asked[end] ? 0 : distances([place, router.placeOf(ends[end])])[1]!)
      return { status: costs === RECOMMENDED ? 'ok' : 'shallow', routes, moved: [moved(0, from), moved(1, to)] }
    }
  }
  const blockers = nothing === 'no_way' ? await obstacles.blockers() : []
  return { status: nothing, ...(blockers.length ? { blockers } : {}) }
}

/** One place in so many along a leg is looked at first. */
const GLANCE = 12

/** A path on the grid or on the network, as one search found it. */
interface Piece {
  onNet: boolean
  /** On the network: with nothing of the grid. */
  path: number[]
  costs: number[]
}

/** A line and what it costs (in cells). */
interface Straight {
  line: [number, number][]
  cost: number
}

/** A leg of a channel, asked about again and again: its box tells at once that most places are far from it. */
class Leg {
  readonly #a: number[]
  readonly #b: number[]
  readonly #half: number
  readonly #perDegree: [number, number]
  /** West, south, east, north of all that may lie `within` it. */
  readonly box: [number, number, number, number]

  constructor(a: number[], b: number[], half: number) {
    this.#a = a
    this.#b = b
    this.#half = half
    this.#perDegree = perDegree(a[1]!)
    const reach = half * 1.1
    const [dy, dx] = [reach / this.#perDegree[0], reach / this.#perDegree[1]]
    this.box = [Math.min(a[0]!, b[0]!) - dx, Math.min(a[1]!, b[1]!) - dy, Math.max(a[0]!, b[0]!) + dx, Math.max(a[1]!, b[1]!) + dy]
  }

  /** Between its marks, or at most `more` (m) beside them. */
  within(p: number[], more = 0): boolean {
    const reach = (this.#half + more) * 1.1
    const [a, b] = [this.#a, this.#b]
    const [dy, dx] = [reach / this.#perDegree[0], reach / this.#perDegree[1]]
    if (p[0]! < Math.min(a[0]!, b[0]!) - dx || p[0]! > Math.max(a[0]!, b[0]!) + dx || p[1]! < Math.min(a[1]!, b[1]!) - dy || p[1]! > Math.max(a[1]!, b[1]!) + dy) return false
    return nearestOn(a, b, p).off <= this.#half + more
  }
}

/** The legs of all channels and their marks, as #legCost asks for them. */
class Between {
  readonly legs: Leg[]
  readonly #boxes: Float64Array
  readonly marks: { place: number[]; clear: number }[]

  constructor(channels: Channel[]) {
    this.legs = channels.flatMap((c) => c.half.map((half, k) => new Leg(c.line[k]!, c.line[k + 1]!, half)))
    this.#boxes = Float64Array.from(this.legs.flatMap((l) => l.box))
    this.marks = channels.flatMap((c) => c.marks.map((m) => ({ place: m.place, clear: m.clear * 0.75 })))
  }

  /** Those any place in a box may lie `within`. */
  meeting(west: number, south: number, east: number, north: number): Leg[] {
    const boxes = this.#boxes
    const out: Leg[] = []
    for (let k = 0; k < boxes.length; k += 4) if (east >= boxes[k]! && north >= boxes[k + 1]! && west <= boxes[k + 2]! && south <= boxes[k + 3]!) out.push(this.legs[k / 4]!)
    return out
  }
}

interface Rock {
  /** In cells. */
  x: number
  y: number
}

/** The mapped rocks and land along the lines looked at so far, blocked on the router's grid. */
class Obstacles {
  readonly #router: Router
  readonly #opts: Omit<SuggestOptions, 'tiles' | 'waterways'>
  readonly #canals: Canals | null
  readonly #seen = new Set<string>()
  readonly #rocks = new Map<string, Rock>()
  readonly #land = new Set<number>()
  /** Cells in areas with entry prohibited, and with it restricted (the router's `slow`). */
  readonly #closed = new Set<number>()
  readonly #limited = new Map<number, 1 | 2>()
  /** The last resort: through a prohibited area rather than no way at all ("On the way" says so). */
  #through = false
  readonly #cardinals = new Map<string, Cardinal>()
  /** The marks a line keeps `CARDINAL_ROUND.channel` from. */
  #clear: [number, number][] = []
  readonly #piles = new Map<string, [number, number]>()
  readonly #structures = new Map<string, Rock>()
  readonly #laterals = new Map<string, Lateral>()
  /** Every tile read, for the channels: their marks may lie in several. */
  readonly #read: Tile[] = []
  #channels: Channel[] = []
  #between = new Between([])
  /** From gate to gate, where marks stand too far apart for a channel. */
  #gates: ReturnType<typeof gatesIn> = []
  /** The cells between the rows of the fairways of ships, and what they were worked out from. */
  #fairway = new Set<number>()
  #fairways = ''
  /** The places asked for, as cells. */
  #asked: readonly number[] = []
  readonly #places: (cells: number[]) => [number, number][]
  #failed = false
  #areaTiles = 0

  constructor(router: Router, opts: Omit<SuggestOptions, 'tiles' | 'waterways'>, places: (cells: number[]) => [number, number][], canals: Canals | null) {
    this.#router = router
    this.#places = places
    this.#opts = opts
    this.#canals = canals
  }

  /** The way between two cells, searched again until it is clear of what the tiles along it show. */
  async route(kind: SuggestedRoute['kind'], ends: [number, number], costs: Costs, { through, radii }: Last): Promise<SuggestedRoute | null> {
    if (through && !this.#closed.size) return null
    this.#through = through
    for (const radius of radii) {
      for (let k = 0; k < (this.#canals ? MOST_WITH_CANALS : MOST_SEARCHES); k++) {
        this.#opts.signal?.throwIfAborted()
        this.#block(radius, ends, costs)
        const found = this.#router.search(ends[0], ends[1], costs)
        // closed by rocks: keep less away from them
        if (!found) break
        const pieces = this.#pieces(found)
        /** Over the grid, one for each piece there. */
        const lines: [number, number][][] = []
        const line = this.#joined(pieces, (piece) => {
          const [first, second] = [this.#lineOf(piece, costs, true), this.#lineOf(piece, costs, false)]
          const a = this.#straighter(first, costs)
          // most often both are the same
          const b = first.join() === second.join() ? a : this.#straighter(second, costs)
          const best = a.cost <= b.cost ? a.line : b.line
          lines.push(best)
          return best
        })
        const onNet = pieces.filter((p) => p.onNet).map((p) => p.path)
        const toll = this.#tollOf(onNet, lines)
        const channels = this.#channels
        const limited = this.#limited.size
        const marks = this.#marks
        await this.#look(line, TILE_BUFFER_M)
        for (const points of onNet) this.#canals!.checkAlong(points)
        this.#block(radius, ends, costs)
        if (this.#tollOf(onNet, lines) > toll + 1) continue
        if (channels !== this.#channels || limited !== this.#limited.size || (marks !== this.#marks && lines.some((l) => this.#enters(l, (i) => this.#router.slow[i]! > 0))) || lines.some((l) => this.#crossesBlocked(l))) continue
        const drawn = this.#needed(line, onNet)
        return { kind, line: drawn, length: distances(drawn).at(-1)!, clearOfRocks: this.#failed || !this.#opts.seamap ? null : radius, prohibited: this.#closed.size > 0 && this.#enters(line, (i) => this.#closed.has(i)), passed: this.#canals?.passed(onNet, lines) ?? null }
      }
    }
    return null
  }

  /** Where a route starts and ends, with what is closed now. */
  ends(costs: Costs, { through }: Last): ReturnType<Router['ends']> {
    this.#through = through
    this.#price(costs)
    return this.#router.ends(this.#asked[0]!, this.#asked[1]!, costs)
  }

  /** The bridges too low and locks not worked that close the way: those on it if they were none. */
  async blockers(): Promise<Blocker[]> {
    if (!this.#canals) return []
    this.#canals.openAll()
    const last = { through: false, radii: [0] }
    const ends = this.ends(THROUGH_RED, last)
    const way = typeof ends === 'string' ? null : await this.route('recommended', ends, THROUGH_RED, last)
    if (!way?.passed) return []
    const { bridges, closedLocks } = way.passed
    return [...bridges.filter((b) => b.verdict === 'tooLow').map(({ name, clearance }) => ({ kind: 'bridge' as const, name, clearance })), ...closedLocks.map(({ name }) => ({ kind: 'lock' as const, name, clearance: null }))]
  }

  #price(costs: Costs): void {
    if (!this.#canals) return
    const { blocked, channel } = this.#router
    const around = this.#around()
    // over water the grid shows, as closed as the grid; elsewhere its cells are too large to say more than "prohibited"
    this.#canals.price(costs, (cell, water) => (water && blocked[cell] && !channel[cell] && !this.#land.has(cell)) || (this.#closed.has(cell) && !this.#through && !around.has(cell)), this.#opts.draft)
  }

  /** What the ways on the network cost now, with the bridges over open water (in cells). */
  #tollOf(onNet: number[][], lines: [number, number][][]): number {
    if (!this.#canals) return 0
    const { grid, barred, barredCost } = this.#router
    let sum = 0
    for (const points of onNet) sum += this.#canals.costOf(points)
    for (const line of lines) {
      for (let k = 1; k < line.length; k++) {
        const [p, q] = [grid.positionOf(...line[k - 1]!), grid.positionOf(...line[k]!)]
        const length = Math.hypot(q.x - p.x, q.y - p.y)
        const parts = Math.max(1, Math.ceil(length * 3))
        for (let i = 0; i <= parts; i++) {
          sum += (barredCost[barred[Math.floor(p.y + ((q.y - p.y) * i) / parts) * grid.width + Math.floor(p.x + ((q.x - p.x) * i) / parts)]!]! * length) / (parts + 1)
        }
      }
    }
    return sum
  }

  /**
   * A path with the cells of the grid for the points of the network, where that leads over water the grid is open in, with
   * no lock or bridge on it: the line is then drawn over the open water as one, not from one bit of a mapped line to the next.
   */
  #offLines(path: number[]): number[] {
    const router = this.#router
    const { cells, grid, barred } = router
    const out = [...path]
    for (let a = 0; a < path.length; a++) {
      if (path[a]! < cells) continue
      let b = a
      while (b + 1 < path.length && path[b + 1]! >= cells) b++
      const points = path.slice(a, b + 1).map((i) => router.placeOf(i))
      const shut = (i: number) => !!barred[i] || !!router.blocked[i] || router.needsChannel(i)
      if (a > 0 && b < path.length - 1 && !this.#enters([router.placeOf(path[a - 1]!), ...points, router.placeOf(path[b + 1]!)], shut)) {
        points.forEach((p, k) => (out[a + k] = grid.cellAt(p[0], p[1])))
      }
      a = b
    }
    return out
  }

  /** A path cut where it changes between the grid and the network; a single cell between two parts of the network is none. */
  #pieces(found: { path: number[]; costs: number[] }): Piece[] {
    const { cells } = this.#router
    const { costs } = found
    const path = this.#offLines(found.path)
    const pieces: Piece[] = []
    for (let a = 0; a < path.length; ) {
      const onNet = path[a]! >= cells
      let b = a
      while (b + 1 < path.length && path[b + 1]! >= cells === onNet) b++
      if (onNet || a < b || path.length === 1) pieces.push({ onNet, path: path.slice(a, b + 1), costs: costs.slice(a, b + 1) })
      a = b + 1
    }
    return pieces
  }

  /** The pieces as one line: along the network to within `CANAL_LINE_M`, `drawn` between; where they meet, the network's point counts. */
  #joined(pieces: Piece[], drawn: (piece: Piece) => [number, number][]): [number, number][] {
    const line: [number, number][] = []
    pieces.forEach((piece, k) => {
      let points: [number, number][]
      if (piece.onNet) points = simplify(piece.path.map((i) => this.#router.placeOf(i)), CANAL_LINE_M)
      else {
        points = drawn(piece)
        points = points.slice(k ? 1 : 0, k < pieces.length - 1 ? -1 : undefined)
      }
      for (const p of points) if (p[0] !== line.at(-1)?.[0] || p[1] !== line.at(-1)?.[1]) line.push(p)
    })
    return line
  }

  /** Reads the tiles around both ends and along the shortest way, again while channels found there change it. */
  async findChannels(from: number[], to: number[], asked: readonly [number, number]): Promise<void> {
    this.#asked = asked
    if (!this.#opts.seamap) return
    for (const p of [from, to]) await this.#look([p as [number, number], p as [number, number]], CHANNELS_M.ends)
    for (let k = 0; k < MOST_LOOKS && !this.#failed; k++) {
      const ends = this.ends(SHORTEST, LASTS[0]!)
      if (typeof ends === 'string') return
      const found = this.#router.search(ends[0], ends[1], SHORTEST)
      const read = this.#read.length
      if (found) await this.#look(this.#joined(this.#pieces(found), (p) => this.#places(this.#router.straighten(p, SHORTEST))), CHANNELS_M.way)
      if (this.#read.length === read) return
    }
  }

  /**
   * A path as a line: midway between the marks in a channel, straightened elsewhere. `apart`: piece by piece, so that where it
   * goes in and out between marks stays a place to turn; the cheaper of both is taken.
   */
  #lineOf(found: { path: number[]; costs: number[] }, costs: Costs, apart: boolean): [number, number][] {
    const { channel, marked, grid } = this.#router
    const { path } = found
    const line: [number, number][] = []
    const add = (points: [number, number][]) => {
      for (const p of points) if (p[0] !== line.at(-1)?.[0] || p[1] !== line.at(-1)?.[1]) line.push(p)
    }
    for (let a = 0; a < path.length; ) {
      const inside = channel[path[a]!]
      let b = a
      while (b + 1 < path.length && channel[path[b + 1]!] === inside) b++
      if (inside && path.length > 1) {
        // the ends asked for stay
        if (a === 0) add([this.#places(path)[0]!])
        const visited: { channel: number; from: number; to: number }[] = []
        for (let i = a; i <= b; i++) {
          const at = this.#onChannel(grid.placeOf(path[i]!))
          const last = visited.at(-1)
          if (last?.channel === at.channel) last.to = at.along
          else visited.push({ channel: at.channel, from: at.along, to: at.along })
        }
        for (const v of visited) {
          const { line: middle } = this.#channels[v.channel]!
          const cut = part(middle, distances(middle), Math.min(v.from, v.to), Math.max(v.from, v.to))
          add(v.from <= v.to ? cut : cut.reverse())
        }
        if (b === path.length - 1) add([this.#places(path).at(-1)!])
      } else {
        const cells: number[] = []
        for (let i = a; i <= b; ) {
          let j = i
          while (j < b && (!apart || marked[path[j + 1]!] === marked[path[i]!])) j++
          cells.push(...this.#router.straighten({ path: path.slice(i, j + 1), costs: found.costs.slice(i, j + 1) }, costs))
          i = j + 1
        }
        const whole = this.#places([path[0]!, ...cells, path.at(-1)!]).slice(1, -1)
        if (a === 0) whole[0] = this.#places(path)[0]!
        if (b === path.length - 1) whole[whole.length - 1] = this.#places(path).at(-1)!
        add(whole)
      }
      a = b + 1
    }
    return line
  }

  /** The search goes in eight directions, which leaves corners in open water; `#natural` until it finds no shorter way (owner, 2026-12-24: Split to Vis). */
  #straighter(line: [number, number][], costs: Costs): Straight {
    let best = this.#natural(line, costs)
    for (let k = 1; k < MOST_ROUNDS; k++) {
      const next = this.#natural(best.line, costs)
      if (best.cost - next.cost < CORNER_M / 2 / this.#router.grid.cellM) break
      best = next
    }
    return best
  }

  /**
   * The same way with as few corners as it needs. The marks say where the boat may go, not that it must keep to the middle
   * (owner, 2026-12-24): the line enters and leaves a channel wherever the water beside it allows, and cuts its bends.
   */
  #natural(line: [number, number][], costs: Costs): Straight {
    const { legs } = this.#between
    const { cellM } = this.#router.grid
    const near = (p: number[]) => legs.some((leg) => leg.within(p, TURNS.near))
    const points: [number, number][] = [line[0]!]
    const seldom = Math.max(1, Math.round(distances(line).at(-1)! / TURNS.along / TURNS.every))
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [line[k - 1]!, line[k]!]
      const parts = Math.ceil(distances([a, b])[1]! / TURNS.every)
      for (let i = 1; i < parts; i++) {
        const p: [number, number] = [a[0] + ((b[0] - a[0]) * i) / parts, a[1] + ((b[1] - a[1]) * i) / parts]
        if (i % seldom === 0 || Math.min(i, parts - i) * TURNS.every <= TURNS.corner || near(p)) points.push(p)
      }
      points.push(b)
    }
    // where it comes too close to a mark, a place to turn a little further out: on the same side of a cardinal mark,
    // on the channel's side of a red or green one (a channel that is followed keeps clear of its own)
    const [latM, lonM] = perDegree(line[0]![1])
    const own = new Set(this.#channels.flatMap((c) => c.marks.map((m) => m.place.map((v) => v.toFixed(5)).join())))
    const laterals = [...this.#laterals.values()]
    const foreign = [...this.#laterals].filter(([key]) => !own.has(key)).map(([, l]) => l.place)
    const cardinals = new Set([...this.#cardinals.values()].map((c) => c.place))
    this.#clear = [...this.#piles.values(), ...[...this.#cardinals.values()].map((c) => c.place), ...foreign]
    const across = new Map(laterals.map((l) => [l.place, oppositeOf(l, laterals)?.place] as const))
    for (const place of this.#clear) {
      let near = { k: 0, off: CARDINAL_ROUND.channel * 1.5, t: 0 }
      for (let k = 1; k < points.length; k++) {
        const { t, off } = nearestOn(points[k - 1]!, points[k]!, place)
        if (off < near.off) near = { k, off, t }
      }
      if (!near.k) continue
      const [a, b] = [points[near.k - 1]!, points[near.k]!]
      const to = across.get(place) ?? (near.off < 1 ? null : [a[0] + (b[0] - a[0]) * near.t, a[1] + (b[1] - a[1]) * near.t])
      if (!to) continue
      const f = (CARDINAL_ROUND.channel * 1.5) / Math.hypot((to[0]! - place[0]) * lonM, (to[1]! - place[1]) * latM)
      // a red or green mark on its other side where this one is closed (Helgoland: a prohibited area right beside the buoy);
      // not at all where a rock is as near: the search would never get clear of it
      for (const side of cardinals.has(place) ? [f] : [f, -f]) {
        const turn: [number, number] = [place[0] + (to[0]! - place[0]) * side, place[1] + (to[1]! - place[1]) * side]
        if (this.#enters([a, turn, b], (i) => !!this.#router.blocked[i] && !this.#router.channel[i])) continue
        points.splice(near.k, 0, turn)
        break
      }
    }
    // water of doubtful or unknown depth (cells), up to each point: no shortcut goes through more of it
    const legsCost = points.map((b, k) => (k ? this.#legCost(points[k - 1]!, b, costs, Infinity) : null))
    const doubtful = [0]
    for (const c of legsCost.slice(1)) doubtful.push(doubtful.at(-1)! + (c?.doubtful ?? 0))
    const best = [0, ...points.slice(1).map(() => Infinity)]
    const from = points.map((_, k) => k - 1)
    for (let b = 1; b < points.length; b++) {
      for (let a = b - 1; a >= 0; a--) {
        const leg = a === b - 1 ? legsCost[b]! : this.#legCost(points[a]!, points[b]!, costs, best[b]! - best[a]! - CORNER_M / cellM)
        const cost = leg && (a === b - 1 || leg.doubtful <= (doubtful[b]! - doubtful[a]!) * 1.01) ? leg.cost : null
        // from one point to the next always goes, as the search found it
        const total = best[a]! + (cost ?? (a === b - 1 ? 1e6 : Infinity)) + CORNER_M / cellM
        if (total < best[b]!) [best[b], from[b]] = [total, a]
      }
    }
    const out: [number, number][] = []
    for (let k = points.length - 1; k >= 0; k = from[k]!) out.push(points[k]!)
    return { line: out.reverse(), cost: best.at(-1)! }
  }

  /** What a straight line costs, and how much of it is doubtful (in cells); null: more than `most`, closed, or too near a channel's marks. */
  #legCost(a: [number, number], b: [number, number], costs: Costs, most: number): { cost: number; doubtful: number } | null {
    const router = this.#router
    const { grid } = router
    const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
    const length = Math.hypot(q.x - p.x, q.y - p.y)
    if (length * LEAST_COST > most) return null
    const parts = Math.max(1, Math.ceil(length * 3))
    const [west, east] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]]
    const [south, north] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]]
    // most are closed or too dear, which a few places along them tell, were the rest as cheap as can be
    if (parts > 2 * GLANCE) {
      let least = length * LEAST_COST
      for (let k = GLANCE >> 1; k <= parts; k += GLANCE) {
        const c = router.costThen(Math.floor(p.y + ((q.y - p.y) * k) / parts) * grid.width + Math.floor(p.x + ((q.x - p.x) * k) / parts), costs)
        if (!c) return null
        least += ((c - LEAST_COST) * length) / (parts + 1)
      }
      if (least * (1 - 1e-9) > most) return null
    }
    /** The channels this line may lie in, looked for once needed. */
    let here: Leg[] | null = null
    let sum = 0
    let doubtful = 0
    for (let k = 0; k <= parts; k++) {
      const i = Math.floor(p.y + ((q.y - p.y) * k) / parts) * grid.width + Math.floor(p.x + ((q.x - p.x) * k) / parts)
      const c = router.costThen(i, costs)
      if (!c) return null
      sum += (c * length) / (parts + 1)
      // even if the rest cost as little as any water
      if (sum + ((parts - k) * length * LEAST_COST) / (parts + 1) > most) return null
      if (!router.needsChannel(i)) continue
      if (!router.channel[i]) {
        doubtful += length / (parts + 1)
        continue
      }
      // open only between the marks
      const at = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]
      here ??= this.#between.meeting(west, south, east, north)
      if (!here.some((leg) => leg.within(at))) return null
    }
    // a quarter less than asked for: as the line midway is allowed
    const [latM, lonM] = perDegree(a[1])
    /** Closer to the leg than so many metres; most marks are far from it, which a look at its box tells. */
    const within = (p: number[], metres: number) => {
      const [dx, dy] = [(metres * 1.1) / lonM, (metres * 1.1) / latM]
      return p[0]! > west - dx && p[0]! < east + dx && p[1]! > south - dy && p[1]! < north + dy && nearestOn(a, b, p).off < metres
    }
    for (const m of this.#between.marks) if (within(m.place, m.clear)) return null
    for (const place of this.#clear) if (within(place, CARDINAL_ROUND.channel)) return null
    return { cost: sum, doubtful }
  }

  /** A line without the points it does not need: along canals see `STRAIGHT_M`, elsewhere those in a row. */
  #needed(line: [number, number][], onNet: number[][]): [number, number][] {
    const key = (p: number[]) => p.join()
    const canal = new Set(onNet.flatMap((points) => points.map((i) => key(this.#router.placeOf(i)))))
    const along = line.map((p) => canal.has(key(p)))
    // each lock and bridge with the leg it is on
    const passages = onNet.flatMap((points) => this.#canals!.passagesOn(points)).map((place) => {
      let near = { k: 0, off: Infinity }
      for (let k = 1; k < line.length; k++) {
        const { off } = nearestOn(line[k - 1]!, line[k]!, place)
        if (off < near.off) near = { k, off }
      }
      return { place, ...near }
    })
    const onLand = landIn(this.#read)
    const straight = (from: number, to: number, off: number) => {
      if (off > STRAIGHT_M) return false
      const [a, b] = [line[from]!, line[to]!]
      if (passages.some((p) => p.k > from && p.k <= to && nearestOn(a, b, p.place).off > p.off + CANAL_LINE_M)) return false
      const [latM, lonM] = perDegree(a[1])
      const [dx, dy] = [(b[0] - a[0]) * lonM, (b[1] - a[1]) * latM]
      const length = Math.hypot(dx, dy)
      const parts = Math.max(1, Math.ceil(length / STRAIGHT_M))
      for (let k = 0; k <= parts; k++) {
        const p = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]
        for (const side of [0, STRAIGHT_M, -STRAIGHT_M]) if (onLand(p[0]! - (side * dy) / length / lonM, p[1]! + (side * dx) / length / latM) !== false) return false
      }
      return true
    }
    // each stretch along canals by itself, then all of it
    const out: [number, number][] = []
    for (let a = 0; a < line.length; a++) {
      let b = a
      while (along[a] && along[b + 1]) b++
      out.push(...(b > a ? simplify(line.slice(a, b + 1), CANAL_LINE_M, (from, to, off) => straight(a + from, a + to, off)) : [line[a]!]))
      a = b
    }
    return simplify(out, CANAL_LINE_M)
  }

  /** Whether a line enters a blocked cell outside a channel. */
  #crossesBlocked(line: [number, number][]): boolean {
    const { blocked, channel } = this.#router
    // the corner of a cell does not count: found again and again, no search would get clear of it (Helgoland)
    return this.#enters(line, (i) => !!blocked[i] && !channel[i], 0.5)
  }

  /** How many marks and structures are known. */
  get #marks() {
    return this.#cardinals.size + this.#laterals.size + this.#structures.size + this.#piles.size
  }

  /** Whether a line goes through such cells, for more than `least` (cells) at a time. */
  #enters(line: [number, number][], is: (cell: number) => boolean, least = 0): boolean {
    const { grid } = this.#router
    return line.some((b, k) => {
      if (!k) return false
      const [p, q] = [grid.positionOf(...line[k - 1]!), grid.positionOf(...b)]
      const length = Math.hypot(q.x - p.x, q.y - p.y)
      const parts = Math.max(1, Math.ceil(length * 3))
      let run = 0
      for (let i = 0; i <= parts; i++) {
        const cell = Math.floor(p.y + ((q.y - p.y) * i) / parts) * grid.width + Math.floor(p.x + ((q.x - p.x) * i) / parts)
        run = is(cell) ? run + length / parts : 0
        if (run > least) return true
      }
      return false
    })
  }

  /** The channel nearest to a place, and how far along it that is (m). */
  #onChannel(place: number[]): { channel: number; along: number } {
    let best = { channel: 0, along: 0, off: Infinity }
    this.#channels.forEach(({ line, half }, channel) => {
      const along = distances(line)
      half.forEach((_, k) => {
        const { t, off } = nearestOn(line[k]!, line[k + 1]!, place)
        if (off < best.off) best = { channel, along: along[k]! + t * (along[k + 1]! - along[k]!), off }
      })
    })
    return best
  }

  /** Opens the cells between the marks, on the legs where the depths are coarse and show no way for this draft. */
  #open(): void {
    const { grid, channel, beside, marked } = this.#router
    const { width, height, cellM } = grid
    channel.fill(0)
    beside.fill(0)
    marked.fill(0)
    const inside = new Uint8Array(beside.length)
    for (const { line, half } of this.#channels) {
      half.forEach((side, k) => {
        const [a, b] = [line[k]!, line[k + 1]!]
        // three quarters of a cell: a way without gaps, however narrow the channel
        const reach = Math.max(side, 0.75 * cellM)
        const [p, q] = [grid.positionOf(a[0], a[1]), grid.positionOf(b[0], b[1])]
        const more = Math.max(reach, BESIDE_M) / cellM + 1
        const cells: number[] = []
        for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
            const i = y * width + x
            const { off } = nearestOn(a, b, grid.placeOf(i))
            if (off <= reach) {
              cells.push(i)
              inside[i] = 1
              if (off <= Math.max(side * MIDDLE, 0.75 * cellM)) marked[i] = 1
            } else if (off <= BESIDE_M && grid.coarse[i]) beside[i] = 1
          }
        }
        if (cells.some((i) => grid.coarse[i] && this.#router.needsChannel(i))) for (const i of cells) if (grid.coarse[i] || !this.#router.needsChannel(i)) channel[i] = 1
      })
    }
    for (const { a, b, half } of this.#gates) {
      const reach = Math.max(half * MIDDLE, 0.75 * cellM)
      const [p, q] = [grid.positionOf(a[0], a[1]), grid.positionOf(b[0], b[1])]
      const more = reach / cellM + 1
      for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
          if (nearestOn(a, b, grid.placeOf(y * width + x)).off <= reach) marked[y * width + x] = 1
        }
      }
    }
    // one channel's inside may lie beside another
    for (let i = 0; i < inside.length; i++) if (inside[i]) beside[i] = 0
  }

  #block(radius: number, ends: [number, number], costs: Costs): void {
    const { grid, blocked, slow } = this.#router
    const { width, height, cellM } = grid
    blocked.fill(0)
    for (const i of this.#land) blocked[i] = 1
    slow.fill(0)
    for (const [i, how] of this.#limited) slow[i] = how
    const around = this.#around()
    for (const i of this.#closed) {
      if (this.#through || around.has(i)) slow[i] = 2
      else blocked[i] = 1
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
    const ahead = this.#channels.flatMap(({ line, half }) =>
      [[line[1]!, line[0]!, half[0]!] as const, [line.at(-2)!, line.at(-1)!, half.at(-1)!] as const].map(([a, b, side]) => {
        const f = AHEAD_M / (distances([a, b])[1]! || 1)
        return { a: b, b: [b[0] + (b[0] - a[0]) * f, b[1] + (b[1] - a[1]) * f], reach: Math.max(side, 1.25 * cellM) }
      }),
    )
    const open = (cell: number) => ahead.some((l) => nearestOn(l.a, l.b, grid.placeOf(cell)).off <= l.reach)
    this.#avoidMarks(open)
    for (const { safe, place } of radius ? this.#cardinals.values() : []) {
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
    for (const i of ends) if (i < blocked.length) blocked[i] = 0
    this.#price(costs)
  }

  #fairwaysOf(gates: ReturnType<typeof gatesIn>): void {
    const key = JSON.stringify(gates)
    if (key === this.#fairways) return
    this.#fairways = key
    this.#fairway.clear()
    const { grid } = this.#router
    const { width, height, cellM } = grid
    for (const { a, b, half } of gates) {
      const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
      const [dx, dy] = [q.x - p.x, q.y - p.y]
      const reach = half / cellM
      for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - reach)); y <= Math.min(height - 1, Math.max(p.y, q.y) + reach); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - reach)); x <= Math.min(width - 1, Math.max(p.x, q.x) + reach); x++) {
          const t = Math.max(0, Math.min(1, ((x + 0.5 - p.x) * dx + (y + 0.5 - p.y) * dy) / (dx * dx + dy * dy || 1)))
          if (Math.hypot(p.x + t * dx - x - 0.5, p.y + t * dy - y - 0.5) <= reach) this.#fairway.add(y * width + x)
        }
      }
    }
  }

  /** The cells of the prohibited areas the places asked for lie in: a way out of them, or into them, is always open. */
  #around(): Set<number> {
    const { width } = this.#router.grid
    const found = new Set<number>()
    const stack = this.#asked.filter((i) => this.#closed.has(i))
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
      if (found.has(i) || !this.#closed.has(i)) continue
      found.add(i)
      stack.push(i - 1, i + 1, i - width, i + width)
    }
    return found
  }

  /** The quarter on a cardinal mark's dangerous side, out to `CARDINAL_SIDE_M` or land, is `slow`; where another mark is nearer, that one counts. Close to any mark a little on every side. */
  #avoidMarks(open: (cell: number) => boolean): void {
    const { grid, slow, marked } = this.#router
    const { width, height, cellM } = grid
    const large = STRUCTURE_M / cellM
    for (const s of this.#structures.values()) {
      for (let y = Math.max(0, Math.floor(s.y - large)); y <= Math.min(height - 1, s.y + large); y++) {
        for (let x = Math.max(0, Math.floor(s.x - large)); x <= Math.min(width - 1, s.x + large); x++) {
          if (!marked[y * width + x] && Math.hypot(x + 0.5 - s.x, y + 0.5 - s.y) < large) slow[y * width + x] = 2
        }
      }
    }
    const far = CARDINAL_SIDE_M / cellM
    const marks = [...this.#cardinals.values()].map(({ safe, place }) => ({ safe, ...grid.positionOf(place[0], place[1]) }))
    // y grows to the south
    const danger = { north: Math.PI / 2, east: Math.PI, south: -Math.PI / 2, west: 0 }
    const rays = Math.ceil(far * Math.PI)
    const laterals = [...this.#laterals.values()]
    const near = [...marks.map((m) => ({ ...m, room: ROOM_M.cardinal / cellM })), ...laterals.map((l) => ({ ...grid.positionOf(...l.place), room: (oppositeOf(l, laterals) ? ROOM_M.lateral : ROOM_M.fairway) / cellM }))]
    for (const { room, ...m } of near) {
      for (let y = Math.max(0, Math.floor(m.y - room)); y <= Math.min(height - 1, m.y + room); y++) {
        for (let x = Math.max(0, Math.floor(m.x - room)); x <= Math.min(width - 1, m.x + room); x++) {
          const cell = y * width + x
          if (Math.hypot(x + 0.5 - m.x, y + 0.5 - m.y) < room && !slow[cell] && !marked[cell] && !open(cell)) slow[cell] = 3
        }
      }
    }
    for (const cell of this.#fairway) if (!slow[cell] && !marked[cell]) slow[cell] = 4
    for (const m of marks) {
      const others = marks.filter((o) => o !== m && Math.hypot(o.x - m.x, o.y - m.y) < 2 * far)
      for (let k = 0; k <= rays; k++) {
        const angle = danger[m.safe] + ((k / rays - 0.5) * Math.PI) / 2
        for (let off = 0.5; off <= far; off += 0.5) {
          const [x, y] = [m.x + Math.cos(angle) * off, m.y + Math.sin(angle) * off]
          if (x < 0 || y < 0 || x >= width || y >= height) break
          const cell = Math.floor(y) * width + Math.floor(x)
          if (this.#land.has(cell)) break
          if (marked[cell] || others.some((o) => Math.hypot(o.x - x, o.y - y) < off) || open(cell)) continue
          slow[cell] = 2
        }
      }
    }
  }

  /** Reads the tiles along a line that were not read yet. */
  async #look(line: [number, number][], buffer: number): Promise<void> {
    await this.#lookAt(tilesAlong(line, buffer))
  }

  async #lookAt(ids: { x: number; y: number }[]): Promise<void> {
    const wanted = ids.filter((t) => !this.#seen.has(`${t.x}/${t.y}`))
    if (!this.#opts.seamap || this.#failed || !wanted.length) return
    let tiles: Tile[]
    try {
      tiles = await this.#opts.seamap(wanted, this.#opts.signal)
    } catch (err) {
      if (this.#opts.signal?.aborted) throw err
      // out of reach: the line stands, and it is said that rocks were not checked
      this.#failed = true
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
      for (const { large, place } of structuresIn(t)) {
        const key = place.map((v) => v.toFixed(5)).join()
        if (!large) this.#piles.set(key, place)
        else {
          this.#rocks.set(key, grid.positionOf(...place))
          this.#structures.set(key, grid.positionOf(...place))
        }
      }
      this.#landOf(t)
      for (const n of this.#areasOf(t)) if (!this.#seen.has(`${n.x}/${n.y}`)) areas.set(`${n.x}/${n.y}`, n)
      this.#read.push(t)
    }
    this.#areaTiles += areas.size
    if (areas.size && this.#areaTiles <= MOST_AREA_TILES) await this.#lookAt([...areas.values()])
    for (const l of lateralsIn(tiles)) this.#laterals.set(l.place.map((v) => v.toFixed(5)).join(), l)
    for (const c of cardinalsIn(tiles)) this.#cardinals.set(c.place.map((v) => v.toFixed(5)).join(), c)
    const channels = channelsIn(this.#read)
    const gates = gatesIn(this.#read)
    this.#fairwaysOf(gatesIn(this.#read, true))
    if (JSON.stringify([channels, gates]) === JSON.stringify([this.#channels, this.#gates])) return
    this.#channels = channels
    this.#between = new Between(channels)
    this.#gates = gates
    this.#open()
  }

  /** The cells of a tile in areas with entry prohibited or restricted; returns the tiles beside it such an area goes on in. */
  #areasOf(tile: Tile): { x: number; y: number }[] {
    const found = restrictedIn(tile)
    if (!found?.areas.length) return []
    const { grid } = this.#router
    const at = restrictedAt([tile])
    for (const cell of this.#cellsOf(tile)) {
      const area = at(...grid.placeOf(cell))
      if (area?.entry === 'closed') this.#closed.add(cell)
      else if (area) this.#limited.set(cell, openAtTimes(area) ? 1 : 2)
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
