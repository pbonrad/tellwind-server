import { distances, part, nearestOn } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import type { Closure, Listing } from '../registers/register.ts'
import { cardinalsIn, safeWaterIn, wideFairwaysIn, type Cardinal, type Lateral } from '../seamap/channels.ts'
import { fairwayCells } from '../seamap/fairway-areas.ts'
import { schemesIn } from '../seamap/schemes.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import type { GetSeamap } from '../seascape/along.ts'
import { UNKNOWN, type SeascapeTiles } from '../seascape/tiles.ts'
import { Canals, type Passed } from './canals.ts'
import type { WideLeg } from './fairways.ts'
import { Drawing, enters, legOver } from './draw.ts'
import { areaAround, closed, depthGrid, type Area, type Grid } from './grid.ts'
import { Obstacles } from './obstacles.ts'
import { Router } from './router.ts'
import { Schemes } from './schemes.ts'
import { passedBehind, type Behind } from './sides.ts'
import { atHighWater } from './highwater.ts'
import { BAR, CHANNELS_M, LASTS, LEFT, MOST_SEARCHES, MOST_WITH_CANALS, MOVED_FOR_DEPTH_M, MARK_ROW, MARK_SIDE, OVER_BAR, RECOMMENDED, SAFE_WATER, SCHEME, savesEnough, MOST_BLOCKERS, SAVES, SHORTEST, SLOPE_RED, THROUGH_RED, TILE_BUFFER_M, type Costs, type Last } from './rules.ts'

/**
 * Suggested routes on open water (release 0.33, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible, also to a harbour
 * only reached at high water, rather than to deep water elsewhere (`MOVED_FOR_DEPTH_M`). Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land and breakwaters, the wrong side of cardinal marks and areas with entry prohibited; round those with entry restricted where that is not far (a firing range, open at times, is crossed). Where the depths show no way, it follows channels marked in red and
 * green (seamap/channels.ts, owner's decision 2026-12-24). What is tight or too shallow is not said here: "On the way" does, for the line as it is.
 * Through locks, canals and under bridges it goes on over the network of canals.ts (release 0.34).
 * What is out of service now by an official register closes its way for the first route; the way through is offered beside it where it is
 * much shorter (owner's decision 2026-12-27). A long way round because of a bridge too low or a closed lock is explained (`Detour`).
 * A suggestion to check on a chart, never for navigation: no tide, no traffic schemes.
 */
export interface SuggestedRoute {
  /** round and short: the way round something out of service, and the one through it; or round a coarse survey's slope beside land, and over it. */
  kind: 'recommended' | 'shortest' | 'round' | 'short'
  line: [number, number][]
  /** m */
  length: number
  /** Mapped rocks: how far it keeps from them (m; 0: no clear way), null: they could not be looked up. */
  clearOfRocks: number | null
  /** It goes through an area with entry prohibited: there was no way else. */
  prohibited: boolean
  /** Through one the places asked for do not lie in themselves, as the last resort: another search may know a way round. */
  forced?: boolean
  /** Canals, locks and bridges on it; null: they could not be looked up. */
  passed: Passed | null
}

export type Suggestion =
  /** shallow: no way without too shallow water. `moved`: how far each end lies from where it was asked for (m). */
  | { status: 'ok' | 'shallow'; routes: SuggestedRoute[]; moved: [number, number]; detour?: Detour }
  /** no_way: separate waters (a dam, a bridge too low, a lock not worked: `blockers`); no_water: none near an end; too_far: beyond the largest area. */
  | { status: 'no_way' | 'no_water' | 'too_far'; blockers?: Blocker[] }

/** What closes the way: a bridge too low, or a lock not worked for boats passing through or too narrow. */
export interface Blocker {
  kind: 'bridge' | 'lock'
  name: string | null
  clearance: number | null
  /** Out of service now; null: for good. */
  closure: Closure | null
  /** [lon, lat] */
  at: [number, number]
}

/** Why the first route is so long: what closes the shorter way, and how much further round it is (m). */
export interface Detour {
  longer: number
  blockers: Blocker[]
}

/** What on a route is closed: out of service now, or (when looked for) closed for good. */
export function closedOn({ passed }: Pick<SuggestedRoute, 'passed'>): Blocker[] {
  if (!passed) return []
  return [
    ...passed.bridges.filter((b) => b.verdict === 'tooLow' || b.closure).map(({ name, clearance, closure, at }) => ({ kind: 'bridge' as const, name, clearance, closure, at })),
    ...passed.closedLocks.map(({ name, closure, at }) => ({ kind: 'lock' as const, name, clearance: null, closure, at })),
  ]
}

export interface SuggestOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by id; none: rocks and the map's land are not checked. */
  seamap?: GetSeamap | undefined
  /** Those of a whole area at zoom 11, for the canals; none: open water only. */
  waterways?: GetSeamap | undefined
  /** The bridges and locks of official registers in a box (west, south, east, north), with the canals. */
  register?: ((box: [number, number, number, number]) => Promise<Listing[]>) | undefined
  /** The boat's draft (m). */
  draft: number
  /** m; null or left out: not known. */
  airHeight?: number | null
  beam?: number | null
  signal?: AbortSignal | undefined
  /** The way so far, from `from` to `to`, to look at meanwhile: each line of the first search, then those a later step has taken. Nothing depends on it. */
  sofar?: ((line: [number, number][]) => void) | undefined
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

type OnGrid = Omit<SuggestOptions, 'tiles' | 'waterways' | 'register'>
/** `back`: the boat goes from `to` to `from`. */
type OneWay = OnGrid & { back: boolean }

/**
 * The same on a grid that is there (tests). `canals`: the Seamap tiles of its area at zoom 11. A route is saved once and sailed both ways (owner, 2026-12-28), so there and back it is the same line:
 * always worked out from its western end. Only the traffic in a separation scheme tells the two apart.
 */
export async function suggestOn(grid: Grid, from: number[], to: number[], opts: OnGrid, canals: Tile[] | null = null, register?: Listing[]): Promise<Suggestion> {
  const back = from[0]! > to[0]! || (from[0] === to[0] && from[1]! > to[1]!)
  if (!back) return fromWest(grid, from, to, { ...opts, back }, canals, register)
  const found = await fromWest(grid, to, from, { ...opts, back, sofar: opts.sofar && ((line) => opts.sofar!(line.toReversed())) }, canals, register)
  if (!('routes' in found)) return found.blockers ? { ...found, blockers: found.blockers.toReversed() } : found
  const { detour, moved } = found
  return { ...found, routes: found.routes.map(turned), moved: [moved[1], moved[0]], ...(detour ? { detour: { ...detour, blockers: detour.blockers.toReversed() } } : {}) }
}

/** The same route the other way. */
function turned(route: SuggestedRoute): SuggestedRoute {
  const { passed: p, line } = route
  return { ...route, line: line.toReversed(), passed: p && { ...p, locks: p.locks.toReversed(), bridges: p.bridges.toReversed(), closedLocks: p.closedLocks.toReversed() } }
}

async function fromWest(grid: Grid, from: number[], to: number[], opts: OneWay, canals: Tile[] | null, register: Listing[] | undefined): Promise<Suggestion> {
  const through = await searchOn(grid, from, to, opts, canals, register, false)
  const short = 'routes' in through.found ? through.found.routes[0]! : null
  const blockers = short ? closedOn(short) : []
  // nothing out of service on it: the usual case, without a second search
  if (!short || !blockers.length) return explained(through)
  const round = await searchOn(grid, from, to, opts, canals, register, true)
  /** From somewhere else, as on the far side of the closed bridge, it is no way round. */
  const elsewhere = ({ line }: SuggestedRoute) => [0, -1].some((end) => distances([line.at(end)!, short.line.at(end)!])[1]! > grid.cellM)
  // no way round, or only through too shallow water
  if (!('routes' in round.found) || (round.found.status === 'shallow' && through.found.status === 'ok') || elsewhere(round.found.routes[0]!)) return { ...through.found, routes: [{ ...short, kind: 'short' }] } as Suggestion
  const best = round.found.routes[0]!
  const longer = best.length - short.length
  if (longer < savesEnough(best.length) || blockers.length > MOST_BLOCKERS) return explained(round)
  return { ...round.found, routes: [{ ...best, kind: 'round' }, { ...short, kind: 'short' }], detour: { longer, blockers } }
}

interface Searched {
  found: Suggestion
  /** What a single route goes round for good; looked for only when it is the answer. */
  detour?: () => Promise<Detour | null>
}

async function explained({ found, detour }: Searched): Promise<Suggestion> {
  const why = 'routes' in found && found.routes.length === 1 ? await detour?.() : null
  return why ? ({ ...found, detour: why } as Suggestion) : found
}

/** `closing`: nothing out of service is passed. */
async function searchOn(grid: Grid, from: number[], to: number[], opts: OneWay, canals: Tile[] | null, register: Listing[] | undefined, closing: boolean, raised = false): Promise<Searched> {
  const router = new Router(grid, opts.draft)
  router.schemes = canals && Schemes.on(grid, schemesIn(canals, WATERWAYS_ZOOM), opts.back)
  const asked: [number, number] = [grid.cellAt(from[0]!, from[1]!), grid.cellAt(to[0]!, to[1]!)]
  if (asked[0] < 0 || asked[1] < 0) return { found: { status: 'too_far' } }
  let nothing: 'no_way' | 'no_water' = 'no_way'
  /** A line from cell to cell, its ends exactly where they were asked for unless they had to be moved. */
  const places = (cells: number[]): [number, number][] =>
    cells.map((cell, i) => {
      const end = i === 0 ? 0 : i === cells.length - 1 ? 1 : null
      return end !== null && cell === asked[end] ? ([from, to][end]!.slice(0, 2) as [number, number]) : grid.placeOf(cell)
    })
  const network = canals ? new Canals(router, canals, { airHeight: opts.airHeight ?? null, beam: opts.beam ?? null }, register, closing) : null
  const search = new Search(router, opts, places, asked, network, cardinalsIn(canals ?? [], WATERWAYS_ZOOM), canals && wideFairwaysIn(canals, WATERWAYS_ZOOM), canals ? fairwayCells(canals, WATERWAYS_ZOOM, grid) : new Set())
  await search.findChannels(from, to)
  // rather through shallow water than right past rocks or through an area with entry prohibited (sailor review, 2026-12-24: Stralsund to Vitte)
  for (const last of LASTS) {
    const tidal = search.movedForDepth(last)
    for (const costs of tidal.length ? [THROUGH_RED, RECOMMENDED] : [RECOMMENDED, THROUGH_RED]) {
      const ends = search.ends(costs, last)
      nothing = ends === 'none' ? 'no_water' : 'no_way'
      if (typeof ends === 'string') continue
      const crossing = await search.route('recommended', ends, costs, last)
      if (!crossing) continue
      const found = await search.roundSchemes(crossing, ends, costs, last)
      if (found !== crossing) opts.sofar?.(found.line)
      if (tidal.length && costs === THROUGH_RED && !raised) {
        const high = atHighWater(grid, found.line, tidal.map((end) => found.line.at(-end)!), opts.draft)
        const there = high && (await searchOn(high, from, to, opts, canals, register, closing, true))
        // a harbour too shallow at the lowest tide (highwater.ts): so it stays then
        if (there && 'routes' in there.found) return { ...there, found: { ...there.found, status: 'shallow' } }
      }
      let best = found
      for (const step of ['clearOfBars', 'unwoven', 'roundRows', 'unwoven', 'staying', 'rightSide', 'tidied', 'pastSafeWater'] as const) {
        const next = await search[step](best, ends, costs, last)
        if (next !== best) opts.sofar?.(next.line)
        best = next
      }
      const routes = [best]
      const enough = savesEnough(best.length)
      // straight across land it would not save enough: not looked for
      const least = distances([best.line[0]!, best.line.at(-1)!])[1]! * 0.99
      const shortest = best.length - least < enough ? null : await search.route('shortest', ends, SHORTEST, last)
      // a skipper may cut across a bar, but it is not suggested, not as the shortest way either (owner, 2026-12-31)
      const short = shortest && !search.overBarAgain(shortest, best) ? shortest : null
      if (short && best.length - short.length >= enough) {
        const over = costs === RECOMMENDED ? await search.overSlope(short, best, last) : null
        if (over) routes.splice(0, 1, { ...over, kind: 'short' }, { ...best, kind: 'round' })
        else routes.push(short)
      }
      const moved = (end: 0 | 1, place: number[]) => (ends[end] === asked[end] ? 0 : distances([place, router.placeOf(ends[end])])[1]!)
      return {
        found: { status: costs === RECOMMENDED ? 'ok' : 'shallow', routes, moved: [moved(0, from), moved(1, to)] },
        detour: () => search.detour(best, ends, costs, last),
      }
    }
  }
  const blockers = nothing === 'no_way' && !closing ? await search.blockers() : []
  return { found: { status: nothing, ...(blockers.length ? { blockers } : {}) } }
}

/** By how much a line changes its course, all corners together (degrees). */
function turning(line: [number, number][]): number {
  const across = Math.cos((line[0]![1] * Math.PI) / 180)
  const courses = line.slice(1).map((b, k) => Math.atan2((b[0] - line[k]![0]) * across, b[1] - line[k]![1]))
  return courses.slice(1).reduce((sum, c, k) => sum + Math.abs(Math.atan2(Math.sin(c - courses[k]!), Math.cos(c - courses[k]!))), 0) * (180 / Math.PI)
}

/** Routes one after the other as one. */
export function together(routes: SuggestedRoute[]): SuggestedRoute {
  const passed = routes.map((r) => r.passed).filter((p) => p !== null)
  const clear = routes.map((r) => r.clearOfRocks).filter((c) => c !== null)
  return {
    kind: 'recommended',
    line: routes.flatMap((r, k) => (k ? r.line.slice(1) : r.line)),
    length: routes.reduce((sum, r) => sum + r.length, 0),
    clearOfRocks: clear.length < routes.length ? null : Math.min(...clear),
    prohibited: routes.some((r) => r.prohibited),
    forced: routes.some((r) => r.forced),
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
  /** A whole route is there: the lines of later searches are only tried. */
  #found = false

  constructor(router: Router, opts: Omit<SuggestOptions, 'tiles' | 'waterways'>, places: (cells: number[]) => [number, number][], asked: [number, number], canals: Canals | null, marks: Cardinal[], fairways: WideLeg[] | null, inFairways: Set<number>) {
    this.#router = router
    this.#opts = opts
    this.#places = places
    this.#asked = asked
    this.#canals = canals
    this.#obstacles = new Obstacles(router, opts, asked, canals, marks, fairways, inFairways)
    this.#drawing = new Drawing(router, this.#obstacles, places, canals)
  }

  /** The way between two cells, searched again until it is clear of what the tiles along it show. */
  async route(kind: SuggestedRoute['kind'], ends: [number, number], costs: Costs, { through, radii }: Last): Promise<SuggestedRoute | null> {
    const [obstacles, drawing, { grid, slow }] = [this.#obstacles, this.#drawing, this.#router]
    if (through && !obstacles.closed.size) return null
    obstacles.through = through
    for (const radius of radii) {
      /** What the round before knew and drew. */
      let known = ''
      for (let k = 0; k < (this.#canals ? MOST_WITH_CANALS : MOST_SEARCHES); k++) {
        this.#opts.signal?.throwIfAborted()
        obstacles.block(radius, ends, costs)
        const state = this.#router.state(ends[0], ends[1], costs)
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
        // the same line from the same knowledge as the round before: no further one leads elsewhere either (out of Split, 2026-12-31: 25 of them)
        const now = JSON.stringify([state, obstacles.read.length, obstacles.failed, obstacles.marks, line])
        if (now === known) break
        known = now
        if (!this.#found) this.#opts.sofar?.(line)
        const before = { toll: this.#tollOf(onNet, lines), channels: obstacles.channels, limited: obstacles.limited.size, marks: obstacles.marks, lanes: this.#router.lanes, walls: this.#router.walls.count }
        await obstacles.look(line, TILE_BUFFER_M)
        for (const points of onNet) this.#canals!.checkAlong(points)
        obstacles.block(radius, ends, costs)
        // what the tiles showed may lead elsewhere: once more
        if (this.#tollOf(onNet, lines) > before.toll + 1) continue
        if (this.#router.lanes !== before.lanes) continue
        if (obstacles.channels !== before.channels || obstacles.limited.size !== before.limited) continue
        if (obstacles.marks !== before.marks && lines.some((l) => enters(grid, l, (i) => slow[i]! > 0))) continue
        if (lines.some((l) => this.#crossesBlocked(l))) continue
        if (this.#router.walls.count !== before.walls && lines.some((l) => this.#crossesWall(l))) continue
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

  /** The same route round the traffic separation schemes it crosses, each where that is hardly longer (`SCHEME`); those stay closed. */
  async roundSchemes(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const { schemes } = this.#router
    let best = found
    for (const scheme of schemes?.crossedBy(found.line) ?? []) {
      schemes!.closed.add(scheme)
      const round = await this.route('recommended', ends, costs, last)
      if (round && this.#noWorse(round, found) && round.length <= found.length + Math.min(found.length * SCHEME.share, SCHEME.longer)) best = round
      else schemes!.closed.delete(scheme)
    }
    return best
  }

  /** The same route out by the buoyed channel rather than over the bar beside it (`BAR`), where there is such a way; the dearer the bar, the further round. */
  async clearOfBars(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    const was = obstacles.bars.along(found.line)
    if (was.bar < BAR.least) return found
    for (const dear of OVER_BAR) {
      obstacles.overBar = dear
      const other = await this.route('recommended', ends, costs, last)
      if (!other || other.length > found.length + BAR.longer || !this.#noWorse(other, found)) continue
      const is = obstacles.bars.along(other.line)
      // the steps after this one keep off it as well
      if (is.bar <= was.bar * BAR.share && is.marked >= was.marked + BAR.marked) return this.#toTheLast(other, ends, costs, last)
    }
    obstacles.overBar = null
    return found
  }

  /** Whether a route leads over the bar the other one was searched again for. */
  overBarAgain(route: SuggestedRoute, best: SuggestedRoute): boolean {
    const { overBar, bars } = this.#obstacles
    return overBar !== null && bars.along(route.line).bar > bars.along(best.line).bar + BAR.least
  }

  /** The same route past the last buoys of the channel it goes out by, not between two of a row before (`Bars.left`). */
  async #toTheLast(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    // more marks are known with each line
    const rows = () => obstacles.bars.rows([...obstacles.laterals.values()])
    const left = (line: [number, number][]) => obstacles.bars.left(line, rows())
    const before = obstacles.round
    const { bar } = obstacles.bars.along(found.line)
    let best = found
    let [least, now] = [left(found.line).length, found]
    let known = before
    for (let k = 0; k < BAR.looks; k++) {
      // the whole row, or it only slips out by the gap beside
      const row = new Set(left(now.line).flat())
      const all = rows()
      for (const m of row) for (const [a, b] of all) if (a === m || b === m) row.add(a).add(b)
      const pairs = all.filter(([a, b]) => row.has(a) && row.has(b) && !obstacles.round.some(([c, d]) => a === c && b === d))
      if (!pairs.length) break
      obstacles.round = [...obstacles.round, ...pairs]
      const other = await this.route('recommended', ends, costs, last)
      if (!other || other.length > found.length + BAR.last) break
      now = other
      if (left(other.line).length < least && this.#noWorse(other, found) && obstacles.bars.along(other.line).bar <= bar + BAR.least) [best, least, known] = [other, left(other.line).length, obstacles.round]
    }
    obstacles.round = known
    return best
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
      if (!other || !this.#noWorse(other, best) || other.length > found.length + MARK_ROW.longer || this.#weaves(other.line) >= this.#weaves(best.line) || this.#longRows(other.line).length > this.#longRows(best.line).length) {
        obstacles.woven = known
        break
      }
      best = other
    }
    if (best === found) obstacles.woven = before
    return best
  }

  /** The same route round the rows of marks it crosses, each once, where there is a way hardly longer: what they stand round is not cut across (the Vrouwezand before Stavoren, 2026-12-28). */
  async roundRows(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    let best = found
    const tried = new Set<string>()
    const key = (m: { place: [number, number] }) => m.place.join()
    for (let n = 0; n < MARK_ROW.rows; n++) {
      const row = this.#longRows(best.line).filter((pairs) => !pairs.some(([a]) => tried.has(key(a)))).sort((a, b) => b.length - a.length)[0]
      if (!row) break
      const known = obstacles.round
      const most = found.length + Math.min(MARK_ROW.most, Math.max(MARK_ROW.longer, found.length * MARK_ROW.round))
      let pairs = row
      let fine: SuggestedRoute | null = null
      // more of the row is known with each line
      for (let k = 0; k < MARK_ROW.looks; k++) {
        for (const p of pairs) for (const m of p) tried.add(key(m))
        obstacles.round = [...obstacles.round, ...pairs]
        const other = await this.route('recommended', ends, costs, last)
        if (!other || other.length > most) break
        const on = obstacles.rowsAcross(other.line).find((r) => r.some(([a, b]) => tried.has(key(a)) || tried.has(key(b))) && r.some(([a]) => !tried.has(key(a))))
        if (!on) {
          if (this.#noWorse(other, best) && this.#tight(other.line) <= this.#tight(best.line) + 1 && !obstacles.rowsAcross(other.line).some((r) => r.some(([a]) => row.some(([b]) => a === b))) && this.#longRows(other.line).length <= this.#longRows(best.line).length && this.#weaves(other.line, MARK_ROW.least) <= this.#weaves(best.line, MARK_ROW.least)) fine = other
          break
        }
        pairs = on
      }
      if (fine) {
        // the others it goes round now as well: no later search is to go back across them
        obstacles.round = [...obstacles.round, ...this.#longRows(best.line).flat()]
        best = fine
      }
      else obstacles.round = known
    }
    return best
  }

  /** The same route inside the mapped fairways it leaves for a short cut (`LEFT`), each where there is such a way. */
  async staying(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    let best = found
    const left = (line: [number, number][]) => obstacles.fairways.outside(line)
    const tried = new Set<number>()
    for (let n = 0; n < LEFT.most; n++) {
      // the longest first; a line held at one place may slip out beside it
      const next = obstacles.fairways.leftBy(best.line, [...obstacles.laterals.values()].map((l) => l.place)).filter(({ edge }) => edge.some((cell) => !tried.has(cell))).sort((a, b) => b.long - a.long)[0]
      if (!next) break
      for (const cell of next.edge) tried.add(cell)
      const known = obstacles.edges
      obstacles.edges = [...known, ...next.edge]
      const other = await this.route('recommended', ends, costs, last)
      if (other && this.#noWorse(other, best) && other.length <= found.length + MARK_ROW.longer && left(other.line) < left(best.line) - LEFT.off && this.#weaves(other.line) <= this.#weaves(best.line) && turning(other.line) <= turning(best.line) + LEFT.turn && this.#acrossAgain(other.line) <= this.#acrossAgain(best.line)) best = other
      else obstacles.edges = known
    }
    return best
  }

  /** The same route on the right side of the single marks it passes behind (`MARK_SIDE`), each place where there is such a way. */
  async rightSide(found: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    let best = found
    const tried = new Set<Lateral>()
    for (let n = 0; n < MARK_SIDE.most; n++) {
      const all = this.#behind(best.line).sort((a, b) => a.at - b.at)
      const first = all.findIndex((b) => !tried.has(b.mark))
      if (first < 0) break
      // those one after the other are one place
      let end = first + 1
      while (end < all.length && all[end]!.at - all[end - 1]!.at <= MARK_SIDE.hop) end++
      const place = all.slice(first, end)
      for (const { mark } of place) tried.add(mark)
      const known = obstacles.behind
      obstacles.behind = [...known, ...place]
      const other = await this.route('recommended', ends, costs, last)
      // all of them on their right side, not only further off: with one of two left there was a kink for nothing (Moerdijk)
      const still = !other || this.#behind(other.line, Infinity).some(({ mark }) => place.some((b) => b.mark === mark))
      if (other && !still && this.#noWorse(other, best) && other.length <= found.length + MARK_ROW.longer && this.#behind(other.line, MARK_SIDE.wider).length < this.#behind(best.line, MARK_SIDE.wider).length && this.#weaves(other.line) <= this.#weaves(best.line) && this.#longRows(other.line).length <= this.#longRows(best.line).length && turning(other.line) <= turning(best.line) + MARK_SIDE.turn) best = other
      else obstacles.behind = known
    }
    return best
  }

  /** The single marks a line passes behind (sides.ts). */
  #behind(line: [number, number][], wide: number = MARK_SIDE.wide): Behind[] {
    const { laterals, fairways, tracks } = this.#obstacles
    const { grid, lanes } = this.#router
    return passedBehind(line, [...laterals.values()], (place, mark) => {
      const cell = grid.cellAt(...place)
      return this.#obstacles.inGate(mark) || fairways.holds(cell) || !!lanes?.isLane(cell) || tracks.some(([a, b]) => nearestOn(a, b, place).off <= MARK_SIDE.track)
    }, wide)
  }

  /**
   * The same route in the middle of the fairways it goes along, mapped or between buoys, with few turns (owner, 2026-12-28: it is sailed both ways). The line as it is, not searched again:
   * with what the tiles have shown by then a search may go elsewhere far off (Marsdiep). Not where it is worse, leaves a fairway or leads between marks of a row.
   */
  async tidied(found: SuggestedRoute, ends: [number, number], costs: Costs, { radii }: Last): Promise<SuggestedRoute> {
    const { fairways } = this.#obstacles
    const radius = found.clearOfRocks ?? radii.at(-1)!
    this.#obstacles.block(radius, ends, costs)
    const line = this.#drawing.throughFairways(found.line, costs)
    if (line === found.line) return found
    await this.#obstacles.look(line, TILE_BUFFER_M)
    this.#obstacles.block(radius, ends, costs)
    const other = { ...found, line, length: distances(line).at(-1)! }
    const legs = line.slice(1).map((b, k): [number, number][] => [line[k]!, b]).filter(([a, b]) => !found.line.some((p, k) => p === a && found.line[k + 1] === b))
    // as much of it inside as before; a longer way outside of all is no fault
    const inside = (l: [number, number][], outside: number) => distances(l).at(-1)! - outside
    const fine = !legs.some((l) => this.#crossesBlocked(l) || this.#crossesWall(l)) && this.#noWorse(other, found)
      && inside(line, fairways.outside(line)) >= inside(found.line, fairways.outside(found.line)) - LEFT.off && inside(line, fairways.course(line).outside) >= inside(found.line, fairways.course(found.line).outside) - LEFT.off && this.#weaves(line) <= this.#weaves(found.line) && this.#acrossAgain(line) <= this.#acrossAgain(found.line)
    return fine && this.#behind(line).length <= this.#behind(found.line).length ? other : found
  }

  /** The rows of marks a line crosses that are worth going round (`MARK_ROW.least`). */
  #longRows(line: [number, number][]): ReturnType<Obstacles['rowsAcross']> {
    const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
    const all = [...this.#obstacles.laterals.values()]
    // one side of a fairway, most of its marks with the other colour across: crossed on the way to a harbour behind it (the Texelstroom off Oudeschild)
    const ofFairway = (r: [Lateral, Lateral][]) => {
      const marks = [...new Set(r.flat())]
      return marks.filter((m) => all.some((o) => o.side !== m.side && o.place !== m.place && apart(o, m) <= MARK_ROW.across)).length >= marks.length / 2
    }
    return this.#obstacles.rowsAcross(line).filter((r) => !ofFairway(r) && r.filter(([a, b]) => apart(a, b) <= MARK_ROW.close).length >= MARK_ROW.least && r.some(([a]) => r.some(([, b]) => apart(a, b) >= MARK_ROW.long)))
  }

  /** How many of the rows gone round (`roundRows`) a line crosses. */
  #acrossAgain(line: [number, number][]): number {
    const { round } = this.#obstacles
    return round.length ? this.#longRows(line).filter((r) => r.some(([a, b]) => round.some(([c, d]) => a === c && b === d))).length : 0
  }

  /** How many legs between marks of a row a line crosses that it would better not. */
  #weaves(line: [number, number][], least = 1): number {
    const obstacles = this.#obstacles
    const known = obstacles.woven
    obstacles.woven = []
    const rows = least > 1 ? obstacles.rowsAcross(line).filter((r) => r.length >= least) : null
    const n = obstacles.wovenBy(line).filter(([a, b]) => !rows || rows.some((r) => r.some(([c, d]) => c === a && d === b))).length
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
      // in a mapped fairway the line has found the way in already (Ketelmeer)
      if (this.#obstacles.fairways.maps(grid.cellAt(near.place[0]!, near.place[1]!))) continue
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
    const { grid, isRed } = this.#router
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
  #shallow = (line: [number, number][]) => this.#where(line, this.#router.isRed)

  /** How much in water only just deep enough, or too shallow (cells). */
  #tight = (line: [number, number][]) => this.#where(line, this.#router.isTight)

  /** How much of a line leads through such cells (cells). */
  #where(line: [number, number][], is: (cell: number) => boolean): number {
    let sum = 0
    for (let k = 1; k < line.length; k++) {
      const { length, parts, cellAt } = legOver(this.#router.grid, line[k - 1]!, line[k]!)
      for (let i = 0; i <= parts; i++) if (is(cellAt(i))) sum += length / (parts + 1)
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
    return closedOn(way).filter((b) => !b.closure)
  }

  /** The bridges too low and locks closed for good that a route goes round, where the way through them is much shorter. The last search: they stay open. */
  async detour(best: SuggestedRoute, ends: [number, number], costs: Costs, last: Last): Promise<Detour | null> {
    const enough = savesEnough(best.length)
    if (!this.#canals || best.length - distances([best.line[0]!, best.line.at(-1)!])[1]! < enough) return null
    // each has to be worth it by itself
    this.#canals.openAll(SAVES.metres)
    this.#obstacles.through = last.through
    this.#obstacles.price(costs)
    const rough = this.#router.search(ends[0], ends[1], costs)
    // most often there is none: one search instead of several
    if (!rough || best.length - this.#roughly(rough, costs).length < enough * 0.9) return null
    const way = await this.route('recommended', ends, costs, last)
    if (!way || best.length - way.length < enough || !this.#noWorse(way, best)) return null
    const blockers = closedOn(way)
    // one out of service as well: the way is not this bridge's alone to open
    if (!blockers.length || blockers.length > MOST_BLOCKERS || blockers.some((b) => b.closure)) return null
    return { longer: best.length - way.length, blockers }
  }

  /** A path found, without a look at the tiles along it. */
  #roughly(path: NonNullable<ReturnType<Router['search']>>, costs: Costs): { line: [number, number][]; length: number } {
    const line = this.#drawing.joined(this.#drawing.pieces(path), (p) => this.#places(this.#router.straighten(p, costs)))
    return { line, length: distances(line).at(-1)! }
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
    if (found) await this.#obstacles.look(this.#roughly(found, SHORTEST).line, CHANNELS_M.way)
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
