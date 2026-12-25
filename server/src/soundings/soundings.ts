import { promisify } from 'node:util'
import { deflate, inflate } from 'node:zlib'
import type { Pool } from '../db.ts'
import { TileCache, type TileId } from '../geo/tiles.ts'

/**
 * Official soundings of a country (0.36.0, owner's decision 2026-12-25, for the Netherlands; more as further
 * `SoundingSource`s) on top of Seascape's depths, where a survey may be years old: the bar off Harlingen, 1.8 m there and dredged
 * to 3.3. An addition only: everything works without them, and where there are none or they are out of reach Seascape's
 * depths count. Read for the tiles a route needs, never for a whole country. Not for navigation.
 */
export interface SoundingSource {
  /** Whether a tile lies in the country. */
  covers(z: number, x: number, y: number): boolean
  /** The shallowest of each pixel of a depth tile (cm below the national level, less than 0: above it) or `NONE`; null: none in it. Throws when out of reach. */
  tile(z: number, x: number, y: number): Promise<Int16Array | null>
}
export const NONE = 32_767
const MAX_AGE_MS = 30 * 86_400_000
/** After a failure nothing is asked for so long. */
const PAUSE_MS = 5 * 60_000

const [pack, unpack] = [promisify(deflate), promisify(inflate)]

export interface SoundingTiles {
  /** By `x/y`. */
  tiles: Map<string, Int16Array>
  /** false: some could not be had; worth another try later. */
  complete: boolean
}

export class Soundings {
  readonly #sources: SoundingSource[]
  readonly #cache: TileCache
  #pausedUntil = 0

  constructor(pool: Pool, sources: SoundingSource[]) {
    this.#sources = sources
    this.#cache = new TileCache({
      pool,
      table: 'sounding_tiles',
      maxAgeMs: MAX_AGE_MS,
      staleOnError: true,
      source: async (z, x, y) => {
        const tile = await this.#sources.find((s) => s.covers(z, x, y))!.tile(z, x, y)
        return tile && new Uint8Array(await pack(new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength)))
      },
    })
  }

  /** Those of some depth tiles; what cannot be had is left out, never an error. */
  async get(zoom: number, wanted: TileId[], signal?: AbortSignal): Promise<SoundingTiles> {
    const mine = wanted.filter((t) => this.#sources.some((s) => s.covers(zoom, t.x, t.y)))
    const tiles = new Map<string, Int16Array>()
    if (!mine.length) return { tiles, complete: true }
    if (Date.now() < this.#pausedUntil) return { tiles, complete: false }
    try {
      for (const t of await this.#cache.get(zoom, mine, new Date(), signal)) {
        if (!t.data) continue
        const bytes = await unpack(t.data)
        tiles.set(`${t.x}/${t.y}`, new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))
      }
      return { tiles, complete: true }
    } catch {
      signal?.throwIfAborted()
      this.#pausedUntil = Date.now() + PAUSE_MS
      return { tiles, complete: false }
    }
  }
}
