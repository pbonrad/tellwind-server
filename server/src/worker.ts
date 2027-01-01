import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from './db.ts'
import type { Dispatcher } from './notify/events.ts'
import { watchBoats, type WatchResult } from './notify/watch.ts'
import { pruneVisitorSubscriptions } from './notify/push.ts'
import { PassageAlerts } from './notify/passage-alerts.ts'
import { WeatherAlerts } from './notify/weather-alerts.ts'
import type { WeatherNow } from './weather/now.ts'
import { dropOldRequests } from './import/signalk.ts'
import { clearArrived } from './planned/destination.ts'
import { dropTemporary } from './planned/sail-to.ts'
import type { RouteForecasts } from './planned/weather.ts'
import { checkPendingRoutes, checkPendingTracks } from './seamap/features.ts'
import type { WaterwayRegisters } from './registers/register.ts'
import type { BalticRoutes } from './seamap/helcom.ts'
import type { RoutingTiles } from './routing/ahead.ts'
import type { SeamapTiles } from './seamap/tiles.ts'
import type { Depths } from './seascape/along.ts'
import { checkPendingDepths } from './seascape/routes.ts'
import { geocodePending, type Geocoder } from './tracks/geocode.ts'
import { fillTrackLevels } from './tracks/levels.ts'
import { DEFAULT_TRACK_PARAMS, type TrackParams } from './tracks/params.ts'
import { withTrackLock } from './tracks/lock.ts'
import { checkStops } from './tracks/waiting.ts'
import { rebuildTracks, type RebuildResult } from './tracks/rebuild.ts'
import { DEFAULT_HISTORY_PARAMS, fillWeatherHistory, type HistoryParams, type HistoryResult } from './weather/history.ts'
import { fillMarineHistory, type MarineResult } from './weather/marine.ts'
import { DEFAULT_WEATHER_PARAMS, recordWeather, type WeatherParams } from './weather/observe.ts'
import type { WeatherService } from './weather/provider.ts'

/** Finished tracks looked at for bridges, locks, harbours and borders per run (0.23). */
export const TRACKS_PER_RUN = 3

type Step = 'weather' | 'history' | 'marine' | 'geocode' | 'warnings' | 'passage' | 'registers' | 'shipRoutes' | 'seamap' | 'depths' | 'ahead'

export interface BackgroundWorkerOptions {
  pool: Pool
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error' | 'debug'>
  trackParams?: TrackParams
  weatherParams?: WeatherParams
  historyParams?: HistoryParams
  /** Without these (no OpenWeatherMap key / WEATHER_SERVICE=off), places and weather stay empty. */
  geocoder?: Geocoder
  weather?: Pick<WeatherService, 'current' | 'history' | 'marine'>
  intervalMs?: number
  /** Pause after a failed geocoding/weather step before trying that step again (ms). */
  backoffMs?: number
  /** Where notifications go (release 0.14); none: events are only logged. */
  dispatchers?: Dispatcher[]
  /** The forecast for weather warnings (shared with the dashboards' cache); none: no warnings. */
  weatherNow?: WeatherNow
  /** The forecast along routes for passage notifications (shared with the route page's cache); none: no such notifications. */
  routeForecasts?: RouteForecasts
  /** Called after each run (e.g. to refresh live dashboards). */
  onRun?: (result: RunResult) => void
  /** Seamap tiles for bridges and locks along planned routes (0.22); none (`SEAMAP_ENABLED=false`): not looked for. */
  seamap?: SeamapTiles
  /** Official registers of bridges and locks (0.34); none (`REGISTERS_ENABLED=false`): not fetched. */
  registers?: Pick<WaterwayRegisters, 'refresh'>
  /** Ships' routes in the Baltic (seamap/helcom.ts); none (`SHIP_ROUTES_ENABLED=false`): not fetched. */
  shipRoutes?: Pick<BalticRoutes, 'refresh'>
  /** Reads the depths along planned routes (0.33); none (`DEPTHS_ENABLED=false`): not looked up. */
  depths?: Depths
  /** Fetches the tiles suggested routes will need (routing/ahead.ts); none (without `ROUTING_ENABLED`): only as they are asked for. */
  ahead?: Pick<RoutingTiles, 'load'>
  /** Bridges and locks of these boats' routes or tracks were worked out (to refresh open route and track pages). */
  onRoutesChecked?: (boatIds: string[]) => void
}

export interface RunResult {
  rebuilt: Array<{ boatId: string } & RebuildResult>
  /** Boats that reached their destination. */
  arrived: string[]
  notified: WatchResult | undefined
  /** Weather warnings sent. */
  warned: number | undefined
  /** Passage notifications sent. */
  passages: number | undefined
  weather: { fetched: number } | undefined
  history: HistoryResult | undefined
  marine: MarineResult | undefined
  geocoded: { lookedUp: number; apiCalls: number } | undefined
  /** Finished tracks whose level was worked out (0.20, for the track lists). */
  levels: number | undefined
}

/**
 * Background work after uploads, in the server process: fold new batches into tracks, record
 * current weather for boats with fresh data, weather from the history for late data, name track places. Kicked after each upload and on
 * an interval. Pending track work is recorded in the database
 * (`ingest_batches.tracks_processed_at IS NULL`), so nothing is lost on restart.
 */
export class BackgroundWorker {
  readonly #pool: Pool
  readonly #log: BackgroundWorkerOptions['log']
  readonly #trackParams: TrackParams
  readonly #weatherParams: WeatherParams
  readonly #historyParams: HistoryParams
  readonly #geocoder: Geocoder | undefined
  readonly #weather: BackgroundWorkerOptions['weather']
  readonly #intervalMs: number
  readonly #backoffMs: number
  readonly #onRun: BackgroundWorkerOptions['onRun']
  readonly #dispatchers: Dispatcher[]
  readonly #weatherAlerts: WeatherAlerts | undefined
  readonly #passageAlerts: PassageAlerts | undefined
  readonly #pausedUntil = new Map<Step, number>()
  readonly #seamap: SeamapTiles | undefined
  readonly #registers: BackgroundWorkerOptions['registers']
  readonly #shipRoutes: BackgroundWorkerOptions['shipRoutes']
  readonly #depths: Depths | undefined
  readonly #ahead: BackgroundWorkerOptions['ahead']
  readonly #onRoutesChecked: BackgroundWorkerOptions['onRoutesChecked']
  #timer: NodeJS.Timeout | undefined
  #running: Promise<void> | undefined
  /** The route check runs beside the other steps: a long passage's tiles take minutes, tracks must not wait. */
  #routes: Promise<void> | undefined
  /** So do the tiles for suggested routes: some minutes the first time. */
  #loading: Promise<void> | undefined
  readonly #stop = new AbortController()
  #again = false
  #stopped = false

  constructor(opts: BackgroundWorkerOptions) {
    this.#pool = opts.pool
    this.#log = opts.log
    this.#trackParams = opts.trackParams ?? DEFAULT_TRACK_PARAMS
    this.#weatherParams = opts.weatherParams ?? DEFAULT_WEATHER_PARAMS
    this.#historyParams = opts.historyParams ?? DEFAULT_HISTORY_PARAMS
    this.#geocoder = opts.geocoder
    this.#weather = opts.weather
    this.#intervalMs = opts.intervalMs ?? 60_000
    this.#backoffMs = opts.backoffMs ?? 5 * 60_000
    this.#onRun = opts.onRun
    this.#dispatchers = opts.dispatchers ?? []
    this.#passageAlerts = opts.routeForecasts ? new PassageAlerts(opts.pool, opts.routeForecasts, opts.geocoder) : undefined
    this.#weatherAlerts = opts.weatherNow
      ? new WeatherAlerts(opts.pool, opts.weatherNow, opts.geocoder, (boatId) => this.#passageAlerts?.covers(boatId) ?? false)
      : undefined
    this.#seamap = opts.seamap
    this.#registers = opts.registers
    this.#shipRoutes = opts.shipRoutes
    this.#depths = opts.depths
    this.#ahead = opts.ahead
    this.#onRoutesChecked = opts.onRoutesChecked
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

  /** Resolves when no run (and no route check, no tiles for suggested routes) is in progress. */
  async idle(): Promise<void> {
    while (this.#running || this.#routes || this.#loading) await (this.#running ?? this.#routes ?? this.#loading)
  }

  async stop(): Promise<void> {
    this.#stopped = true
    this.#stop.abort()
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
  async #external<T>(step: Step, now: Date, fn: () => Promise<T>): Promise<T | undefined> {
    if ((this.#pausedUntil.get(step) ?? 0) > now.getTime()) return undefined
    try {
      return await fn()
    } catch (err) {
      this.#pausedUntil.set(step, now.getTime() + this.#backoffMs)
      // Only the message: errors from the weather and place clients never contain URLs or keys.
      this.#log.warn({ err: { message: (err as Error).message } }, `${step} failed; retrying later`)
      return undefined
    }
  }

  async runOnce(now: Date = new Date()): Promise<RunResult> {
    const rebuilt = await this.#rebuildPendingTracks(now)
    // before everything that asks whether the boat has arrived
    await checkStops(this.#pool, { params: this.#trackParams, seamap: this.#seamap, now, log: this.#log, signal: this.#stop.signal })
    const arrived = await clearArrived(this.#pool, this.#trackParams, now)
    await dropTemporary(this.#pool, now)
    await dropOldRequests(this.#pool, now)
    if (arrived.length) this.#log.info({ boats: arrived }, 'destination reached')
    const weather = this.#weather
      ? await this.#external('weather', now, () => recordWeather(this.#pool, this.#weather!, now, this.#weatherParams))
      : undefined
    const history = this.#weather
      ? await this.#external('history', now, () =>
          fillWeatherHistory(this.#pool, this.#weather!, now, this.#historyParams, this.#weatherParams),
        )
      : undefined
    // older observations' current and sea level, once (0.13.1): after the gaps, under the same budget share
    const marine = this.#weather ? await this.#external('marine', now, () => fillMarineHistory(this.#pool, this.#weather!)) : undefined
    const geocoded = this.#geocoder
      ? await this.#external('geocode', now, () =>
          geocodePending(this.#pool, this.#geocoder!, { finishedBefore: new Date(now.getTime() - this.#trackParams.maxGap) }),
        )
      : undefined
    // after the weather steps, so a track is rated with the weather just filled in (0.20); no external calls
    const levels = await this.#levels(now)
    // last: the new track exists and its start is named; its own failure never stops the other steps
    const notified = await this.#notify(now)
    // right after "departed", and before the warnings: a watched passage holds those back (weather-alerts.ts)
    const passages = this.#passageAlerts
      ? await this.#external('passage', now, () => this.#passageAlerts!.run({ dispatchers: this.#dispatchers, log: this.#log, now }))
      : undefined
    const warned = this.#weatherAlerts
      ? await this.#external('warnings', now, () => this.#weatherAlerts!.run({ dispatchers: this.#dispatchers, log: this.#log, now }))
      : undefined
    // after the new messages: one of them may take the place of one still waiting
    for (const d of this.#dispatchers) await d.retry?.(now).catch((err: Error) => this.#log.warn({ err: { message: err.message } }, 'notifications not sent again'))
    this.#checkRoutes(now)
    this.#loadAhead(now)
    const result = { rebuilt, arrived, notified, passages, warned, weather, history, marine, geocoded, levels }
    this.#onRun?.(result)
    return result
  }

  /**
   * Bridges and locks along new and changed routes (0.22), then a few finished tracks (0.23: `TRACKS_PER_RUN`, so
   * years of tracks catch up gently), and the depths along routes (0.33), each for itself: one source out of reach does
   * not hold up the other. Unless a check is still running; not awaited.
   */
  #checkRoutes(now: Date): void {
    if (this.#routes || this.#stopped) return
    this.#routes = Promise.all([this.#checkFeatures(now), this.#checkDepths(now)])
      .then(() => {})
      .finally(() => {
        this.#routes = undefined
      })
  }

  /** The tiles for suggested routes around home harbours and saved routes, unless still at it; not awaited. */
  #loadAhead(now: Date): void {
    if (!this.#ahead || this.#loading || this.#stopped) return
    this.#loading = this.#external('ahead', now, () => this.#ahead!.load(now, this.#stop.signal).catch((err) => (this.#stopped ? 0 : Promise.reject(err))))
      .then((tiles) => void (tiles && this.#log.info({ tiles }, 'tiles for suggested routes fetched ahead')))
      .finally(() => {
        this.#loading = undefined
      })
  }

  async #checkFeatures(now: Date): Promise<void> {
    if (!this.#seamap) return
    // first: what changed there is looked at again below
    if (this.#registers) await this.#external('registers', now, () => this.#registers!.refresh(now))
    if (this.#shipRoutes) await this.#external('shipRoutes', now, () => this.#shipRoutes!.refresh(now))
    const seamap = this.#seamap
    const boats = await this.#external('seamap', now, async () => {
      const all: string[] = []
      // a few routes at a time until none is left (each one is stored as it is done)
      for (let changed = await checkPendingRoutes(this.#pool, seamap); ; changed = await checkPendingRoutes(this.#pool, seamap)) {
        if (!changed.length || this.#stopped) break
        all.push(...changed)
        this.#onRoutesChecked?.(changed)
      }
      if (this.#stopped) return all
      const tracks = await checkPendingTracks(this.#pool, seamap, now, TRACKS_PER_RUN)
      if (tracks.length) this.#onRoutesChecked?.(tracks)
      return [...all, ...tracks]
    })
    if (boats?.length) this.#log.info({ boats: [...new Set(boats)] }, 'bridges and locks along routes and tracks worked out')
  }

  async #checkDepths(now: Date): Promise<void> {
    if (!this.#depths) return
    const depths = this.#depths
    const boats = await this.#external('depths', now, async () => {
      const all: string[] = []
      for (let changed = await checkPendingDepths(this.#pool, depths); changed.length && !this.#stopped; changed = await checkPendingDepths(this.#pool, depths)) {
        all.push(...changed)
        this.#onRoutesChecked?.(changed)
      }
      return all
    })
    if (boats?.length) this.#log.info({ boats: [...new Set(boats)] }, 'depths along routes worked out')
  }

  /** The track lists' levels; a failure is logged and tried again next run. */
  async #levels(now: Date): Promise<number | undefined> {
    try {
      return await fillTrackLevels(this.#pool, now)
    } catch (err) {
      this.#log.error({ err }, 'track levels failed')
      return undefined
    }
  }

  async #notify(now: Date): Promise<WatchResult | undefined> {
    try {
      const result = await watchBoats(this.#pool, {
        params: this.#trackParams,
        geocoder: this.#geocoder,
        dispatchers: this.#dispatchers,
        log: this.#log,
        now,
        ...(this.#passageAlerts ? { outlook: (boatId: string) => this.#passageAlerts!.outlook(boatId, this.#log, now) } : {}),
      })
      // after the events (a shared track's arrival still reaches its visitors): subscriptions end with their
      // share (trip over, track finished, link expired)
      await pruneVisitorSubscriptions(this.#pool, now)
      return result
    } catch (err) {
      this.#log.error({ err }, 'notification step failed')
      return undefined
    }
  }

  async #rebuildPendingTracks(now: Date): Promise<RunResult['rebuilt']> {
    const { rows: pending } = await this.#pool.query<{ boat_id: string; from: Date; to: Date; ids: string[] }>(
      `SELECT boat_id::text, min(min_ts) AS from, max(max_ts) AS to, array_agg(id)::text[] AS ids
         FROM ingest_batches WHERE tracks_processed_at IS NULL GROUP BY boat_id`,
    )
    const rebuilt: RunResult['rebuilt'] = []
    for (const p of pending) {
      const result = await withTrackLock(this.#pool, p.boat_id, async (client) => {
        const r = await rebuildTracks(client, p.boat_id, p.from, p.to, this.#trackParams, now)
        await client.query('UPDATE ingest_batches SET tracks_processed_at = now() WHERE id = ANY($1::bigint[])', [p.ids])
        return r
      })
      rebuilt.push({ boatId: p.boat_id, ...result })
      if (result.created || result.deleted) this.#log.info({ boatId: p.boat_id, ...result }, 'tracks rebuilt')
    }
    return rebuilt
  }
}
