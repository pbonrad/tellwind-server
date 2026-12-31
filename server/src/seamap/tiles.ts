import type { Pool } from '../db.ts'
import { TileCache, tilesAlong as along, tileSource as source, type Tile, type TileId, type TileSource } from '../geo/tiles.ts'

/**
 * Open Waters Seamap vector tiles (release 0.22): OpenStreetMap's seamarks and waterways, from the provider of the
 * Sea chart. The server fetches the z14 tiles along a planned route, once, and keeps them in `seamap_tiles` (30 days).
 */
export const SEAMAP_ZOOM = 14
export const DEFAULT_SEAMAP_URL = 'https://tiles.openwaters.io/seamap'
const MAX_AGE_MS = 30 * 86_400_000

export type { TileId, TileSource } from '../geo/tiles.ts'

export const tilesAlong = (coordinates: number[][], bufferM: number, zoom = SEAMAP_ZOOM): TileId[] => along(coordinates, bufferM, zoom)

export const tileSource = (baseUrl: string, opts: { timeoutMs?: number } = {}): TileSource => source(baseUrl, { name: 'Seamap', extension: 'pbf', ...opts })

export class SeamapTiles {
  readonly #cache: TileCache

  constructor(opts: { pool: Pool; source: TileSource; concurrency?: number }) {
    this.#cache = new TileCache({ ...opts, table: 'seamap_tiles', maxAgeMs: MAX_AGE_MS })
  }

  /** Each tile's bytes; see `TileCache.get`. */
  get(tiles: TileId[], now = new Date(), signal?: AbortSignal, zoom = SEAMAP_ZOOM): Promise<Tile[]> {
    return this.#cache.get(zoom, tiles, now, signal)
  }

  /** Fetches the missing ones for later; see `TileCache.load`. */
  load(tiles: TileId[], zoom = SEAMAP_ZOOM, now = new Date(), signal?: AbortSignal): Promise<number> {
    return this.#cache.load(zoom, tiles, now, signal)
  }
}
