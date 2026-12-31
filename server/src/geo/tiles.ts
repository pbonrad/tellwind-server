import { readFile } from 'node:fs/promises'
import type { Pool } from '../db.ts'
import { VERSION } from '../version.ts'

/**
 * Map tiles the server reads itself (Seamap: bridges, locks, rocks; Seascape: depths): fetched once where a line
 * needs them, a few at a time, and kept in the database, so routes in the same waters share them. Whole areas only for suggested routes: what a search needs, and ahead of it (routing/ahead.ts).
 */
const USER_AGENT = `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)`

export interface TileId {
  x: number
  y: number
}

export interface Tile extends TileId {
  /** null: there is no such tile. */
  data: Uint8Array | null
}

/** A tile's bytes; null: there is no such tile (nothing mapped there). Throws when the source cannot be reached. */
export type TileSource = (z: number, x: number, y: number) => Promise<Uint8Array | null>

/** Web Mercator: x and y from 0 to `size` (a zoom's tiles or pixels across the world), not rounded. */
export const mercatorX = (lon: number, size: number) => ((lon + 180) / 360) * size
export const mercatorY = (lat: number, size: number) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * size
}
export const mercatorLon = (x: number, size: number) => (x / size) * 360 - 180
export const mercatorLat = (y: number, size: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI

const inWorld = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)))

/**
 * The tiles within `bufferM` of a line ([lon, lat] points): the line is walked in steps of a quarter of the buffer
 * (at least every 100 m), and the box of `bufferM` around each step adds its tiles. A long passage costs tiles along
 * its line, not its bounding box.
 */
export function tilesAlong(coordinates: number[][], bufferM: number, zoom: number): TileId[] {
  const n = 2 ** zoom
  const seen = new Map<string, TileId>()
  const add = (lon: number, lat: number) => {
    const dLat = bufferM / 111_320
    const dLon = bufferM / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)))
    const x1 = inWorld(mercatorX(lon + dLon, n), n)
    const y1 = inWorld(mercatorY(lat - dLat, n), n)
    for (let x = inWorld(mercatorX(lon - dLon, n), n); x <= x1; x++) {
      for (let y = inWorld(mercatorY(lat + dLat, n), n); y <= y1; y++) seen.set(`${x}/${y}`, { x, y })
    }
  }
  const step = Math.min(100, bufferM / 4)
  for (let i = 0; i < coordinates.length; i++) {
    const [lon, lat] = coordinates[i]!
    add(lon!, lat!)
    const next = coordinates[i + 1]
    if (!next) break
    const dx = (next[0]! - lon!) * 111_320 * Math.cos((lat! * Math.PI) / 180)
    const dy = (next[1]! - lat!) * 111_320
    const parts = Math.ceil(Math.hypot(dx, dy) / step)
    for (let k = 1; k < parts; k++) add(lon! + ((next[0]! - lon!) * k) / parts, lat! + ((next[1]! - lat!) * k) / parts)
  }
  return [...seen.values()]
}

/**
 * Tiles over HTTP(S), or from a folder (`file://…/{z}/{x}/{y}.<extension>`: tests, the e2e and screenshot servers,
 * which never go out to the internet). `name` is for errors.
 */
export function tileSource(baseUrl: string, opts: { name: string; extension: string; timeoutMs?: number }): TileSource {
  const base = baseUrl.replace(/\/+$/, '')
  if (base.startsWith('file://')) {
    return async (z, x, y) => {
      try {
        return new Uint8Array(await readFile(new URL(`${base}/${z}/${x}/${y}.${opts.extension}`)))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    }
  }
  return async (z, x, y) => {
    const res = await fetch(`${base}/${z}/${x}/${y}.${opts.extension}`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    })
    if (res.status === 404 || res.status === 204) return null
    // the status only: never the whole answer in the log
    if (!res.ok) throw new Error(`${opts.name} tiles: HTTP ${res.status}`)
    return new Uint8Array(await res.arrayBuffer())
  }
}

export interface TileCacheOptions {
  pool: Pool
  source: TileSource
  /** (z, x, y, data, fetched_at) */
  table: 'seamap_tiles' | 'seascape_tiles' | 'seascape_coverage' | 'sounding_tiles'
  maxAgeMs: number
  /** An old tile is used when it cannot be fetched again (default: it counts as missing). */
  staleOnError?: boolean
  concurrency?: number
}

/** Tiles from the database, the missing and old ones from the source (a few at a time). */
export class TileCache {
  readonly #opts: TileCacheOptions

  constructor(opts: TileCacheOptions) {
    this.#opts = opts
  }

  /**
   * Each tile's bytes (null: no such tile). Throws when a tile could not be fetched: the route is tried again later.
   * `signal`: no more are fetched once aborted, and it throws; those fetched are kept.
   */
  async get(zoom: number, tiles: TileId[], now = new Date(), signal?: AbortSignal): Promise<Tile[]> {
    if (!tiles.length) return []
    const { pool, table, maxAgeMs, staleOnError = false } = this.#opts
    const { rows } = await pool.query<{ x: number; y: number; data: Buffer | null; fresh: boolean }>(
      `SELECT x, y, data, fetched_at > $4 AS fresh FROM ${table} t JOIN unnest($2::int[], $3::int[]) AS w(x, y) USING (x, y)
        WHERE t.z = $1 AND (fetched_at > $4 OR $5)`,
      [zoom, tiles.map((t) => t.x), tiles.map((t) => t.y), new Date(now.getTime() - maxAgeMs), staleOnError],
    )
    const known = new Map<string, Uint8Array | null>(rows.map((r) => [`${r.x}/${r.y}`, r.data ? new Uint8Array(r.data) : null]))
    const fresh = new Set(rows.filter((r) => r.fresh).map((r) => `${r.x}/${r.y}`))
    const missing = tiles.filter((t) => !fresh.has(`${t.x}/${t.y}`))
    await this.#fetch(zoom, missing, known, now, signal)
    return tiles.map((t) => ({ ...t, data: known.get(`${t.x}/${t.y}`) ?? null }))
  }

  /** Fetches the missing and old ones among them for later, without reading the others; how many. Throws when one cannot be fetched. */
  async load(zoom: number, tiles: TileId[], now = new Date(), signal?: AbortSignal): Promise<number> {
    if (!tiles.length) return 0
    const { rows: missing } = await this.#opts.pool.query<TileId>(
      `SELECT w.x, w.y FROM unnest($2::int[], $3::int[]) WITH ORDINALITY AS w(x, y, i)
        WHERE NOT EXISTS (SELECT 1 FROM ${this.#opts.table} t WHERE t.z = $1 AND t.x = w.x AND t.y = w.y AND t.fetched_at > $4) ORDER BY w.i`,
      [zoom, tiles.map((t) => t.x), tiles.map((t) => t.y), new Date(now.getTime() - this.#opts.maxAgeMs)],
    )
    await this.#fetch(zoom, missing, null, now, signal)
    return missing.length
  }

  /** Into the table and, unless null, into `known`; one known already stays as it is when it cannot be fetched again. */
  async #fetch(zoom: number, missing: TileId[], known: Map<string, Uint8Array | null> | null, now: Date, signal: AbortSignal | undefined): Promise<void> {
    const { pool, source, table, concurrency = 4 } = this.#opts
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        signal?.throwIfAborted()
        const t = missing[next++]!
        const key = `${t.x}/${t.y}`
        let data: Uint8Array | null
        try {
          data = await source(zoom, t.x, t.y)
        } catch (err) {
          if (known?.has(key)) continue
          throw err
        }
        await pool.query(
          `INSERT INTO ${table} (z, x, y, data, fetched_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (z, x, y) DO UPDATE SET data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
          [zoom, t.x, t.y, data ? Buffer.from(data) : null, now],
        )
        known?.set(key, data)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker))
  }
}
