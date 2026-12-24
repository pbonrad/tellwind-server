import { readFile } from 'node:fs/promises'
import type { Pool } from '../db.ts'
import { VERSION } from '../version.ts'

/**
 * Open Waters Seamap vector tiles (release 0.22): OpenStreetMap's seamarks and waterways, from the provider of the
 * Sea chart. The server fetches the z14 tiles along a planned route, once, and keeps them in `seamap_tiles` (30 days),
 * so routes in the same waters share them. Only tiles near the line are fetched, never a whole area.
 */
export const SEAMAP_ZOOM = 14
export const DEFAULT_SEAMAP_URL = 'https://tiles.openwaters.io/seamap'
const MAX_AGE_MS = 30 * 86_400_000
const USER_AGENT = `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)`

export interface TileId {
  x: number
  y: number
}

/** A tile's bytes; null: there is no such tile (nothing mapped there). Throws when the source cannot be reached. */
export type TileSource = (z: number, x: number, y: number) => Promise<Uint8Array | null>

const tileX = (lon: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)))
const tileY = (lat: number, n: number) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180
  return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)))
}

/**
 * The tiles within `bufferM` of a line ([lon, lat] points): the line is walked in steps of a quarter of the buffer
 * (at least every 100 m), and the box of `bufferM` around each step adds its tiles. A long passage costs tiles along
 * its line, not its bounding box.
 */
export function tilesAlong(coordinates: number[][], bufferM: number, zoom = SEAMAP_ZOOM): TileId[] {
  const n = 2 ** zoom
  const seen = new Map<string, TileId>()
  const add = (lon: number, lat: number) => {
    const dLat = bufferM / 111_320
    const dLon = bufferM / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)))
    for (let x = tileX(lon - dLon, n); x <= tileX(lon + dLon, n); x++) {
      for (let y = tileY(lat + dLat, n); y <= tileY(lat - dLat, n); y++) seen.set(`${x}/${y}`, { x, y })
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
 * Tiles over HTTP(S), or from a folder (`file://…/{z}/{x}/{y}.pbf`: tests, the e2e and screenshot servers, which never
 * go out to the internet).
 */
export function tileSource(baseUrl: string, opts: { timeoutMs?: number } = {}): TileSource {
  const base = baseUrl.replace(/\/+$/, '')
  if (base.startsWith('file://')) {
    return async (z, x, y) => {
      try {
        return new Uint8Array(await readFile(new URL(`${base}/${z}/${x}/${y}.pbf`)))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    }
  }
  return async (z, x, y) => {
    const res = await fetch(`${base}/${z}/${x}/${y}.pbf`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    })
    if (res.status === 404 || res.status === 204) return null
    // the status only: never the whole answer in the log
    if (!res.ok) throw new Error(`Seamap tiles: HTTP ${res.status}`)
    return new Uint8Array(await res.arrayBuffer())
  }
}

/** Tiles from the cache, the missing and old ones from the source (a few at a time). */
export class SeamapTiles {
  readonly #pool: Pool
  readonly #source: TileSource
  readonly #concurrency: number

  constructor(opts: { pool: Pool; source: TileSource; concurrency?: number }) {
    this.#pool = opts.pool
    this.#source = opts.source
    this.#concurrency = opts.concurrency ?? 4
  }

  /**
   * Each tile's bytes (null: no such tile). Throws when a tile could not be fetched: the route is tried again later.
   * `signal`: no more are fetched once aborted, and it throws; those fetched are kept.
   */
  async get(tiles: TileId[], now = new Date(), signal?: AbortSignal): Promise<Array<TileId & { data: Uint8Array | null }>> {
    if (!tiles.length) return []
    const { rows } = await this.#pool.query<{ x: number; y: number; data: Buffer | null }>(
      `SELECT x, y, data FROM seamap_tiles t JOIN unnest($2::int[], $3::int[]) AS w(x, y) USING (x, y)
        WHERE t.z = $1 AND t.fetched_at > $4`,
      [SEAMAP_ZOOM, tiles.map((t) => t.x), tiles.map((t) => t.y), new Date(now.getTime() - MAX_AGE_MS)],
    )
    const cached = new Map<string, Uint8Array | null>(rows.map((r) => [`${r.x}/${r.y}`, r.data ? new Uint8Array(r.data) : null]))
    const missing = tiles.filter((t) => !cached.has(`${t.x}/${t.y}`))
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        signal?.throwIfAborted()
        const t = missing[next++]!
        const data = await this.#source(SEAMAP_ZOOM, t.x, t.y)
        await this.#pool.query(
          `INSERT INTO seamap_tiles (z, x, y, data, fetched_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (z, x, y) DO UPDATE SET data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
          [SEAMAP_ZOOM, t.x, t.y, data ? Buffer.from(data) : null, now],
        )
        cached.set(`${t.x}/${t.y}`, data)
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.#concurrency, missing.length) }, worker))
    return tiles.map((t) => ({ ...t, data: cached.get(`${t.x}/${t.y}`) ?? null }))
  }
}
