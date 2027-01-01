import { VectorTile } from '@mapbox/vector-tile'
import FlatQueue from 'flatqueue'
import { PbfReader } from 'pbf'
import { distances, part, perDegree } from '../geo/line.ts'
import { mercatorLat, mercatorLon, mercatorX, mercatorY, tilesAlong, type Tile, type TileId } from '../geo/tiles.ts'
import { restrictedAt } from '../seamap/restricted.ts'
import { lanesAlong, LANES_WITHIN_M, schemesIn } from '../seamap/schemes.ts'
import { SEAMAP_ZOOM } from '../seamap/tiles.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import { correctionFor, lowWaterAt } from '../seascape/datum.ts'
import { decodeDepths, DRYING, OVERVIEW_ZOOM, TILE_PIXELS, UNKNOWN, type SeascapeTiles } from '../seascape/tiles.ts'
import { areaAround, distanceFrom, MAX_CELLS, type Grid } from './grid.ts'
import { ROUGH, SCHEME } from './rules.ts'
import { Schemes } from './schemes.ts'

type Place = [number, number]

/**
 * A passage too long for one search (31 December 2026): a rough way over all of it on the overview's depths, cells of about 370 m, round and across
 * traffic lanes as the exact search takes them, and the spots on it where it is split. Each lies in open, deep water, clear of lanes, marks,
 * structures and restricted areas, where a few hundred metres to either side make no difference, so that the exact search (suggest.ts) can work out
 * the parts by themselves (long.ts). It knows no locks, bridges or canals. Tried out on the passages of scripts/routes/long.json.
 */
const CELLS = TILE_PIXELS / 2
const WORLD = 2 ** OVERVIEW_ZOOM * CELLS
/** The tide's level changes slowly: once for so many cells. */
const BLOCK = 16

/** The overview's water around a passage. */
export interface Overview {
  width: number
  height: number
  /** cm at the lowest tide, the deepest of each cell: narrow waters are closed on it anyway. */
  depth: Int16Array
  /** A cell's size (m), by row. */
  metres: Float64Array
  schemes: Schemes | null
  /** A place in cells from the corner, and back. */
  at(place: number[]): [number, number]
  place(x: number, y: number): Place
}

/** The places of an overview whose first cell is so many from the world's corner. */
export function overviewOf(x0: number, y0: number, width: number, height: number, depth: Int16Array, tiles: Tile[] | null, back = false): Overview {
  const at = ([lon, lat]: number[]): [number, number] => [mercatorX(lon!, WORLD) - x0, mercatorY(lat!, WORLD) - y0]
  const metres = Float64Array.from({ length: height }, (_, y) => perDegree(mercatorLat(y0 + y + 0.5, WORLD))[1] * (360 / WORLD))
  // all that schemes ask of a grid
  const grid = {
    width,
    height,
    cellM: metres[height >> 1]!,
    positionOf: (lon: number, lat: number) => {
      const [x, y] = at([lon, lat])
      return { x, y }
    },
    cellAt: (lon: number, lat: number) => {
      const [x, y] = at([lon, lat]).map(Math.floor) as [number, number]
      return x >= 0 && y >= 0 && x < width && y < height ? y * width + x : -1
    },
  } as Grid
  return { width, height, depth, metres, schemes: tiles && Schemes.on(grid, schemesIn(tiles, OVERVIEW_ZOOM), back), at, place: (x, y) => [mercatorLon(x0 + x, WORLD), mercatorLat(y0 + y, WORLD)] }
}

export interface RoughOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by zoom; none: lanes, marks and areas are not known. */
  seamap?: ((tiles: TileId[], zoom: number) => Promise<Tile[]>) | undefined
  /** The boat's draft (m). */
  draft: number
  /** The largest area of a part (cells of the exact search). */
  most?: number
}

/** null: further than can be looked at. */
async function overviewAround(from: Place, to: Place, back: boolean, { tiles, seamap }: RoughOptions): Promise<Overview | null> {
  const [latM, lonM] = perDegree((from[1] + to[1]) / 2)
  const margin = Math.max(ROUGH.margin, ROUGH.share * distances([from, to])[1]!)
  const x0 = Math.floor(mercatorX(Math.min(from[0], to[0]) - margin / lonM, WORLD))
  const x1 = Math.ceil(mercatorX(Math.max(from[0], to[0]) + margin / lonM, WORLD))
  const y0 = Math.max(0, Math.floor(mercatorY(Math.max(from[1], to[1]) + margin / latM, WORLD)))
  const y1 = Math.min(WORLD, Math.ceil(mercatorY(Math.min(from[1], to[1]) - margin / latM, WORLD)))
  const [width, height] = [x1 - x0, y1 - y0]
  // across the date line: not now
  if (x0 < 0 || x1 > WORLD || width * height > ROUGH.cells) return null
  const depth = new Int16Array(width * height).fill(UNKNOWN)
  const ids: TileId[] = []
  for (let y = Math.floor(y0 / CELLS); y * CELLS < y1; y++) for (let x = Math.floor(x0 / CELLS); x * CELLS < x1; x++) ids.push({ x, y })
  for (const t of await tiles.depths(OVERVIEW_ZOOM, ids)) {
    const pixels = t.data && (await decodeDepths(t.data))
    if (!pixels) continue
    for (let y = Math.max(y0, t.y * CELLS); y < Math.min(y1, (t.y + 1) * CELLS); y++) {
      for (let x = Math.max(x0, t.x * CELLS); x < Math.min(x1, (t.x + 1) * CELLS); x++) {
        const p = 2 * (y - t.y * CELLS) * TILE_PIXELS + 2 * (x - t.x * CELLS)
        const four = [pixels[p]!, pixels[p + 1]!, pixels[p + TILE_PIXELS]!, pixels[p + TILE_PIXELS + 1]!]
        const wet = four.filter((d) => d < UNKNOWN)
        depth[(y - y0) * width + x - x0] = wet.length ? Math.max(...wet) : Math.min(...four)
      }
    }
  }
  for (let by = 0; by < height; by += BLOCK) {
    for (let bx = 0; bx < width; bx += BLOCK) {
      const low = lowWaterAt(mercatorLat(y0 + by + BLOCK / 2, WORLD), mercatorLon(x0 + bx + BLOCK / 2, WORLD))
      const down = correctionFor(low, false)?.cm ?? 0
      for (let y = by; y < Math.min(height, by + BLOCK); y++) for (let i = y * width + bx; i < y * width + Math.min(width, bx + BLOCK); i++) if (depth[i]! < UNKNOWN) depth[i]! -= down
    }
  }
  return overviewOf(x0, y0, width, height, depth, seamap ? await seamap(ids, OVERVIEW_ZOOM) : null, back)
}

/** The open cells nearest to both ends in one and the same water; null: there is none within `ROUGH.moved`. */
function endsOn(g: Overview, from: Place, to: Place): [number, number] | null {
  const { width, height, depth, metres } = g
  const water = new Int32Array(width * height)
  const stack: number[] = []
  let waters = 0
  for (let start = 0; start < water.length; start++) {
    if (water[start] || depth[start]! >= DRYING) continue
    water[start] = ++waters
    stack.push(start)
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
      const x = i % width
      for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= water.length || water[j] || depth[j]! >= DRYING) continue
        water[j] = waters
        stack.push(j)
      }
    }
  }
  const nearest = (p: Place) => {
    const [px, py] = g.at(p)
    const m = metres[Math.floor(py)]!
    const reach = Math.ceil(ROUGH.moved / m)
    const best = new Map<number, { cell: number; off: number }>()
    for (let y = Math.max(0, Math.floor(py) - reach); y <= Math.min(height - 1, py + reach); y++) {
      for (let x = Math.max(0, Math.floor(px) - reach); x <= Math.min(width - 1, px + reach); x++) {
        const i = y * width + x
        const off = Math.hypot(x + 0.5 - px, y + 0.5 - py) * m
        if (water[i] && off <= ROUGH.moved && off < (best.get(water[i]!)?.off ?? Infinity)) best.set(water[i]!, { cell: i, off })
      }
    }
    return best
  }
  const [a, b] = [nearest(from), nearest(to)]
  let best: { ends: [number, number]; off: number } | null = null
  for (const [w, start] of a) {
    const end = b.get(w)
    if (end && (!best || start.off + end.off < best.off)) best = { ends: [start.cell, end.cell], off: start.off + end.off }
  }
  return best?.ends ?? null
}

/** A* in eight directions, then straight from one of its points to another wherever that costs no more: those directions lead far off the straight line on a long way. */
function wayOn(g: Overview, draft: number, [start, end]: [number, number], closed: readonly number[] = []): Place[] | null {
  const { width, height, depth, metres, schemes } = g
  const n = width * height
  const blocked = new Uint8Array(n)
  schemes?.block(blocked, closed)
  const shallow = (i: number) => depth[i]! < draft * 100
  const shore = distanceFrom(width, height, (i) => depth[i]! >= DRYING || shallow(i), 255)
  /** What a cell costs to cross (m); Infinity: closed. */
  const cost = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const d = depth[i]!
    const m = metres[Math.floor(i / width)]!
    cost[i] = d >= DRYING || blocked[i] ? Infinity : m * (1 + (d === UNKNOWN ? ROUGH.unknown : shallow(i) ? ROUGH.shallow : 0) + ROUGH.shore * Math.max(0, 1 - ((shore[i]! / 10) * m) / ROUGH.near))
  }
  const least = metres.reduce((a, b) => Math.min(a, b))
  const [endX, endY] = [end % width, Math.floor(end / width)]
  const best = new Float32Array(n).fill(Infinity)
  const from = new Int32Array(n).fill(-1)
  const done = new Uint8Array(n)
  const queue = new FlatQueue<number>()
  best[start] = 0
  queue.push(start, 0)
  while (queue.length) {
    const i = queue.pop()!
    if (done[i]) continue
    done[i] = 1
    if (i === end) break
    const x = i % width
    const y = (i - x) / width
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
        const j = i + dy * width + dx
        if (done[j] || cost[j] === Infinity || (dx && dy && (cost[i + dx] === Infinity || cost[i + dy * width] === Infinity))) continue
        const lanes = schemes ? schemes.extra(j, dx, dy) * metres[y]! : 0
        const c = best[i]! + Math.hypot(dx, dy) * ((cost[i]! + cost[j]!) / 2 + lanes)
        if (c >= best[j]!) continue
        best[j] = c
        from[j] = i
        queue.push(j, c + Math.hypot(x + dx - endX, y + dy - endY) * least)
      }
    }
  }
  if (!done[end]) return null
  const way: Place[] = []
  for (let i = end; i >= 0; i = from[i]!) way.push([(i % width) + 0.5, Math.floor(i / width) + 0.5])
  way.reverse()
  const every = Math.max(1, Math.floor(way.length / ROUGH.corners))
  const points = way.filter((_, k) => k % every === 0 || k === way.length - 1)
  const straight = ([ax, ay]: Place, [bx, by]: Place) => {
    const parts = Math.ceil(Math.hypot(bx - ax, by - ay) * 1.5)
    let sum = 0
    for (let s = 0; s < parts; s++) {
      const t = (s + 0.5) / parts
      const y = Math.floor(ay + (by - ay) * t)
      const cell = y * width + Math.floor(ax + (bx - ax) * t)
      sum += cost[cell]! + (schemes ? schemes.extra(cell, bx - ax, by - ay) * metres[y]! : 0)
    }
    return (sum / parts) * Math.hypot(bx - ax, by - ay)
  }
  const sum = [0]
  const back = [-1]
  for (let k = 1; k < points.length; k++) {
    // open in any case: the way led there, though a straight line may cut a corner of land
    let [least, by] = [sum[k - 1]! + metres[Math.floor(points[k]![1])]! * every * 2, k - 1]
    let found = Infinity
    for (let j = 0; j < k; j++) {
      const c = sum[j]! + straight(points[j]!, points[k]!)
      if (c < found) [found, least, by] = [c, c, j]
    }
    sum.push(least)
    back.push(by)
  }
  const line: Place[] = []
  for (let k = points.length - 1; k >= 0; k = back[k]!) line.push(g.place(...points[k]!))
  return line.reverse()
}

/** The rough way between two places, round each scheme it would cross where that is hardly longer (`SCHEME`), as `roundSchemes` in steps.ts; null: none. */
export function roughWay(g: Overview, from: Place, to: Place, draft: number): Place[] | null {
  const ends = endsOn(g, from, to)
  let line = ends && wayOn(g, draft, ends)
  const { schemes } = g
  if (!line || !schemes) return line
  const tried = new Set<number>()
  let closed: number[] = []
  for (;;) {
    const next: number | undefined = schemes.crossedBy(line).find((s) => !tried.has(s))
    if (next === undefined) return line
    tried.add(next)
    const round = wayOn(g, draft, ends!, [...closed, next])
    const length = distances(line).at(-1)!
    if (round && distances(round).at(-1)! - length <= Math.min(SCHEME.longer, SCHEME.share * length)) [line, closed] = [round, [...closed, next]]
  }
}

export interface SpotOptions {
  /** The largest area of a part (cells of the exact search). */
  most: number
  /** Stretches of the way in ships' lanes (m from its start). */
  lanes?: { from: number; to: number }[]
  /** Whether anything else is wrong with a spot. */
  unfit?: (place: Place) => Promise<boolean>
}

/** The spots to split a rough way at, in as few parts as will do unless one more has much better ones; null: there are none good enough. */
export async function spotsOn(g: Overview, line: Place[], from: Place, to: Place, { most, lanes = [], unfit }: SpotOptions): Promise<Place[] | null> {
  const { width, height, depth, metres, schemes } = g
  const away = distanceFrom(width, height, (i) => depth[i]! >= UNKNOWN || depth[i]! < ROUGH.deep, 255)
  const along = distances(line)
  const length = along.at(-1)!
  const count = Math.max(2, Math.ceil(length / ROUGH.step))
  const at = Array.from({ length: count + 1 }, (_, k) => {
    const d = (k / count) * length
    const place = k === 0 ? from : k === count ? to : part(line, along, d, d)[0]!
    const [x, y] = g.at(place).map(Math.floor) as [number, number]
    const cell = y * width + x
    const clear = (away[cell]! / 10) * metres[y]!
    // nor in or right beside a scheme to the side of the way
    const inLane = lanes.some((l) => d > l.from - ROUGH.lane && d < l.to + ROUGH.lane) || (schemes !== null && schemes.extra(cell, 1, 0) + schemes.extra(cell, 0, 1) > 0)
    return { d, place, clear, ok: clear >= ROUGH.least && !inLane }
  })
  const fits = (j: number, k: number): boolean => {
    const [[ax, ay], [bx, by]] = [at[j]!.place, at[k]!.place]
    if (!areaAround(at[j]!.place, at[k]!.place, most)) return false
    // the rough way between them stays in the water the exact search sees
    const [latM, lonM] = perDegree((ay + by) / 2)
    for (let i = j + 1; i < k; i++) {
      const [x, y] = at[i]!.place
      if (Math.max(Math.min(ax, bx) - x, x - Math.max(ax, bx)) * lonM > ROUGH.inside || Math.max(Math.min(ay, by) - y, y - Math.max(ay, by)) * latM > ROUGH.inside) return false
    }
    return true
  }
  for (;;) {
    const best = at.map((_, k) => ({ cost: k ? Infinity : 0, by: -1 }))
    for (let k = 1; k <= count; k++) {
      if (k < count && !at[k]!.ok) continue
      const bad = k === count ? 0 : Math.max(0, 1 - at[k]!.clear / ROUGH.clear)
      for (let j = 0; j < k; j++) {
        const step = at[k]!.d - at[j]!.d
        // a passage that is not split may be as short as it likes
        if (best[j]!.cost === Infinity || (step < ROUGH.part && (j > 0 || k < count))) continue
        // in equally good water the parts are alike
        const cost = best[j]!.cost + 1 + bad + ROUGH.uneven * (step / length) ** 2
        if (cost < best[k]!.cost && fits(j, k)) best[k] = { cost, by: j }
      }
    }
    if (best[count]!.cost === Infinity) return null
    const chosen: (typeof at)[number][] = []
    for (let k = best[count]!.by; k > 0; k = best[k]!.by) chosen.push(at[k]!)
    const wrong = unfit ? await Promise.all(chosen.map((s) => unfit(s.place))) : []
    chosen.forEach((s, k) => wrong[k] && (s.ok = false))
    if (!wrong.includes(true)) return chosen.map((s) => s.place).reverse()
  }
}

/** What a spot keeps clear of by the Seamap tiles: a restricted area, or a mark, rock or structure within `ROUGH.marks`. */
function unfitIn(tiles: Tile[], place: Place): boolean {
  if (restrictedAt(tiles)(...place)) return true
  const n = 2 ** SEAMAP_ZOOM
  return tiles.some((t) => {
    const layer = t.data ? new VectorTile(new PbfReader(t.data)).layers.seamark : undefined
    for (let i = 0; i < (layer?.length ?? 0); i++) {
      const f = layer!.feature(i)
      if (f.type !== 1 || !/^(buoy|beacon|rock|obstruction|platform|pile|landmark|light)/.test(String(f.properties['seamark:type'] ?? f.properties.type ?? ''))) continue
      const p = f.loadGeometry()[0]![0]!
      if (distances([place, [mercatorLon(t.x + p.x / f.extent, n), mercatorLat(t.y + p.y / f.extent, n)]])[1]! < ROUGH.marks) return true
    }
    return false
  })
}

export interface Plan {
  spots: Place[]
  /** The rough way, for a look at it (scripts/routes/long.mjs). */
  line: Place[]
}

/** Where to split a passage; null: too long, no way, or no good spots. There and back the same: always worked out from its western end. */
export async function planLong(from: Place, to: Place, opts: RoughOptions): Promise<Plan | null> {
  const back = from[0] > to[0] || (from[0] === to[0] && from[1] > to[1])
  const [west, east] = back ? [to, from] : [from, to]
  if (distances([from, to])[1]! > ROUGH.longest) return null
  const g = await overviewAround(west, east, back, opts)
  const line = g && roughWay(g, west, east, opts.draft)
  if (!line || distances(line).at(-1)! > ROUGH.longest) return null
  const { seamap } = opts
  const lanes = seamap && lanesAlong(line, await seamap(tilesAlong(line, LANES_WITHIN_M, WATERWAYS_ZOOM), WATERWAYS_ZOOM), WATERWAYS_ZOOM)
  const unfit = seamap && (async (place: Place) => unfitIn(await seamap(tilesAlong([place], ROUGH.marks, SEAMAP_ZOOM), SEAMAP_ZOOM), place))
  const spots = await spotsOn(g, line, west, east, { most: opts.most ?? MAX_CELLS * ROUGH.area, ...(lanes ? { lanes } : {}), ...(unfit ? { unfit } : {}) })
  if (!spots) return null
  return back ? { spots: spots.reverse(), line: line.reverse() } : { spots, line }
}
