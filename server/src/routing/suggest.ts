import { distances } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import { decodeTile, type RockDetails } from '../seamap/features.ts'
import { landIn } from '../seamap/land.ts'
import { SEAMAP_ZOOM, tilesAlong } from '../seamap/tiles.ts'
import { ROCK_SPARE_M } from '../seamap/on-the-way.ts'
import type { SeascapeTiles } from '../seascape/tiles.ts'
import { areaAround, depthGrid, type Grid } from './grid.ts'
import { RECOMMENDED, Router, SHORTEST, THROUGH_RED, type Costs } from './router.ts'

/**
 * Suggested routes on open water (release 0.34, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible. Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land. What is tight or too shallow is not said here: "On the way" does, for the line as it is.
 * A suggestion to check on a chart, never for navigation: no tide, no locks, no fairways or traffic schemes.
 */
export interface SuggestedRoute {
  kind: 'recommended' | 'shortest'
  line: [number, number][]
  /** m */
  length: number
  /** Mapped rocks: how far it keeps from them (m; 0: no clear way), null: they could not be looked up. */
  clearOfRocks: number | null
}

export type Suggestion =
  /** shallow: no way without too shallow water. `moved`: how far each end lies from where it was asked for (m). */
  | { status: 'ok' | 'shallow'; routes: SuggestedRoute[]; moved: [number, number] }
  /** no_way: separate waters (a lock, a dam); no_water: none near an end; too_far: beyond the largest area. */
  | { status: 'no_way' | 'no_water' | 'too_far' }

/** The shortest is offered when it saves at least this much. */
const SAVES = { metres: 5556, share: 0.2 }
/** Kept from mapped rocks (m); less only where there is no way else. */
const ROCK_RADII = [100, 50, 0]
const MOST_SEARCHES = 12
const TILE_BUFFER_M = 150

export interface SuggestOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by id; none: rocks and the map's land are not checked. */
  seamap?: ((tiles: { x: number; y: number }[], signal?: AbortSignal) => Promise<Tile[]>) | undefined
  /** The boat's draft (m). */
  draft: number
  signal?: AbortSignal | undefined
}

export async function suggestRoutes(from: number[], to: number[], opts: SuggestOptions): Promise<Suggestion> {
  const area = areaAround(from, to)
  if (!area) return { status: 'too_far' }
  return suggestOn(await depthGrid(opts.tiles, area, opts.signal), from, to, opts)
}

/** The same on a grid that is there (tests). */
export async function suggestOn(grid: Grid, from: number[], to: number[], opts: Omit<SuggestOptions, 'tiles'>): Promise<Suggestion> {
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
  const obstacles = new Obstacles(router, opts, places)
  for (const costs of [RECOMMENDED, THROUGH_RED]) {
    const ends = router.ends(asked[0], asked[1], costs)
    nothing = ends === 'none' ? 'no_water' : 'no_way'
    if (typeof ends === 'string') continue
    const best = await obstacles.route('recommended', ends, costs)
    if (!best) continue
    const routes = [best]
    const short = await obstacles.route('shortest', ends, SHORTEST)
    if (short && best.length - short.length >= Math.max(SAVES.metres, best.length * SAVES.share)) routes.push(short)
    const moved = (end: 0 | 1, place: number[]) => (ends[end] === asked[end] ? 0 : distances([place, grid.placeOf(ends[end])])[1]!)
    return { status: costs === RECOMMENDED ? 'ok' : 'shallow', routes, moved: [moved(0, from), moved(1, to)] }
  }
  return { status: nothing }
}

interface Rock {
  /** In cells. */
  x: number
  y: number
}

/** The mapped rocks and land along the lines looked at so far, blocked on the router's grid. */
class Obstacles {
  readonly #router: Router
  readonly #opts: Omit<SuggestOptions, 'tiles'>
  readonly #seen = new Set<string>()
  readonly #rocks = new Map<string, Rock>()
  readonly #land = new Set<number>()
  readonly #places: (cells: number[]) => [number, number][]
  #failed = false

  constructor(router: Router, opts: Omit<SuggestOptions, 'tiles'>, places: (cells: number[]) => [number, number][]) {
    this.#router = router
    this.#places = places
    this.#opts = opts
  }

  /** The way between two cells, searched again until it is clear of what the tiles along it show. */
  async route(kind: SuggestedRoute['kind'], ends: [number, number], costs: Costs): Promise<SuggestedRoute | null> {
    for (const radius of ROCK_RADII) {
      for (let k = 0; k < MOST_SEARCHES; k++) {
        this.#opts.signal?.throwIfAborted()
        this.#block(radius, ends)
        const found = this.#router.search(ends[0], ends[1], costs)
        // closed by rocks: keep less away from them
        if (!found) break
        const cells = this.#router.straighten(found, costs)
        const line = this.#places(cells)
        await this.#look(line)
        this.#block(radius, ends)
        if (this.#router.crossesBlocked(cells)) continue
        return { kind, line, length: distances(line).at(-1)!, clearOfRocks: this.#failed || !this.#opts.seamap ? null : radius }
      }
    }
    return null
  }

  #block(radius: number, ends: [number, number]): void {
    const { grid, blocked } = this.#router
    const { width, height, cellM } = grid
    blocked.fill(0)
    for (const i of this.#land) blocked[i] = 1
    const reach = radius / cellM + 0.5
    for (const { x, y } of radius ? this.#rocks.values() : []) {
      for (let cy = Math.max(0, Math.floor(y - reach)); cy <= Math.min(height - 1, y + reach); cy++) {
        for (let cx = Math.max(0, Math.floor(x - reach)); cx <= Math.min(width - 1, x + reach); cx++) {
          if (Math.hypot(cx + 0.5 - x, cy + 0.5 - y) < reach) blocked[cy * width + cx] = 1
        }
      }
    }
    for (const i of ends) blocked[i] = 0
  }

  /** Reads the tiles along a line that were not read yet. */
  async #look(line: [number, number][]): Promise<void> {
    const wanted = tilesAlong(line, TILE_BUFFER_M).filter((t) => !this.#seen.has(`${t.x}/${t.y}`))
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
    const { grid } = this.#router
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
      this.#landOf(t)
    }
  }

  /** The cells of a tile whose middle is land on the map. */
  #landOf(tile: Tile): void {
    const { grid } = this.#router
    const onLand = landIn([tile])
    const n = 2 ** SEAMAP_ZOOM
    const a = grid.positionOf(mercatorLon(tile.x, n), mercatorLat(tile.y, n))
    const b = grid.positionOf(mercatorLon(tile.x + 1, n), mercatorLat(tile.y + 1, n))
    for (let y = Math.max(0, Math.floor(a.y)); y < Math.min(grid.height, b.y); y++) {
      for (let x = Math.max(0, Math.floor(a.x)); x < Math.min(grid.width, b.x); x++) {
        const cell = y * grid.width + x
        const [lon, lat] = grid.placeOf(cell)
        if (onLand(lon, lat)) this.#land.add(cell)
      }
    }
  }
}
