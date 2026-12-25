import { perDegree } from '../geo/line.ts'
import { mercatorLat, mercatorLon, mercatorX, mercatorY, tilesAlong, type TileId } from '../geo/tiles.ts'
import { lowWaterAt, TIDELESS_M } from './datum.ts'
import { decodeDepths, DEPTH_ZOOM, DRYING, OVERVIEW_ZOOM, TILE_PIXELS as N, type SeascapeTiles } from './tiles.ts'

/**
 * Lakes. The grid of the lowest tide (datum.ts) reaches across dikes: on the IJsselmeer beside the Afsluitdijk it
 * says 0.4 m, more towards the Wadden Sea, though there is no tide. So a lake is recognised as a whole, on the coarse
 * tiles (zoom 8): water closed all round within 3 × 3 tiles (280 km in the Netherlands) whose usual value in the grid is
 * almost none. Ground that falls dry divides waters as land does. Closed matters: the North Sea is one water with
 * the Baltic.
 * Checked on 2026-12-24 on 22 coasts: IJsselmeer and Markermeer, Ringkøbing Fjord, the Szczecin Lagoon; closed but
 * tidal waters (Golfe du Morbihan, Seattle) are not taken for lakes.
 */
const WINDOW = 3 * N
/** Every so many pixels of a water the grid is asked. */
const EVERY = 7
const KEPT = 12

/** Marks each separate water (4 neighbours) with a number from 0; dry pixels −1. `visit` sees every pixel once. */
function separate(wet: (i: number) => boolean, width: number, visit: (water: number, i: number) => void): Int32Array {
  const size = width * width
  const water = new Int32Array(size).fill(-1)
  const stack = new Int32Array(size)
  let count = 0
  for (let start = 0; start < size; start++) {
    if (water[start]! >= 0 || !wet(start)) continue
    let top = 0
    stack[top++] = start
    water[start] = count
    while (top) {
      const i = stack[--top]!
      visit(count, i)
      const x = i % width
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < width - 1 ? i + 1 : -1) : k === 2 ? i - width : i + width
        if (j < 0 || j >= size || water[j]! >= 0 || !wet(j)) continue
        water[j] = count
        stack[top++] = j
      }
    }
    count++
  }
  return water
}

/** What water lies at a place: a lake, the sea (or a river open to it), neither close by, or not known (no depth tile there). */
export type Water = 'lake' | 'sea' | 'inland' | 'unknown'
/** Water this far from a place counts as its own (m): harbours are often land on the tiles. */
const CLOSE_M = 2000

interface Overview {
  /** 1 lake, 2 other water, 0 dry. */
  pixels: Uint8Array
  /** There is a lake. */
  any: boolean
}
const overviewOf = (tile: TileId): TileId => {
  const f = 2 ** (DEPTH_ZOOM - OVERVIEW_ZOOM)
  return { x: Math.floor(tile.x / f), y: Math.floor(tile.y / f) }
}

interface Votes {
  lake: number
  sea: number
}

export class Lakes {
  readonly #tiles: SeascapeTiles
  /** The last few overview tiles. */
  readonly #found = new Map<string, Promise<Overview>>()

  constructor(tiles: SeascapeTiles) {
    this.#tiles = tiles
  }

  /** The water nearest to a place, within CLOSE_M. Throws when the tiles cannot be fetched. */
  async at(lat: number, lon: number): Promise<Water> {
    const size = 2 ** DEPTH_ZOOM * N
    const [px, py] = [mercatorX(lon, size), mercatorY(lat, size)]
    const reach = CLOSE_M / (perDegree(lat)[1] * (360 / size))
    let best: { water: Water; off: number } = { water: 'inland', off: Infinity }
    let read = false
    for (const tile of await this.#tiles.depths(DEPTH_ZOOM, tilesAlong([[lon, lat]], CLOSE_M, DEPTH_ZOOM))) {
      const depths = tile.data ? await decodeDepths(tile.data) : null
      if (!depths) continue
      read = true
      const waters = await this.#waters(tile, depths)
      const [left, top] = [tile.x * N, tile.y * N]
      for (let y = Math.max(0, Math.floor(py - top - reach)); y < Math.min(N, py - top + reach); y += 2) {
        for (let x = Math.max(0, Math.floor(px - left - reach)); x < Math.min(N, px - left + reach); x += 2) {
          const off = Math.hypot(left + x + 1 - px, top + y + 1 - py)
          if (off > reach || off >= best.off) continue
          const v = waters(x, y)
          if (v && v.lake + v.sea > 0) best = { water: v.lake > v.sea ? 'lake' : 'sea', off }
        }
      }
    }
    return read ? best.water : 'unknown'
  }

  /** The lake pixels of a depth tile (zoom 11, in blocks of 2 × 2 pixels), or null when it has none. */
  async inTile(tile: TileId, depths: Int16Array): Promise<((x: number, y: number) => boolean) | null> {
    if (!(await this.#overview(overviewOf(tile))).any) return null
    const waters = await this.#waters(tile, depths)
    if (!waters.lakes) return null
    return (x, y) => {
      const v = waters(x, y)
      return v !== undefined && v.lake > v.sea
    }
  }

  /** The separate waters of a depth tile: what the overview shows of the one at a pixel; none on dry ground. */
  async #waters(tile: TileId, depths: Int16Array): Promise<((x: number, y: number) => Votes | undefined) & { lakes: boolean }> {
    const f = 2 ** (DEPTH_ZOOM - OVERVIEW_ZOOM)
    const { pixels } = await this.#overview(overviewOf(tile))
    // the water here belongs to a lake when most of what the overview shows of it does: narrow harbours are not on it
    const half = N / 2
    const dry = (i: number) => {
      const p = Math.floor(i / half) * 2 * N + (i % half) * 2
      return depths[p]! >= DRYING || depths[p + 1]! >= DRYING || depths[p + N]! >= DRYING || depths[p + N + 1]! >= DRYING
    }
    const votes: Votes[] = []
    const left = ((tile.x % f) * N) / f
    const above = ((tile.y % f) * N) / f
    const water = separate((i) => !dry(i), half, (w, i) => {
      const v = (votes[w] ??= { lake: 0, sea: 0 })
      const mark = pixels[(above + Math.floor((Math.floor(i / half) * 2) / f)) * N + left + Math.floor(((i % half) * 2) / f)]
      if (mark === 1) v.lake++
      else if (mark === 2) v.sea++
    })
    return Object.assign((x: number, y: number) => votes[water[(y >> 1) * half + (x >> 1)]!], { lakes: votes.some((v) => v.lake > v.sea) })
  }

  #overview(tile: TileId): Promise<Overview> {
    const key = `${tile.x}/${tile.y}`
    const known = this.#found.get(key)
    if (known) {
      this.#found.delete(key)
      this.#found.set(key, known)
      return known
    }
    const found = this.#find(tile)
    this.#found.set(key, found)
    // a failed look is not kept
    found.catch(() => this.#found.get(key) === found && this.#found.delete(key))
    if (this.#found.size > KEPT) this.#found.delete(this.#found.keys().next().value!)
    return found
  }

  /** The middle tile's pixels: 1 lake, 2 other water, 0 dry. */
  async #find(tile: TileId): Promise<Overview> {
    const n = 2 ** OVERVIEW_ZOOM
    const wanted = []
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const y = tile.y + dy
        if (y >= 0 && y < n) wanted.push({ x: (tile.x + dx + n) % n, y })
      }
    }
    const got = new Map((await this.#tiles.depths(OVERVIEW_ZOOM, wanted)).map((t) => [`${t.x}/${t.y}`, t.data]))
    // a tile that is missing could be sea: water beside it is not closed
    const open = 2
    const wet = new Uint8Array(WINDOW * WINDOW).fill(open)
    for (let ty = 0; ty < 3; ty++) {
      for (let tx = 0; tx < 3; tx++) {
        const data = got.get(`${(tile.x + tx - 1 + n) % n}/${tile.y + ty - 1}`)
        const depths = data ? await decodeDepths(data) : null
        if (!depths) continue
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) wet[(ty * N + y) * WINDOW + tx * N + x] = depths[y * N + x]! >= DRYING ? 0 : 1
        }
      }
    }
    const size = n * N
    const lon = (x: number) => mercatorLon((tile.x - 1) * N + x + 0.5, size)
    const lat = (y: number) => mercatorLat((tile.y - 1) * N + y + 0.5, size)
    const waters: { closed: boolean; seen: number; values: number[] }[] = []
    const water = separate((i) => wet[i] !== 0, WINDOW, (w, i) => {
      const it = (waters[w] ??= { closed: true, seen: 0, values: [] })
      const x = i % WINDOW
      const y = Math.floor(i / WINDOW)
      if (wet[i] === open || x === 0 || y === 0 || x === WINDOW - 1 || y === WINDOW - 1) it.closed = false
      if (!it.closed || it.seen++ % EVERY) return
      const low = lowWaterAt(lat(y), lon(x))
      if (low) it.values.push(low.value)
    })
    const lake = waters.map((w) => {
      if (!w.closed || !w.values.length) return false
      const sorted = w.values.sort((a, b) => a - b)
      return sorted[sorted.length >> 1]! < TIDELESS_M
    })
    const out = new Uint8Array(N * N)
    let any = false
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const w = water[(N + y) * WINDOW + N + x]!
        if (w < 0) continue
        out[y * N + x] = lake[w] ? 1 : 2
        any ||= lake[w]!
      }
    }
    return { pixels: out, any }
  }
}

