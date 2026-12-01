import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import { geocodePending, type Geocoder } from './geocode.ts'
import { DEFAULT_TRACK_PARAMS, type TrackParams } from './params.ts'
import { rebuildTracks, type RebuildResult } from './rebuild.ts'

export interface TrackWorkerOptions {
  pool: Pool
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error' | 'debug'>
  params?: TrackParams
  /** Without a geocoder (no OpenWeatherMap key), places stay empty. */
  geocoder?: Geocoder
  intervalMs?: number
}

export interface RunResult {
  rebuilt: Array<{ boatId: string } & RebuildResult>
  geocoded: { lookedUp: number; apiCalls: number } | undefined
}

/**
 * Folds newly ingested batches into tracks and fills in places. Runs in the server process:
 * kicked after each upload and on an interval. Pending work is recorded in the database
 * (`ingest_batches.tracks_processed_at IS NULL`), so nothing is lost on restart.
 */
export class TrackWorker {
  readonly #pool: Pool
  readonly #log: TrackWorkerOptions['log']
  readonly #params: TrackParams
  readonly #geocoder: Geocoder | undefined
  readonly #intervalMs: number
  #timer: NodeJS.Timeout | undefined
  #running: Promise<void> | undefined
  #again = false
  #stopped = false

  constructor(opts: TrackWorkerOptions) {
    this.#pool = opts.pool
    this.#log = opts.log
    this.#params = opts.params ?? DEFAULT_TRACK_PARAMS
    this.#geocoder = opts.geocoder
    this.#intervalMs = opts.intervalMs ?? 60_000
  }

  start(): void {
    this.#timer = setInterval(() => this.kick(), this.#intervalMs)
    this.#timer.unref()
    this.kick()
  }

  /** Requests a run; runs requested while one is in progress coalesce into one follow-up run. */
  kick(): void {
    if (this.#stopped) return
    if (this.#running) {
      this.#again = true
      return
    }
    this.#running = this.#loop().finally(() => {
      this.#running = undefined
    })
  }

  /** Resolves when no run is in progress. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running
  }

  async stop(): Promise<void> {
    this.#stopped = true
    clearInterval(this.#timer)
    await this.idle()
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false
      try {
        await this.runOnce()
      } catch (err) {
        this.#log.error({ err }, 'track worker run failed')
      }
    } while (this.#again && !this.#stopped)
  }

  async runOnce(now: Date = new Date()): Promise<RunResult> {
    const { rows: pending } = await this.#pool.query<{ boat_id: string; from: Date; to: Date; ids: string[] }>(
      `SELECT boat_id::text, min(min_ts) AS from, max(max_ts) AS to, array_agg(id)::text[] AS ids
         FROM ingest_batches WHERE tracks_processed_at IS NULL GROUP BY boat_id`,
    )
    const rebuilt: RunResult['rebuilt'] = []
    for (const p of pending) {
      const client = await this.#pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT pg_advisory_xact_lock(hashtext('tellwind.tracks'), $1::int)", [p.boat_id])
        const result = await rebuildTracks(client, p.boat_id, p.from, p.to, this.#params, now)
        await client.query('UPDATE ingest_batches SET tracks_processed_at = now() WHERE id = ANY($1::bigint[])', [p.ids])
        await client.query('COMMIT')
        rebuilt.push({ boatId: p.boat_id, ...result })
        if (result.created || result.deleted) {
          this.#log.info({ boatId: p.boat_id, ...result }, 'tracks rebuilt')
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    }

    let geocoded: RunResult['geocoded']
    if (this.#geocoder) {
      try {
        geocoded = await geocodePending(this.#pool, this.#geocoder, {
          finishedBefore: new Date(now.getTime() - this.#params.maxGap),
        })
      } catch (err) {
        this.#log.warn({ err: { message: (err as Error).message } }, 'reverse geocoding failed; retrying later')
      }
    }
    return { rebuilt, geocoded }
  }
}
