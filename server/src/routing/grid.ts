import { setImmediate } from 'node:timers/promises'
import { perDegree } from '../geo/line.ts'
import { mercatorLat, mercatorLon, mercatorX, mercatorY, type TileId } from '../geo/tiles.ts'
import { BELIEVED_CM } from '../seascape/along.ts'
import { correctionFor, lowWaterAt, NO_CORRECTION, Surveys, type LowWater } from '../seascape/datum.ts'
import { decodeDepths, DEPTH_ZOOM, DRYING, LAND, OVERVIEW_ZOOM, TILE_PIXELS, UNKNOWN, type SeascapeTiles } from '../seascape/tiles.ts'
import { Lakes } from '../seascape/waters.ts'
import { NONE } from '../soundings/soundings.ts'

/**
 * The water between two places as a grid of cells (release 0.33, suggested routes): each 2 × 2 pixels of the depth tiles
 * (46 m in the Netherlands) with its shallowest one, at the lowest tide by the same rules as the depths along a route
 * (seascape/datum.ts), so that a suggested line and its marks agree.
 */
const CELLS = TILE_PIXELS / 2
/** Cells across the world. */
const WORLD = 2 ** DEPTH_ZOOM * CELLS
/** Survey and tide hardly change within so many cells. */
const BLOCK = 8
/** Water around both ends, so that a route can go round an island (m). */
export const MARGIN_M = 18_520
/** About 280 MB while searching. */
export const MAX_CELLS = 10_000_000

/**
 * Depths a coarse survey makes too shallow beside land, which may be a slope that is not there (seascape/along.ts): a
 * dredged entrance, a quay. "On the way" says that no depth is known.
 */
export const DOUBTFUL = 32_764

export interface Area {
  /** Tiles at zoom 11: the first, and how many. */
  x: number
  y: number
  columns: number
  rows: number
}

export interface Grid {
  width: number
  height: number
  /** A cell's size (m), in the middle of the grid. */
  cellM: number
  /** cm at the lowest tide (0 or less: falls dry), or `LAND`, `DRYING` (both closed), `UNKNOWN`, `DOUBTFUL`. */
  depth: Int16Array
  /** How far the correction to the lowest tide may be wrong (cm). */
  uncertainty: Uint8Array
  /** 1 where the survey is too coarse to show a narrow channel. */
  coarse: Uint8Array
  /** How much higher than at the lowest tide the water stands in `depth` (cm), around a harbour reached at high water (highwater.ts). */
  raised?: Int16Array
  /** The cell at a place, −1 outside; and a cell's middle, [lon, lat]. */
  cellAt(lon: number, lat: number): number
  placeOf(cell: number): [number, number]
  /** A place in cells from the grid's corner, not rounded. */
  positionOf(lon: number, lat: number): { x: number; y: number }
  /** The place of such a position. */
  placeAt(x: number, y: number): [number, number]
}

/** The tiles around two places ([lon, lat]); null: too far apart, more than `most` cells. */
export function areaAround(from: number[], to: number[], most = MAX_CELLS): Area | null {
  const n = 2 ** DEPTH_ZOOM
  const south = Math.min(from[1]!, to[1]!)
  const north = Math.max(from[1]!, to[1]!)
  const [latM, lonM] = perDegree(Math.max(Math.abs(south), Math.abs(north)))
  const x0 = Math.floor(mercatorX(Math.min(from[0]!, to[0]!) - MARGIN_M / lonM, n))
  const x1 = Math.floor(mercatorX(Math.max(from[0]!, to[0]!) + MARGIN_M / lonM, n))
  const y0 = Math.max(0, Math.floor(mercatorY(north + MARGIN_M / latM, n)))
  const y1 = Math.min(n - 1, Math.floor(mercatorY(south - MARGIN_M / latM, n)))
  // across the date line: not now
  if (x0 < 0 || x1 >= n) return null
  const area = { x: x0, y: y0, columns: x1 - x0 + 1, rows: y1 - y0 + 1 }
  return area.columns * area.rows * CELLS * CELLS > most ? null : area
}

/** An empty grid (all land) over an area. */
export function emptyGrid(area: Area): Grid {
  const width = area.columns * CELLS
  const height = area.rows * CELLS
  const left = area.x * CELLS
  const top = area.y * CELLS
  const middle = mercatorLat(top + height / 2, WORLD)
  return {
    width,
    height,
    cellM: perDegree(middle)[1] * (360 / WORLD),
    depth: new Int16Array(width * height).fill(LAND),
    uncertainty: new Uint8Array(width * height),
    coarse: new Uint8Array(width * height),
    cellAt: (lon, lat) => {
      const x = Math.floor(mercatorX(lon, WORLD)) - left
      const y = Math.floor(mercatorY(lat, WORLD)) - top
      return x >= 0 && y >= 0 && x < width && y < height ? y * width + x : -1
    },
    positionOf: (lon, lat) => ({ x: mercatorX(lon, WORLD) - left, y: mercatorY(lat, WORLD) - top }),
    placeAt: (x, y) => [mercatorLon(left + x, WORLD), mercatorLat(top + y, WORLD)],
    placeOf: (cell) => [mercatorLon(left + (cell % width) + 0.5, WORLD), mercatorLat(top + Math.floor(cell / width) + 0.5, WORLD)],
  }
}

/** Fills a grid from the depth tiles. Throws when they cannot be fetched, or once `signal` is aborted. */
export async function depthGrid(tiles: SeascapeTiles, area: Area, signal?: AbortSignal): Promise<Grid> {
  const wanted: TileId[] = []
  for (let y = 0; y < area.rows; y++) for (let x = 0; x < area.columns; x++) wanted.push({ x: area.x + x, y: area.y + y })
  const f = 2 ** (DEPTH_ZOOM - OVERVIEW_ZOOM)
  const overview = new Map(wanted.map((t) => [`${Math.floor(t.x / f)}/${Math.floor(t.y / f)}`, { x: Math.floor(t.x / f), y: Math.floor(t.y / f) }]))
  const [depthTiles, coverage, sounded] = await Promise.all([tiles.depths(DEPTH_ZOOM, wanted, signal), tiles.coverage([...overview.values()], signal), tiles.soundings(wanted, signal)])
  const surveys = new Surveys(coverage)
  const lakes = new Lakes(tiles)
  const grid = emptyGrid(area)
  /** The survey's cell where it is coarse (m), per block. */
  const coarse = new Uint16Array(Math.ceil(grid.width / BLOCK) * Math.ceil(grid.height / BLOCK))
  for (const t of depthTiles) {
    signal?.throwIfAborted()
    // a tile without data stays closed: nothing is suggested through water nobody knows
    const pixels = t.data ? await decodeDepths(t.data) : null
    if (pixels) fill(grid, coarse, { x: (t.x - area.x) * CELLS, y: (t.y - area.y) * CELLS }, pixels, surveys, await lakes.inTile(t, pixels), sounded.tiles.get(`${t.x}/${t.y}`))
    await setImmediate()
  }
  doubt(grid, coarse)
  return grid
}

function fill(grid: Grid, coarse: Uint16Array, at: { x: number; y: number }, pixels: Int16Array, surveys: Surveys, lake: ((x: number, y: number) => boolean) | null, sounded: Int16Array | undefined): void {
  for (let by = 0; by < CELLS; by += BLOCK) {
    for (let bx = 0; bx < CELLS; bx += BLOCK) {
      const [lon, lat] = grid.placeOf((at.y + by + BLOCK / 2) * grid.width + at.x + bx + BLOCK / 2)
      const survey = surveys.at(lat, lon)
      let low: LowWater | null | undefined
      const lowest = () => (low === undefined ? (low = lowWaterAt(lat, lon)) : low)
      coarse[Math.floor((at.y + by) / BLOCK) * Math.ceil(grid.width / BLOCK) + Math.floor((at.x + bx) / BLOCK)] = survey.cell
      for (let y = by; y < by + BLOCK; y++) {
        for (let x = bx; x < bx + BLOCK; x++) {
          const p = 2 * y * TILE_PIXELS + 2 * x
          const four = [pixels[p]!, pixels[p + 1]!, pixels[p + TILE_PIXELS]!, pixels[p + TILE_PIXELS + 1]!]
          const cell = (at.y + y) * grid.width + at.x + x
          grid.coarse[cell] = survey.cell ? 1 : 0
          const code = Math.max(...four)
          // soundings decide where at least half of the cell has some, by what three quarters of it have: a bank's edge
          // does not close a dredged channel two cells wide. Land on the tile stays land,
          // and unknown unknown: on canals the soundings' level is not the water's
          const known = sounded ? [p, p + 1, p + TILE_PIXELS, p + TILE_PIXELS + 1].filter((i) => sounded[i] !== NONE).map((i) => sounded[i]!).sort((a, b) => a - b) : []
          if (known.length >= 2 && code !== LAND && code !== UNKNOWN) {
            const correction = correctionFor(lowest(), lake?.(2 * x, 2 * y) ?? false)
            grid.coarse[cell] = 0
            grid.depth[cell] = correction ? known[known.length >> 2]! - correction.cm : UNKNOWN
            grid.uncertainty[cell] = correction ? Math.min(255, correction.uncertainty) : 0
            continue
          }
          if (code >= UNKNOWN) {
            grid.depth[cell] = code
            continue
          }
          const correction = survey.lowWater ? NO_CORRECTION : correctionFor(lowest(), lake?.(2 * x, 2 * y) ?? false)
          grid.depth[cell] = correction ? Math.min(...four) - correction.cm : UNKNOWN
          grid.uncertainty[cell] = correction ? Math.min(255, correction.uncertainty) : 0
        }
      }
    }
  }
}

/** Shallow water nearer to land than a coarse survey's cells are wide: doubtful. */
function doubt(grid: Grid, coarse: Uint16Array): void {
  const { width, height, depth, cellM } = grid
  const away = distanceFrom(width, height, (i) => depth[i] === LAND, 250)
  const columns = Math.ceil(width / BLOCK)
  for (let i = 0; i < depth.length; i++) {
    if (depth[i]! >= BELIEVED_CM || !grid.coarse[i]) continue
    const cell = coarse[Math.floor(Math.floor(i / width) / BLOCK) * columns + Math.floor((i % width) / BLOCK)]!
    if (cell && (away[i]! / 10) * cellM <= cell) depth[i] = DOUBTFUL
  }
}

/** How far each cell is from the nearest `is` cell, in tenths of a cell, at most `most` (up to 255). */
export function distanceFrom(width: number, height: number, is: (i: number) => boolean, most: number): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let i = 0; i < out.length; i++) out[i] = is(i) ? 0 : most
  // there and back, each cell from those before it: the innermost loops of many a preparation
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      let off = out[i]!
      if (!off) continue
      if (x && out[i - 1]! + 10 < off) off = out[i - 1]! + 10
      if (y) {
        if (out[i - width]! + 10 < off) off = out[i - width]! + 10
        if (x && out[i - width - 1]! + 14 < off) off = out[i - width - 1]! + 14
        if (x < width - 1 && out[i - width + 1]! + 14 < off) off = out[i - width + 1]! + 14
      }
      out[i] = off
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1, i = y * width + x; x >= 0; x--, i--) {
      let off = out[i]!
      if (!off) continue
      if (x < width - 1 && out[i + 1]! + 10 < off) off = out[i + 1]! + 10
      if (y < height - 1) {
        if (out[i + width]! + 10 < off) off = out[i + width]! + 10
        if (x < width - 1 && out[i + width + 1]! + 14 < off) off = out[i + width + 1]! + 14
        if (x && out[i + width - 1]! + 14 < off) off = out[i + width - 1]! + 14
      }
      out[i] = off
    }
  }
  return out
}

/** Cells no route may enter: land, and ground that falls dry. */
export const closed = (depth: number) => depth >= DRYING

/** The deepest water within so many cells of each (a square), at most `most` (cm); what is closed, unknown or doubtful doesn't count. */
export function deepestAround(grid: Grid, reach: number, most: number): Int16Array<ArrayBuffer> {
  const { width, height, depth } = grid
  const out = new Int16Array(width * height)
  for (let i = 0; i < out.length; i++) out[i] = depth[i]! >= DOUBTFUL || closed(depth[i]!) ? 0 : Math.min(most, depth[i]!)
  const longest = Math.max(width, height)
  const line = new Int16Array(longest)
  const queue = new Int32Array(longest)
  // the largest of a moving window, first along the rows, then along the columns
  const along = (start: number, step: number, n: number) => {
    for (let k = 0; k < n; k++) line[k] = out[start + k * step]!
    let [first, last] = [0, 0]
    for (let k = 0; k < n + reach; k++) {
      if (k < n) {
        while (last > first && line[queue[last - 1]!]! <= line[k]!) last--
        queue[last++] = k
      }
      if (queue[first]! < k - 2 * reach) first++
      if (k >= reach) out[start + (k - reach) * step] = line[queue[first]!]!
    }
  }
  for (let y = 0; y < height; y++) along(y * width, 1, width)
  for (let x = 0; x < width; x++) along(x, width, height)
  return out
}
