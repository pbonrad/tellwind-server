import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Pool } from '../db.ts'
import type { Soundings, SoundingTiles } from '../soundings/soundings.ts'
import { TileCache, tileSource, type Tile, type TileId, type TileSource } from '../geo/tiles.ts'

/**
 * Open Waters Seascape (release 0.33): water depths of the world in one set of tiles, merged from public surveys
 * (ODbL, "© Open Waters: Seascape, © OpenStreetMap contributors"). Two kinds of tiles are read:
 * - depths: lossless WebP of 512 × 512 pixels, the depth in the colours. Zoom 11 (23 m a pixel in the Netherlands) for the
 *   line, zoom 8 to tell lakes from the sea (waters.ts). Coarser zooms keep the shallowest value;
 *   Zoom 13 for a second look at a few places (along.ts);
 * - coverage: which survey a depth comes from (vector tiles, zoom 8), for its reference level (datum.ts).
 * Kept in `seascape_tiles` and `seascape_coverage` for 180 days; an old one is used when it cannot be fetched again.
 */
export const DEFAULT_SEASCAPE_URL = 'https://tiles.openwaters.io/seascape'
export const DEPTH_ZOOM = 11
/** A second look where a detailed survey reads too little beside a line (along.ts): 6 m a pixel in England, about 28 KB a tile. */
export const FINE_ZOOM = 13
/** The zoom of the tiles that tell lakes from the sea, and of the coverage tiles. */
export const OVERVIEW_ZOOM = 8
export const TILE_PIXELS = 512
const MAX_AGE_MS = 180 * 86_400_000

/** A pixel's depth in cm (reference level as surveyed), or one of these codes. */
export const LAND = 32_767
/** Falls dry at low water. `>= DRYING`: no water at low tide. */
export const DRYING = 32_766
export const UNKNOWN = 32_765
const DEEPEST = 32_000

let decoder: Promise<(data: ArrayBuffer) => Promise<{ data: Uint8ClampedArray; width: number; height: number }>> | undefined

/** The WebP decoder (WebAssembly): in Node its file is loaded by hand, and the browser's `ImageData` supplied. */
async function webpDecoder() {
  const { default: decode, init } = await import('@jsquash/webp/decode.js')
  const wasm = await readFile(createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm'))
  const g = globalThis as Record<string, unknown>
  g.ImageData ??= class {
    data: Uint8ClampedArray
    width: number
    height: number
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data
      this.width = width
      this.height = height
    }
  }
  // Node's types leave WebAssembly to the browser's
  const { compile } = g.WebAssembly as { compile(bytes: Uint8Array): Promise<object> }
  await (init as unknown as (module: object) => Promise<void>)(await compile(wasm))
  return decode as unknown as Awaited<NonNullable<typeof decoder>>
}

/** A depth tile's pixels, row by row; null when it cannot be read: its depths are not known. */
export async function decodeDepths(tile: Uint8Array): Promise<Int16Array | null> {
  decoder ??= webpDecoder()
  const decode = await decoder
  let image: { data: Uint8ClampedArray; width: number; height: number }
  try {
    image = await decode(tile.slice().buffer as ArrayBuffer)
  } catch {
    return null
  }
  if (image?.width !== TILE_PIXELS || image.height !== TILE_PIXELS) return null
  const out = new Int16Array(TILE_PIXELS * TILE_PIXELS)
  const d = image.data
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    // metres above the reference level, so depths are negative; 0, 1 and 2 are codes
    const v = d[p]! * 256 + d[p + 1]! + d[p + 2]! / 256 - 32_768
    out[i] = v >= 1.5 ? LAND : v >= 0.5 ? DRYING : v > -0.002 ? UNKNOWN : Math.min(DEEPEST, Math.floor(-v * 100))
  }
  return out
}

export class SeascapeTiles {
  readonly #depths: TileCache
  readonly #coverage: TileCache
  readonly #soundings: Soundings | undefined

  constructor(opts: { pool: Pool; depths: TileSource; coverage: TileSource; concurrency?: number; soundings?: Soundings | undefined }) {
    const { pool, depths, coverage, concurrency = 4 } = opts
    this.#soundings = opts.soundings
    const shared = { pool, concurrency, maxAgeMs: MAX_AGE_MS, staleOnError: true }
    this.#depths = new TileCache({ ...shared, source: depths, table: 'seascape_tiles' })
    this.#coverage = new TileCache({ ...shared, source: coverage, table: 'seascape_coverage' })
  }

  /** Tiles from `baseUrl` (`…/{z}/{x}/{y}.webp` and `…/coverage/{z}/{x}/{y}.pbf`). */
  static from(pool: Pool, baseUrl: string, soundings?: Soundings): SeascapeTiles {
    const base = baseUrl.replace(/\/+$/, '')
    return new SeascapeTiles({
      pool,
      soundings,
      depths: tileSource(base, { name: 'Seascape', extension: 'webp' }),
      coverage: tileSource(`${base}/coverage`, { name: 'Seascape coverage', extension: 'pbf' }),
    })
  }

  /** Depth tiles as stored (`decodeDepths`); see `TileCache.get`. */
  depths(zoom: number, tiles: TileId[], signal?: AbortSignal): Promise<Tile[]> {
    return this.#depths.get(zoom, tiles, new Date(), signal)
  }

  /** Official soundings in some depth tiles, where a country has them: they count before the tile's own depths. */
  async soundings(tiles: TileId[], signal?: AbortSignal): Promise<SoundingTiles> {
    return (await this.#soundings?.get(DEPTH_ZOOM, tiles, signal)) ?? { tiles: new Map(), looks: async () => null, complete: true }
  }

  /** Fetches what a search over these depth tiles (zoom 11) reads and is not there yet: their depths, surveys and soundings, and the tiles around that tell lakes from the sea (waters.ts). How many. */
  async load(tiles: TileId[], now = new Date(), signal?: AbortSignal): Promise<number> {
    const f = 2 ** (DEPTH_ZOOM - OVERVIEW_ZOOM)
    const n = 2 ** OVERVIEW_ZOOM
    const [own, around] = [new Map<string, TileId>(), new Map<string, TileId>()]
    for (const t of tiles) {
      const [x, y] = [Math.floor(t.x / f), Math.floor(t.y / f)]
      if (own.has(`${x}/${y}`)) continue
      own.set(`${x}/${y}`, { x, y })
      for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) if (i >= 0 && j >= 0 && i < n && j < n) around.set(`${i}/${j}`, { x: i, y: j })
    }
    let fetched = await this.#coverage.load(OVERVIEW_ZOOM, [...own.values()], now, signal)
    fetched += await this.#depths.load(OVERVIEW_ZOOM, [...around.values()], now, signal)
    fetched += await this.#depths.load(DEPTH_ZOOM, tiles, now, signal)
    return fetched + ((await this.#soundings?.load(DEPTH_ZOOM, tiles, now, signal)) ?? 0)
  }

  coverage(tiles: TileId[], signal?: AbortSignal): Promise<Tile[]> {
    return this.#coverage.get(OVERVIEW_ZOOM, tiles, new Date(), signal)
  }
}
