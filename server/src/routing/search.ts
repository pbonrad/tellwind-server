import { distances } from '../geo/line.ts'
import type { Cardinal } from '../seamap/channels.ts'
import type { GetSeamap } from '../seascape/along.ts'
import { UNKNOWN } from '../seascape/tiles.ts'
import type { Canals } from './canals.ts'
import { Drawing, enters, legOver } from './draw.ts'
import type { WideLeg } from './fairways.ts'
import { closed } from './grid.ts'
import { Obstacles } from './obstacles.ts'
import { closedOn, type Blocker, type Detour, type SuggestedRoute } from './route.ts'
import type { Router } from './router.ts'
import { CHANNELS_M, LASTS, MOST_BLOCKERS, MOST_SEARCHES, MOST_WITH_CANALS, MOVED_FOR_DEPTH_M, RECOMMENDED, SAVES, savesEnough, SHORTEST, SLOPE_RED, THROUGH_RED, TILE_BUFFER_M, type Costs, type Last } from './rules.ts'

/** As in `SuggestOptions` (suggest.ts). */
interface SearchOptions {
  seamap?: GetSeamap | undefined
  draft: number
  signal?: AbortSignal | undefined
  sofar?: ((line: [number, number][]) => void) | undefined
}

/** The searches between two places, each again until its line is clear of what the tiles along it show. */
export class Search {
  readonly router: Router
  readonly obstacles: Obstacles
  readonly drawing: Drawing
  /** The safe water marks of the whole area. */
  readonly safeWater: [number, number][]
  readonly #opts: SearchOptions
  readonly #canals: Canals | null
  /** The places asked for, as cells. */
  readonly #asked: [number, number]
  readonly #places: (cells: number[]) => [number, number][]
  /** A whole route is there: the lines of later searches are only tried. */
  #found = false

  constructor(router: Router, opts: SearchOptions, places: (cells: number[]) => [number, number][], asked: [number, number], canals: Canals | null, marks: Cardinal[], fairways: WideLeg[] | null, inFairways: Set<number>, safeWater: [number, number][] = []) {
    this.router = router
    this.safeWater = safeWater
    this.#opts = opts
    this.#places = places
    this.#asked = asked
    this.#canals = canals
    this.obstacles = new Obstacles(router, opts, asked, canals, marks, fairways, inFairways)
    this.drawing = new Drawing(router, this.obstacles, places, canals)
  }

  /** The way between two cells, searched again until it is clear of what the tiles along it show. */
  async route(kind: SuggestedRoute['kind'], ends: [number, number], costs: Costs, { through, radii }: Last): Promise<SuggestedRoute | null> {
    const { obstacles, drawing, router: { grid, slow } } = this
    if (through && !obstacles.closed.size) return null
    obstacles.through = through
    for (const radius of radii) {
      /** What the round before knew and drew. */
      let known = ''
      for (let k = 0; k < (this.#canals ? MOST_WITH_CANALS : MOST_SEARCHES); k++) {
        this.#opts.signal?.throwIfAborted()
        obstacles.block(radius, ends, costs)
        const state = this.router.state(ends[0], ends[1], costs)
        const found = this.router.search(ends[0], ends[1], costs)
        // closed by rocks: keep less away from them
        if (!found) break
        const pieces = drawing.pieces(found)
        /** Over the grid, one for each piece there. */
        const lines: [number, number][][] = []
        const line = drawing.joined(pieces, (piece) => {
          const drawn = drawing.overWater(piece, costs)
          lines.push(drawn)
          return drawn
        })
        const onNet = pieces.filter((p) => p.onNet).map((p) => p.path)
        // the same line from the same knowledge as the round before: no further one leads elsewhere either (out of Split, 2026-12-31: 25 of them)
        const now = JSON.stringify([state, obstacles.read.length, obstacles.failed, obstacles.marks, line])
        if (now === known) break
        known = now
        if (!this.#found) this.#opts.sofar?.(line)
        const before = { toll: this.#tollOf(onNet, lines), channels: obstacles.channels, limited: obstacles.limited.size, marks: obstacles.marks, lanes: this.router.lanes, walls: this.router.walls.count }
        await obstacles.look(line, TILE_BUFFER_M)
        for (const points of onNet) this.#canals!.checkAlong(points)
        obstacles.block(radius, ends, costs)
        // what the tiles showed may lead elsewhere: once more
        if (this.#tollOf(onNet, lines) > before.toll + 1) continue
        if (this.router.lanes !== before.lanes) continue
        if (obstacles.channels !== before.channels || obstacles.limited.size !== before.limited) continue
        if (obstacles.marks !== before.marks && lines.some((l) => enters(grid, l, (i) => slow[i]! > 0))) continue
        if (lines.some((l) => this.crossesBlocked(l))) continue
        if (this.router.walls.count !== before.walls && lines.some((l) => this.crossesWall(l))) continue
        // now it is known which wide fairways it goes along
        if (obstacles.fairways.follow(line)) {
          known = ''
          continue
        }
        const needed = drawing.needed(line, onNet)
        this.#found = true
        const prohibited = obstacles.closed.size > 0 && enters(grid, line, (i) => obstacles.closed.has(i))
        return {
          kind,
          line: needed,
          length: distances(needed).at(-1)!,
          clearOfRocks: obstacles.failed || !this.#opts.seamap ? null : radius,
          prohibited,
          forced: prohibited && through,
          passed: this.#canals?.passed(onNet, lines) ?? null,
        }
      }
    }
    return null
  }

  /** Nothing given up for it: too shallow water, the distance from rocks, a prohibited area. */
  noWorse(route: SuggestedRoute, than: SuggestedRoute): boolean {
    return !(route.prohibited && !than.prohibited) && (route.clearOfRocks ?? 0) >= (than.clearOfRocks ?? 0) && this.#shallow(route.line) <= this.#shallow(than.line) + 1
  }

  /** The way that is too shallow by no more than a coarse survey's slope beside land or water of unknown depth (`SLOPE_RED`), where it saves enough; null: it is none. */
  async overSlope(short: SuggestedRoute, best: SuggestedRoute, last: Last): Promise<SuggestedRoute | null> {
    if (!this.#onSlope(short.line, best.line)) return null
    // with the room the shortest one does without
    const ends = this.ends(THROUGH_RED, last)
    const way = typeof ends === 'string' ? null : await this.route('recommended', ends, THROUGH_RED, last)
    if (!way || way.prohibited || (way.clearOfRocks ?? 0) < (best.clearOfRocks ?? 0)) return null
    return best.length - way.length >= savesEnough(best.length) && this.#onSlope(way.line, best.line) ? way : null
  }

  /** Counted is what the way round does not lead through as well, as in a harbour. */
  #onSlope(line: [number, number][], round: [number, number][]): boolean {
    const { grid, isRed } = this.router
    const { width, height, depth, coarse, cellM } = grid
    const reach = Math.round(SLOPE_RED.near / cellM)
    const slope = (i: number) => {
      if (!coarse[i]) return false
      const [x, y] = [i % width, Math.floor(i / width)]
      for (let cy = Math.max(0, y - reach); cy <= Math.min(height - 1, y + reach); cy++) {
        for (let cx = Math.max(0, x - reach); cx <= Math.min(width - 1, x + reach); cx++) {
          const d = depth[cy * width + cx]!
          if (closed(d) || d === UNKNOWN) return true
        }
      }
      return false
    }
    return (this.#shallow(line) - this.#shallow(round)) * cellM <= SLOPE_RED.most && !enters(grid, line, (i) => isRed(i) && !slope(i))
  }

  /** How much of a line lies in too shallow water (cells). */
  #shallow = (line: [number, number][]) => this.#where(line, this.router.isRed)

  /** How much in water only just deep enough, or too shallow (cells). */
  tight = (line: [number, number][]) => this.#where(line, this.router.isTight)

  /** How much of a line leads through such cells (cells). */
  #where(line: [number, number][], is: (cell: number) => boolean): number {
    let sum = 0
    for (let k = 1; k < line.length; k++) {
      const { length, parts, cellAt } = legOver(this.router.grid, line[k - 1]!, line[k]!)
      for (let i = 0; i <= parts; i++) if (is(cellAt(i))) sum += length / (parts + 1)
    }
    return sum
  }

  /** Where a route starts and ends, with what is closed now. */
  ends(costs: Costs, { through }: Last): ReturnType<Router['ends']> {
    this.obstacles.through = through
    this.obstacles.price(costs)
    return this.router.ends(this.#asked[0]!, this.#asked[1]!, costs)
  }

  /** The ends (0: start, 1: end) that would lie much further off in deep enough water than with a way through too shallow water. */
  movedForDepth(last: Last): (0 | 1)[] {
    const [deep, any] = [this.ends(RECOMMENDED, last), this.ends(THROUGH_RED, last)]
    if (typeof deep === 'string' || typeof any === 'string') return []
    const off = (cell: number, end: 0 | 1) => distances([this.router.placeOf(this.#asked[end]), this.router.placeOf(cell)])[1]!
    return ([0, 1] as const).filter((end) => off(deep[end], end) - off(any[end], end) > MOVED_FOR_DEPTH_M)
  }

  /** The bridges too low and locks not worked that close the way: those on it if they were none. */
  async blockers(): Promise<Blocker[]> {
    if (!this.#canals) return []
    this.#canals.openAll()
    const last = { through: false, radii: [0] }
    const ends = this.ends(THROUGH_RED, last)
    const way = typeof ends === 'string' ? null : await this.route('recommended', ends, THROUGH_RED, last)
    if (!way?.passed) return []
    return closedOn(way).filter((b) => !b.closure)
  }

  /** The bridges too low and locks closed for good that a route goes round, where the way through them is much shorter. The last search: they stay open. */
  async detour(best: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<Detour | null> {
    const enough = savesEnough(best.length)
    if (!this.#canals || best.length - distances([best.line[0]!, best.line.at(-1)!])[1]! < enough) return null
    // each has to be worth it by itself
    this.#canals.openAll(SAVES.metres)
    this.obstacles.through = last.through
    this.obstacles.price(costs)
    const rough = this.router.search(ends[0], ends[1], costs)
    // most often there is none: one search instead of several
    if (!rough || best.length - this.#roughly(rough, costs).length < enough * 0.9) return null
    const way = await this.route('recommended', ends, costs, last)
    if (!way || best.length - way.length < enough || !this.noWorse(way, best)) return null
    const blockers = closedOn(way)
    // one out of service as well: the way is not this bridge's alone to open
    if (!blockers.length || blockers.length > MOST_BLOCKERS || blockers.some((b) => b.closure)) return null
    return { longer: best.length - way.length, blockers }
  }

  /** A path found, without a look at the tiles along it. */
  #roughly(path: NonNullable<ReturnType<Router['search']>>, costs: Costs): { line: [number, number][]; length: number } {
    const line = this.drawing.joined(this.drawing.pieces(path), (p) => this.#places(this.router.straighten(p, costs)))
    return { line, length: distances(line).at(-1)! }
  }

  /** Before any route: reads the tiles around both ends and along the shortest way. */
  async findChannels(from: number[], to: number[]): Promise<void> {
    if (!this.#opts.seamap) return
    for (const p of [from, to]) await this.obstacles.look([p as [number, number], p as [number, number]], CHANNELS_M.ends)
    if (this.obstacles.failed) return
    for (const end of [0, 1] as const) this.#ownSide(end, [from, to][end]!)
    const ends = this.ends(SHORTEST, LASTS[0]!)
    if (typeof ends === 'string') return
    const found = this.router.search(ends[0], ends[1], SHORTEST)
    if (found) await this.obstacles.look(this.#roughly(found, SHORTEST).line, CHANNELS_M.way)
  }

  /** A berth right behind a breakwater: its cell's middle may lie on the other side, so the nearest one on its own counts. */
  #ownSide(end: 0 | 1, place: number[]): void {
    const { grid, walls } = this.router
    const { x, y } = grid.positionOf(place[0]!, place[1]!)
    const apart = (cell: number) => {
      const p = this.router.positionOf(cell)
      return walls.crossed(x, y, p.x, p.y) ? Infinity : Math.hypot(p.x - x, p.y - y)
    }
    if (apart(this.#asked[end]) < Infinity) return
    let best = { cell: this.#asked[end], off: Infinity }
    for (let cy = Math.max(0, Math.floor(y) - 2); cy <= Math.min(grid.height - 1, y + 2); cy++) {
      for (let cx = Math.max(0, Math.floor(x) - 2); cx <= Math.min(grid.width - 1, x + 2); cx++) {
        const cell = cy * grid.width + cx
        const off = apart(cell)
        if (off < best.off) best = { cell, off }
      }
    }
    this.#asked[end] = best.cell
  }

  crossesWall(line: [number, number][]): boolean {
    const { grid, walls } = this.router
    const at = line.map((p) => grid.positionOf(...p))
    return at.some((q, k) => k > 0 && walls.crossed(at[k - 1]!.x, at[k - 1]!.y, q.x, q.y))
  }

  /** What the ways on the network cost now, with the bridges over open water (in cells). */
  #tollOf(onNet: number[][], lines: [number, number][][]): number {
    if (!this.#canals) return 0
    const { grid, barred, barredCost } = this.router
    let sum = 0
    for (const points of onNet) sum += this.#canals.costOf(points)
    for (const line of lines) {
      for (let k = 1; k < line.length; k++) {
        const { length, parts, cellAt } = legOver(grid, line[k - 1]!, line[k]!)
        for (let i = 0; i <= parts; i++) sum += (barredCost[barred[cellAt(i)]!]! * length) / (parts + 1)
      }
    }
    return sum
  }

  /** Whether a line enters a blocked cell outside a channel. */
  crossesBlocked(line: [number, number][]): boolean {
    const { blocked, channel } = this.router
    // the corner of a cell does not count: found again and again, no search would get clear of it (Helgoland)
    return enters(this.router.grid, line, (i) => !!blocked[i] && !channel[i], 0.5)
  }
}
