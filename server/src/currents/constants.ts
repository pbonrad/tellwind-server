import { promisify } from 'node:util'
import { deflate, inflate } from 'node:zlib'
import type { Pool } from '../db.ts'
import { perDegree } from '../geo/line.ts'
import type { Flow } from './grid.ts'
import { waves } from './harmonics.ts'
import { perPoint, REGIONS, type Constants } from './ready-made.ts'

/**
 * The tidal current at any time, past or to come, from constants at points along the channels (ready-made.ts), for where the
 * forecast doesn't reach. The tide alone: it knows no wind. A region's are fetched when first needed, then every 30 days.
 */
const [deflated, inflated] = [promisify(deflate), promisify(inflate)]
/** The nearest point counts, no further away than this (m): the points lie 0.2 to 1.8 km apart, closest in the channels. */
export const NEAR_M = 2000
const MAX_AGE_MS = 30 * 86_400_000
const PAUSE_MS = 15 * 60_000

type Kept = Constants & { fetchedAt: number }

export interface ConstantsOptions {
  pool: Pool
  load: (region: string) => Promise<Constants>
  onStored?: (() => void) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

export class TidalConstants {
  readonly #opts: ConstantsOptions
  readonly #now: () => number
  readonly #kept = new Map<string, Kept>()
  readonly #loading = new Map<string, Promise<Kept>>()
  readonly #paused = new Map<string, number>()

  constructor(opts: ConstantsOptions) {
    this.#opts = opts
    this.#now = opts.now ?? Date.now
  }

  /**
   * m/s at each time (ms). 'far': no point near enough; null: not covered; 'later': not here yet, on their way. With `wait` it waits for them, and
   * throws when they cannot be had.
   */
  async at(lat: number, lon: number, times: number[], wait = false): Promise<Flow[] | 'far' | 'later' | null> {
    const region = REGIONS.find((r) => lon >= r.west && lon <= r.east && lat >= r.south && lat <= r.north)?.name
    if (!region) return null
    let kept = this.#kept.get(region) ?? (await this.#stored(region))
    if (!kept || kept.fetchedAt + MAX_AGE_MS < this.#now()) {
      const fetching = this.#fetch(region)
      if (!kept && wait) kept = await fetching
      else fetching.catch(() => {})
    }
    if (!kept) return 'later'
    return flows(kept, lat, lon, times)
  }

  async #stored(region: string): Promise<Kept | undefined> {
    const { rows } = await this.#opts.pool.query<{ names: string[]; data: Buffer; fetched_at: Date }>('SELECT names, data, fetched_at FROM current_constants WHERE region = $1', [region])
    const row = rows[0]
    if (!row) return undefined
    const bytes = await inflated(row.data)
    const kept = { names: row.names, values: new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), fetchedAt: row.fetched_at.getTime() }
    this.#kept.set(region, kept)
    return kept
  }

  #fetch(region: string): Promise<Kept> {
    const known = this.#loading.get(region)
    if (known) return known
    const loading = (async () => {
      if ((this.#paused.get(region) ?? 0) > this.#now()) throw new Error('Currents: paused after a failure')
      try {
        const { names, values } = await this.#opts.load(region)
        const at = this.#now()
        await this.#opts.pool.query(
          `INSERT INTO current_constants (region, names, data, fetched_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (region) DO UPDATE SET names = EXCLUDED.names, data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
          [region, names, await deflated(new Uint8Array(values.buffer)), new Date(at)],
        )
        const kept = { names, values, fetchedAt: at }
        this.#kept.set(region, kept)
        this.#opts.onStored?.()
        return kept
      } catch (err) {
        this.#paused.set(region, this.#now() + PAUSE_MS)
        this.#opts.log?.warn({ err: { message: (err as Error).message }, region }, 'tidal currents could not be fetched')
        throw err
      }
    })().finally(() => this.#loading.delete(region))
    this.#loading.set(region, loading)
    return loading
  }
}

/** Pure: the flow at the nearest point. */
export function flows({ names, values }: Constants, lat: number, lon: number, times: number[]): Flow[] | 'far' {
  const [latM, lonM] = perDegree(lat)
  const width = perPoint(names)
  let [best, row] = [NEAR_M ** 2, -1]
  for (let i = 0; i < values.length; i += width) {
    const d = ((values[i]! - lon) * lonM) ** 2 + ((values[i + 1]! - lat) * latM) ** 2
    if (d <= best) [best, row] = [d, i]
  }
  if (row < 0) return 'far'
  return times.map((t) => {
    const w = waves(names, t)
    let [u, v] = [values[row + 2]!, values[row + 3]!]
    for (let k = 0; k < names.length; k++) {
      const c = row + 4 + 4 * k
      u += values[c]! * w[2 * k]! + values[c + 1]! * w[2 * k + 1]!
      v += values[c + 2]! * w[2 * k]! + values[c + 3]! * w[2 * k + 1]!
    }
    return [u, v]
  })
}
