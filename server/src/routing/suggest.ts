import { distances, part } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import type { RegisterObject } from '../registers/register.ts'
import { cardinalsIn, safeWaterIn, type Cardinal } from '../seamap/channels.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import type { GetSeamap } from '../seascape/along.ts'
import type { SeascapeTiles } from '../seascape/tiles.ts'
import { Canals, type Passed } from './canals.ts'
import { Drawing, enters, legOver } from './draw.ts'
import { areaAround, depthGrid, type Area, type Grid } from './grid.ts'
import { Obstacles } from './obstacles.ts'
import { Router } from './router.ts'
import { atHighWater } from './highwater.ts'
import { CHANNELS_M, LASTS, MOST_SEARCHES, MOST_WITH_CANALS, MOVED_FOR_DEPTH_M, MARK_ROW, RECOMMENDED, SAFE_WATER, SAVES, SHORTEST, THROUGH_RED, TILE_BUFFER_M, type Costs, type Last } from './rules.ts'

/**
 * Suggested routes on open water (release 0.33, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible, also to a harbour
 * only reached at high water, rather than to deep water elsewhere (`MOVED_FOR_DEPTH_M`). Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land and breakwaters, the wrong side of cardinal marks and areas with entry prohibited; round those with entry restricted where that is not far (a firing range, open at times, is crossed). Where the depths show no way, it follows channels marked in red and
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
  | { status: 'ok' | 'shallow'; routes: SuggestedRoute[]; moved: [number, number]; /** Worked out for high water: a harbour too shallow at the lowest tide (highwater.ts). */ highWater?: true }
  /** no_way: separate waters (a dam, a bridge too low, a lock not worked: `blockers`); no_water: none near an end; too_far: beyond the largest area. */
  | { status: 'no_way' | 'no_water' | 'too_far'; blockers?: Blocker[] }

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
export async function suggestOn(grid: Grid, from: number[], to: number[], opts: Omit<SuggestOptions, 'tiles' | 'waterways' | 'register'>, canals: Tile[] | null = null, register?: RegisterObject[], raised = false): Promise<Suggestion> {
  const router = new Router(grid, opts.draft)
  const asked: [number, number] = [grid.cellAt(from[0]!, from[1]!), grid.cellAt(to[0]!, to[1]!)]
  if (asked[0] < 0 || asked[1] < 0) return { status: 'too_far' }
  let nothing: 'no_way' | 'no_water' = 'no_way'
  /** A line from cell to cell, its ends exactly where they were asked for unless they had to be moved. */
  const places = (cells: number[]): [number, number][] =>
    cells.map((cell, i) => {
      const end = i === 0 ? 0 : i === cells.length - 1 ? 1 : null
      return end !== null && cell === asked[end] ? ([from, to][end]!.slice(0, 2) as [number, number]) : grid.placeOf(cell)
    })
  const network = canals ? new Canals(router, canals, { airHeight: opts.airHeight ?? null, beam: opts.beam ?? null }, register) : null
  const search = new Search(router, opts, places, asked, network, cardinalsIn(canals ?? [], WATERWAYS_ZOOM))
  await search.findChannels(from, to)
  // rather through shallow water than right past rocks or through an area with entry prohibited (sailor review, 2026-12-24: Stralsund to Vitte)
  for (const last of LASTS) {
    const tidal = search.movedForDepth(last)
    for (const costs of tidal.length ? [THROUGH_RED, RECOMMENDED] : [RECOMMENDED, THROUGH_RED]) {
      const ends = search.ends(costs, last)
      nothing = ends === 'none' ? 'no_water' : 'no_way'
      if (typeof ends === 'string') continue
      const found = await search.route('recommended', ends, costs, last)
      if (!found) continue
      if (tidal.length && costs === THROUGH_RED && !raised) {
        const high = atHighWater(grid, found.line, tidal.map((end) => found.line.at(-end)!), opts.draft)
        const there = high && (await suggestOn(high, from, to, opts, canals, register, true))
        // at the lowest tide it stays too shallow
        if (there && 'routes' in there) return { ...there, status: 'shallow', highWater: true }
      }
      const best = await search.pastSafeWater(await search.unwoven(found, ends, costs, last), ends, costs, last)
      const routes = [best]
      const enough = Math.max(SAVES.metres, best.length * SAVES.share)
      // straight across land it would not save enough: not looked for
      const least = distances([best.line[0]!, best.line.at(-1)!])[1]! * 0.99
      const short = best.length - least < enough ? null : await search.route('shortest', ends, SHORTEST, last)
      if (short && best.length - short.length >= enough) routes.push(short)
      const moved = (end: 0 | 1, place: number[]) => (ends[end] === asked[end] ? 0 : distances([place, router.placeOf(ends[end])])[1]!)
      return { status: costs === RECOMMENDED ? 'ok' : 'shallow', routes, moved: [moved(0, from), moved(1, to)] }
    }
  }
  const blockers = nothing === 'no_way' ? await search.blockers() : []
  return { status: nothing, ...(blockers.length ? { blockers } : {}) }
}

/** Routes one after the other as one. */
function together(routes: SuggestedRoute[]): SuggestedRoute {
  const passed = routes.map((r) => r.passed).filter((p) => p !== null)
  const clear = routes.map((r) => r.clearOfRocks).filter((c) => c !== null)
  return {
    kind: 'recommended',
    line: routes.flatMap((r, k) => (k ? r.line.slice(1) : r.line)),
    length: routes.reduce((sum, r) => sum + r.length, 0),
    clearOfRocks: clear.length < routes.length ? null : Math.min(...clear),
    prohibited: routes.some((r) => r.prohibited),
    passed:
      passed.length < routes.length
        ? null
        : {
            canals: passed.reduce((sum, p) => sum + p.canals, 0),
            narrow: passed.reduce((sum, p) => sum + p.narrow, 0),
            locks: passed.flatMap((p) => p.locks),
            bridges: passed.flatMap((p) => p.bridges),
            closedLocks: passed.flatMap((p) => p.closedLocks),
          },
  }
}

/** The searches between two places, each again until its line is clear of what the tiles along it show. */
class Search {
  readonly #router: Router
  readonly #opts: Omit<SuggestOptions, 'tiles' | 'waterways'>
  readonly #canals: Canals | null
  readonly #obstacles: Obstacles
  readonly #drawing: Drawing
  /** The places asked for, as cells. */
  readonly #asked: [number, number]
  readonly #places: (cells: number[]) => [number, number][]

  constructor(router: Router, opts: Omit<SuggestOptions, 'tiles' | 'waterways'>, places: (cells: number[]) => [number, number][], asked: [number, number], canals: Canals | null, marks: Cardinal[]) {
    this.#router = router
    this.#opts = opts
    this.#places = places
    this.#asked = asked
    this.#canals = canals
    this.#obstacles = new Obstacles(router, opts, asked, canals, marks)
    this.#drawing = new Drawing(router, this.#obstacles, places, canals)
  }

  /** The way between two cells, searched again until it is clear of what the tiles along it show. */
  async route(kind: SuggestedRoute['kind'], ends: [number, number], costs: Costs, { through, radii }: Last): Promise<SuggestedRoute | null> {
    const [obstacles, drawing, { grid, slow }] = [this.#obstacles, this.#drawing, this.#router]
    if (through && !obstacles.closed.size) return null
    obstacles.through = through
    for (const radius of radii) {
      for (let k = 0; k < (this.#canals ? MOST_WITH_CANALS : MOST_SEARCHES); k++) {
        this.#opts.signal?.throwIfAborted()
        obstacles.block(radius, ends, costs)
        const found = this.#router.search(ends[0], ends[1], costs)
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
        const before = { toll: this.#tollOf(onNet, lines), channels: obstacles.channels, limited: obstacles.limited.size, marks: obstacles.marks, walls: this.#router.walls.count }
        await obstacles.look(line, TILE_BUFFER_M)
        for (const points of onNet) this.#canals!.checkAlong(points)
        obstacles.block(radius, ends, costs)
        // what the tiles showed may lead elsewhere: once more
        if (this.#tollOf(onNet, lines) > before.toll + 1) continue
        if (obstacles.channels !== before.channels || obstacles.limited.size !== before.limited) continue
        if (obstacles.marks !== before.marks && lines.some((l) => enters(grid, l, (i) => slow[i]! > 0))) continue
        if (lines.some((l) => this.#crossesBlocked(l))) continue
        if (this.#router.walls.count !== before.walls && lines.some((l) => this.#crossesWall(l))) continue
        const needed = drawing.needed(line, onNet)
        return {
          kind,
          line: needed,
          length: distances(needed).at(-1)!,
          clearOfRocks: obstacles.failed || !this.#opts.seamap ? null : radius,
          prohibited: obstacles.closed.size > 0 && enters(grid, line, (i) => obstacles.closed.has(i)),
          passed: this.#canals?.passed(onNet, lines) ?? null,
        }
      }
    }
    return null
  }

  /** The same route on one side of a row of marks it weaves through (`MARK_ROW`), where there is such a way. */
  async unwoven(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    const before = obstacles.woven
    let best = found
    // another row may lie beside the new line
    for (let k = 0; k < 3; k++) {
      const rows = obstacles.wovenBy(best.line)
      if (!rows.length) break
      const known = obstacles.woven
      obstacles.woven = [...known, ...rows]
      const other = await this.route('recommended', ends, costs, last)
      if (!other || !this.#noWorse(other, best) || other.length > found.length + MARK_ROW.longer || this.#weaves(other.line) >= this.#weaves(best.line)) {
        obstacles.woven = known
        break
      }
      best = other
    }
    if (best === found) obstacles.woven = before
    return best
  }

  /** How many legs between marks of a row a line crosses that it would better not. */
  #weaves(line: [number, number][]): number {
    const obstacles = this.#obstacles
    const known = obstacles.woven
    obstacles.woven = []
    const n = obstacles.wovenBy(line).length
    obstacles.woven = known
    return n
  }

  /** Nothing given up for it: too shallow water, the distance from rocks, a prohibited area. */
  #noWorse(route: SuggestedRoute, than: SuggestedRoute): boolean {
    return !(route.prohibited && !than.prohibited) && (route.clearOfRocks ?? 0) >= (than.clearOfRocks ?? 0) && this.#shallow(route.line) <= this.#shallow(than.line) + 1
  }

  /** The same route by way of the safe water marks near its ends (`SAFE_WATER`). */
  async pastSafeWater(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const { grid } = this.#router
    const { off, within, least, longer, beside } = SAFE_WATER
    // each between two cells: the ends and the marks passed so far
    let legs = [{ from: ends[0], to: ends[1], route: found }]
    for (const mark of safeWaterIn(this.#obstacles.read)) {
      const whole = legs.reduce((sum, l) => sum + l.route.length, 0)
      let near = { off: Infinity, leg: 0, along: 0, place: mark as number[] }
      let before = 0
      legs.forEach(({ route }, leg) => {
        const along = distances(route.line)
        for (let at = 0; at <= route.length; at += grid.cellM / 2) {
          const place = part(route.line, along, at, at)[0]!
          const d = distances([place, mark])[1]!
          if (d < near.off) near = { off: d, leg, along: before + at, place }
        }
        before += route.length
      })
      const rest = Math.min(near.along, whole - near.along)
      if (near.off < off[0] || near.off > off[1] || rest < least || rest > within) continue
      const share = beside / near.off
      const cell = grid.cellAt(mark[0] + (near.place[0]! - mark[0]) * share, mark[1] + (near.place[1]! - mark[1]) * share)
      const old = legs[near.leg]!
      if (cell < 0 || cell === old.from || cell === old.to || !this.#router.costOf(cell, costs)) continue
      const there = await this.route('recommended', [old.from, cell], costs, last)
      const on = there && (await this.route('recommended', [cell, old.to], costs, last))
      if (!on || there.length + on.length - old.route.length > longer * rest) continue
      if (!this.#noWorse(together([there, on]), old.route)) continue
      legs = legs.toSpliced(near.leg, 1, { from: old.from, to: cell, route: there }, { from: cell, to: old.to, route: on })
    }
    return legs.length > 1 ? together(legs.map((l) => l.route)) : found
  }

  /** How much of a line lies in too shallow water (cells). */
  #shallow(line: [number, number][]): number {
    let sum = 0
    for (let k = 1; k < line.length; k++) {
      const { length, parts, cellAt } = legOver(this.#router.grid, line[k - 1]!, line[k]!)
      for (let i = 0; i <= parts; i++) if (this.#router.isRed(cellAt(i))) sum += length / (parts + 1)
    }
    return sum
  }

  /** Where a route starts and ends, with what is closed now. */
  ends(costs: Costs, { through }: Last): ReturnType<Router['ends']> {
    this.#obstacles.through = through
    this.#obstacles.price(costs)
    return this.#router.ends(this.#asked[0]!, this.#asked[1]!, costs)
  }

  /** The ends (0: start, 1: end) that would lie much further off in deep enough water than with a way through too shallow water. */
  movedForDepth(last: Last): (0 | 1)[] {
    const [deep, any] = [this.ends(RECOMMENDED, last), this.ends(THROUGH_RED, last)]
    if (typeof deep === 'string' || typeof any === 'string') return []
    const off = (cell: number, end: 0 | 1) => distances([this.#router.placeOf(this.#asked[end]), this.#router.placeOf(cell)])[1]!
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
    const { bridges, closedLocks } = way.passed
    return [...bridges.filter((b) => b.verdict === 'tooLow').map(({ name, clearance }) => ({ kind: 'bridge' as const, name, clearance })), ...closedLocks.map(({ name }) => ({ kind: 'lock' as const, name, clearance: null }))]
  }

  /** Before any route: reads the tiles around both ends and along the shortest way. */
  async findChannels(from: number[], to: number[]): Promise<void> {
    if (!this.#opts.seamap) return
    for (const p of [from, to]) await this.#obstacles.look([p as [number, number], p as [number, number]], CHANNELS_M.ends)
    if (this.#obstacles.failed) return
    for (const end of [0, 1] as const) this.#ownSide(end, [from, to][end]!)
    const ends = this.ends(SHORTEST, LASTS[0]!)
    if (typeof ends === 'string') return
    const found = this.#router.search(ends[0], ends[1], SHORTEST)
    if (found) await this.#obstacles.look(this.#drawing.joined(this.#drawing.pieces(found), (p) => this.#places(this.#router.straighten(p, SHORTEST))), CHANNELS_M.way)
  }

  /** A berth right behind a breakwater: its cell's middle may lie on the other side, so the nearest one on its own counts. */
  #ownSide(end: 0 | 1, place: number[]): void {
    const { grid, walls } = this.#router
    const { x, y } = grid.positionOf(place[0]!, place[1]!)
    const apart = (cell: number) => {
      const p = this.#router.positionOf(cell)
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

  #crossesWall(line: [number, number][]): boolean {
    const { grid, walls } = this.#router
    const at = line.map((p) => grid.positionOf(...p))
    return at.some((q, k) => k > 0 && walls.crossed(at[k - 1]!.x, at[k - 1]!.y, q.x, q.y))
  }

  /** What the ways on the network cost now, with the bridges over open water (in cells). */
  #tollOf(onNet: number[][], lines: [number, number][][]): number {
    if (!this.#canals) return 0
    const { grid, barred, barredCost } = this.#router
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
  #crossesBlocked(line: [number, number][]): boolean {
    const { blocked, channel } = this.#router
    // the corner of a cell does not count: found again and again, no search would get clear of it (Helgoland)
    return enters(this.#router.grid, line, (i) => !!blocked[i] && !channel[i], 0.5)
  }
}
