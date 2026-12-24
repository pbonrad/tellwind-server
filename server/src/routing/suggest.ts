import { distances, part } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import { cardinalsIn, channelsIn, nearestOn, PAST_M, type Cardinal, type Channel } from '../seamap/channels.ts'
import { decodeTile, type RockDetails } from '../seamap/features.ts'
import { landIn } from '../seamap/land.ts'
import { SEAMAP_ZOOM, tilesAlong } from '../seamap/tiles.ts'
import { ROCK_SPARE_M } from '../seamap/on-the-way.ts'
import type { GetSeamap } from '../seascape/along.ts'
import type { SeascapeTiles } from '../seascape/tiles.ts'
import { areaAround, depthGrid, type Grid } from './grid.ts'
import { RECOMMENDED, Router, SHORTEST, THROUGH_RED, type Costs } from './router.ts'

/**
 * Suggested routes on open water (release 0.34, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible. Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land and the wrong side of cardinal marks. Where the depths show no way, it follows channels marked in red and
 * green (seamap/channels.ts, owner's decision 2026-12-24). What is tight or too shallow is not said here: "On the way" does, for the line as it is.
 * A suggestion to check on a chart, never for navigation: no tide, no locks, no traffic schemes.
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
/** Marked channels are looked for this far around both ends and the shortest way (m), at most so often. */
const CHANNELS_M = { ends: 2000, way: 700 }
const MOST_LOOKS = 4
/** The wrong side of a cardinal mark is closed this many times as far as rocks are. */
const CARDINAL_FACTOR = 1.5

export interface SuggestOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by id; none: rocks and the map's land are not checked. */
  seamap?: GetSeamap | undefined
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
  await obstacles.findChannels(from, to, asked)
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
  readonly #cardinals = new Map<string, Cardinal>()
  /** Every tile read, for the channels: their marks may lie in several. */
  readonly #read: Tile[] = []
  #channels: Channel[] = []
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
        const { line, open } = this.#lineOf(found, costs)
        const channels = this.#channels
        await this.#look(line, TILE_BUFFER_M)
        this.#block(radius, ends)
        if (channels !== this.#channels || open.some((cells) => this.#router.crossesBlocked(cells))) continue
        return { kind, line, length: distances(line).at(-1)!, clearOfRocks: this.#failed || !this.#opts.seamap ? null : radius }
      }
    }
    return null
  }

  /** Reads the tiles around both ends and along the shortest way, again while channels found there change it. */
  async findChannels(from: number[], to: number[], asked: readonly [number, number]): Promise<void> {
    if (!this.#opts.seamap) return
    for (const p of [from, to]) await this.#look([p as [number, number], p as [number, number]], CHANNELS_M.ends)
    for (let k = 0; k < MOST_LOOKS && !this.#failed; k++) {
      const ends = this.#router.ends(asked[0], asked[1], SHORTEST)
      if (typeof ends === 'string') return
      const found = this.#router.search(ends[0], ends[1], SHORTEST)
      const read = this.#read.length
      if (found) await this.#look(this.#places(this.#router.straighten(found, SHORTEST)), CHANNELS_M.way)
      if (this.#read.length === read) return
    }
  }

  /** A path as a line: midway between the marks in a channel, straightened elsewhere (`open`, as cells). */
  #lineOf(found: { path: number[]; costs: number[] }, costs: Costs): { line: [number, number][]; open: number[][] } {
    const { channel, grid } = this.#router
    const { path } = found
    const line: [number, number][] = []
    const open: number[][] = []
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
        // a pair of marks is passed straight before turning away, on the way in and out
        if (a > 0) visited[0]!.from = this.#pastPair(visited[0]!, 'from')
        if (b < path.length - 1) visited.at(-1)!.to = this.#pastPair(visited.at(-1)!, 'to')
        for (const v of visited) {
          const { line: middle } = this.#channels[v.channel]!
          const cut = part(middle, distances(middle), Math.min(v.from, v.to), Math.max(v.from, v.to))
          add(v.from <= v.to ? cut : cut.reverse())
        }
        if (b === path.length - 1) add([this.#places(path).at(-1)!])
      } else {
        const cells = this.#router.straighten({ path: path.slice(a, b + 1), costs: found.costs.slice(a, b + 1) }, costs)
        open.push(cells)
        const whole = this.#places([path[0]!, ...cells, path.at(-1)!]).slice(1, -1)
        if (a === 0) whole[0] = this.#places(path)[0]!
        if (b === path.length - 1) whole[whole.length - 1] = this.#places(path).at(-1)!
        // the corners beside a channel's end, where that was moved past its marks
        const near = (p: [number, number], q: [number, number] | undefined) => !!q && distances([p, q])[1]! < 2 * grid.cellM + PAST_M
        const last = line.at(-1)
        while (a > 0 && whole.length > 1 && near(whole[0]!, last) && this.#router.isClear(grid.cellAt(...last!), cells[cells.length - whole.length + 1]!)) whole.shift()
        add(whole)
      }
      a = b + 1
    }
    return { line, open }
  }

  /** Where a way through a channel ends or begins: not between two marks but a little further out. */
  #pastPair(v: { channel: number; from: number; to: number }, which: 'from' | 'to'): number {
    const { line, pairs } = this.#channels[v.channel]!
    const along = distances(line)
    const out = (v.to >= v.from ? 1 : -1) * (which === 'to' ? 1 : -1)
    const pair = pairs.map((p) => along[p]!).find((p) => Math.abs(p - v[which]) < PAST_M)
    return pair === undefined ? v[which] : Math.max(0, Math.min(along.at(-1)!, pair + out * PAST_M))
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
    const { grid, channel } = this.#router
    const { width, height, cellM } = grid
    channel.fill(0)
    for (const { line, half } of this.#channels) {
      half.forEach((side, k) => {
        const [a, b] = [line[k]!, line[k + 1]!]
        // three quarters of a cell: a way without gaps, however narrow the channel
        const reach = Math.max(side, 0.75 * cellM)
        const [p, q] = [grid.positionOf(a[0], a[1]), grid.positionOf(b[0], b[1])]
        const more = reach / cellM + 1
        const cells: number[] = []
        for (let y = Math.max(0, Math.floor(Math.min(p.y, q.y) - more)); y <= Math.min(height - 1, Math.max(p.y, q.y) + more); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(p.x, q.x) - more)); x <= Math.min(width - 1, Math.max(p.x, q.x) + more); x++) {
            const i = y * width + x
            if (nearestOn(a, b, grid.placeOf(i)).off <= reach) cells.push(i)
          }
        }
        if (cells.some((i) => grid.coarse[i] && this.#router.needsChannel(i))) for (const i of cells) if (grid.coarse[i] || !this.#router.needsChannel(i)) channel[i] = 1
      })
    }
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
    // the half circle on the dangerous side of a cardinal mark
    const wide = radius * CARDINAL_FACTOR
    for (const { safe, place } of radius ? this.#cardinals.values() : []) {
      const at = grid.positionOf(place[0], place[1])
      const r = wide / cellM
      for (let cy = Math.max(0, Math.floor(at.y - r)); cy <= Math.min(height - 1, at.y + r); cy++) {
        for (let cx = Math.max(0, Math.floor(at.x - r)); cx <= Math.min(width - 1, at.x + r); cx++) {
          const [dx, dy] = [cx + 0.5 - at.x, cy + 0.5 - at.y]
          const danger = safe === 'north' ? dy : safe === 'south' ? -dy : safe === 'east' ? -dx : dx
          if (danger > 0 && Math.hypot(dx, dy) < r) blocked[cy * width + cx] = 1
        }
      }
    }
    for (const i of ends) blocked[i] = 0
  }

  /** Reads the tiles along a line that were not read yet. */
  async #look(line: [number, number][], buffer: number): Promise<void> {
    const wanted = tilesAlong(line, buffer).filter((t) => !this.#seen.has(`${t.x}/${t.y}`))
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
      this.#read.push(t)
    }
    for (const c of cardinalsIn(tiles)) this.#cardinals.set(c.place.map((v) => v.toFixed(5)).join(), c)
    const channels = channelsIn(this.#read)
    if (JSON.stringify(channels) === JSON.stringify(this.#channels)) return
    this.#channels = channels
    this.#open()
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
