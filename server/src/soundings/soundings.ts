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
  /** `LOOKS` × `LOOKS` depths in each pixel of a depth tile, in rows across the tile (cm below the national level, less than 0: above it) or `NONE`; null: none in it. Throws when out of reach. */
  tile(z: number, x: number, y: number): Promise<Int16Array | null>
}
export const NONE = 32_767
/** Looks across a pixel of 23 m: a breakwater's stones on its edge are not the water in its middle (2026-12-26, the entrance of Seaport Marina, IJmuiden). */
export const LOOKS = 3
const MAX_AGE_MS = 30 * 86_400_000
/** After a failure nothing is asked for so long. */
const PAUSE_MS = 5 * 60_000

const [deflated, inflated] = [promisify(deflate), promisify(inflate)]
const pack = (v: Int16Array) => deflated(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
const unpack = async (data: Uint8Array) => {
  const bytes = await inflated(data)
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

/** The shallowest look of each pixel, or `NONE`. */
export function shallowest(looks: Int16Array): Int16Array {
  const across = Math.sqrt(looks.length)
  const n = across / LOOKS
  // NONE is the largest value there is
  const out = new Int16Array(n * n).fill(NONE)
  for (let i = 0; i < looks.length; i++) {
    const p = Math.floor(Math.floor(i / across) / LOOKS) * n + Math.floor((i % across) / LOOKS)
    if (looks[i]! < out[p]!) out[p] = looks[i]!
  }
  return out
}

export interface SoundingTiles {
  /** By `x/y`, the shallowest of each pixel. */
  tiles: Map<string, Int16Array>
  /** All looks of one of them, unpacked on asking: nine times as many. */
  looks(key: string): Promise<Int16Array | null>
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
        if (!tile) return null
        // the length of the first part, the pixels, the looks: the search needs only the pixels
        const pixels = await pack(shallowest(tile))
        const head = Buffer.alloc(4)
        head.writeUInt32LE(pixels.length)
        return new Uint8Array(Buffer.concat([head, pixels, await pack(tile)]))
      },
    })
  }

  /** Fetches the missing ones for later; how many. Out of reach: none, never an error. */
  async load(zoom: number, wanted: TileId[], now = new Date(), signal?: AbortSignal): Promise<number> {
    if (Date.now() < this.#pausedUntil) return 0
    try {
      return await this.#cache.load(zoom, wanted.filter((t) => this.#sources.some((s) => s.covers(zoom, t.x, t.y))), now, signal)
    } catch {
      signal?.throwIfAborted()
      this.#pausedUntil = Date.now() + PAUSE_MS
      return 0
    }
  }

  /** Those of some depth tiles; what cannot be had is left out, never an error. */
  async get(zoom: number, wanted: TileId[], signal?: AbortSignal): Promise<SoundingTiles> {
    const mine = wanted.filter((t) => this.#sources.some((s) => s.covers(zoom, t.x, t.y)))
    const tiles = new Map<string, Int16Array>()
    const packed = new Map<string, Uint8Array>()
    const looks = async (key: string) => {
      const data = packed.get(key)
      return data ? unpack(data) : null
    }
    if (!mine.length) return { tiles, looks, complete: true }
    if (Date.now() < this.#pausedUntil) return { tiles, looks, complete: false }
    try {
      for (const t of await this.#cache.get(zoom, mine, new Date(), signal)) {
        if (!t.data) continue
        const end = 4 + new DataView(t.data.buffer, t.data.byteOffset).getUint32(0, true)
        tiles.set(`${t.x}/${t.y}`, await unpack(t.data.subarray(4, end)))
        packed.set(`${t.x}/${t.y}`, t.data.subarray(end))
      }
      return { tiles, looks, complete: true }
    } catch {
      signal?.throwIfAborted()
      this.#pausedUntil = Date.now() + PAUSE_MS
      return { tiles, looks, complete: false }
    }
  }
}
