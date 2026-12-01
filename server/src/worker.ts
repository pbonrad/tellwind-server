import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from './db.ts'
import type { WeatherProvider } from './openweathermap.ts'
import { geocodePending, type Geocoder } from './tracks/geocode.ts'
import { DEFAULT_TRACK_PARAMS, type TrackParams } from './tracks/params.ts'
import { rebuildTracks, type RebuildResult } from './tracks/rebuild.ts'
import { DEFAULT_WEATHER_PARAMS, recordWeather, type WeatherParams } from './weather/observe.ts'

export interface BackgroundWorkerOptions {
  pool: Pool
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error' | 'debug'>
  trackParams?: TrackParams
  weatherParams?: WeatherParams
  /** Without these (no OpenWeatherMap key), places and weather stay empty. */
  geocoder?: Geocoder
  weather?: WeatherProvider
  intervalMs?: number
  /** Pause after a failed geocoding/weather step before trying that step again (ms). */
  backoffMs?: number
  /** Called after each run (e.g. to refresh live dashboards). */
  onRun?: (result: RunResult) => void
}

export interface RunResult {
  rebuilt: Array<{ boatId: string } & RebuildResult>
  weather: { fetched: number } | undefined
  geocoded: { lookedUp: number; apiCalls: number } | undefined
}

/**
 * Background work after uploads, in the server process: fold new batches into tracks, record
 * current weather for boats with fresh data, name track places. Kicked after each upload and on
 * an interval. Pending track work is recorded in the database
 * (`ingest_batches.tracks_processed_at IS NULL`), so nothing is lost on restart.
 */
export class BackgroundWorker {
  readonly #pool: Pool
  readonly #log: BackgroundWorkerOptions['log']
  readonly #trackParams: TrackParams
  readonly #weatherParams: WeatherParams
  readonly #geocoder: Geocoder | undefined
  readonly #weather: WeatherProvider | undefined
  readonly #intervalMs: number
  readonly #backoffMs: number
  readonly #onRun: BackgroundWorkerOptions['onRun']
  readonly #pausedUntil = new Map<'weather' | 'geocode', number>()
  #timer: NodeJS.Timeout | undefined
  #running: Promise<void> | undefined
  #again = false
  #stopped = false

  constructor(opts: BackgroundWorkerOptions) {
    this.#pool = opts.pool
    this.#log = opts.log
    this.#trackParams = opts.trackParams ?? DEFAULT_TRACK_PARAMS
    this.#weatherParams = opts.weatherParams ?? DEFAULT_WEATHER_PARAMS
    this.#geocoder = opts.geocoder
    this.#weather = opts.weather
    this.#intervalMs = opts.intervalMs ?? 60_000
    this.#backoffMs = opts.backoffMs ?? 5 * 60_000
    this.#onRun = opts.onRun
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
        this.#log.error({ err }, 'background run failed')
      }
    } while (this.#again && !this.#stopped)
  }

  /** Runs an external-API step unless it is backing off after a failure. */
  async #external<T>(step: 'weather' | 'geocode', now: Date, fn: () => Promise<T>): Promise<T | undefined> {
    if ((this.#pausedUntil.get(step) ?? 0) > now.getTime()) return undefined
    try {
      return await fn()
    } catch (err) {
      this.#pausedUntil.set(step, now.getTime() + this.#backoffMs)
      // Only the message: errors from the OpenWeatherMap client never contain the API key.
      this.#log.warn({ err: { message: (err as Error).message } }, `${step} failed; retrying later`)
      return undefined
    }
  }

  async runOnce(now: Date = new Date()): Promise<RunResult> {
    const rebuilt = await this.#rebuildPendingTracks(now)
    const weather = this.#weather
      ? await this.#external('weather', now, () => recordWeather(this.#pool, this.#weather!, now, this.#weatherParams))
      : undefined
    const geocoded = this.#geocoder
      ? await this.#external('geocode', now, () =>
          geocodePending(this.#pool, this.#geocoder!, { finishedBefore: new Date(now.getTime() - this.#trackParams.maxGap) }),
        )
      : undefined
    const result = { rebuilt, weather, geocoded }
    this.#onRun?.(result)
    return result
  }

  async #rebuildPendingTracks(now: Date): Promise<RunResult['rebuilt']> {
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
        const result = await rebuildTracks(client, p.boat_id, p.from, p.to, this.#trackParams, now)
        await client.query('UPDATE ingest_batches SET tracks_processed_at = now() WHERE id = ANY($1::bigint[])', [p.ids])
        await client.query('COMMIT')
        rebuilt.push({ boatId: p.boat_id, ...result })
        if (result.created || result.deleted) this.#log.info({ boatId: p.boat_id, ...result }, 'tracks rebuilt')
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    }
    return rebuilt
  }
}
