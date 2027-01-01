import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import { passageAhead, type PassageAhead } from '../planned/ahead.ts'
import type { RouteForecasts } from '../planned/weather.ts'
import { placeAt, type Geocoder } from '../tracks/geocode.ts'
import { HOME_RADIUS } from '../tracks/params.ts'
import { boundNews, boundNow, SETTLE_MS, type BoundState } from './bound.ts'
import type { Dispatcher, NotifyEvent, Outlook } from './events.ts'
import { passageNews, type PassageState } from './passage.ts'
import { WEATHER_CHECK_MS } from './weather-alerts.ts'

/** After a failed forecast the passage is looked at again this soon (ms). */
export const PASSAGE_RETRY_MS = 5 * 60_000

type Log = Pick<FastifyBaseLogger, 'info' | 'warn'>

/**
 * Passage notifications (owner's decisions 2026-12-19 and 2026-12-23), a worker step after `watchBoats`: for a boat
 * under way to a destination an outlook right after "departed" (also when the destination is set later), then every
 * WEATHER_CHECK_MS whether the forecast for the rest of the way got worse. The same passage as the dashboard's Ahead
 * view. A passage lasts from "departed" to "arrived" (`boat_alerts.moving`) or until the destination changes; the
 * state is stored before sending, so nothing is sent twice. Offline nothing is looked at: an old fix would give a
 * wrong forecast.
 */
export class PassageAlerts {
  /** When a boat's passage is looked at next, and which one (another destination is looked at at once). */
  readonly #next = new Map<string, { passage: string; at: number }>()
  readonly #covered = new Set<string>()
  readonly #pool: Pool
  readonly #forecasts: RouteForecasts

  readonly #geocoder: Geocoder | undefined

  constructor(pool: Pool, forecasts: RouteForecasts, geocoder?: Geocoder) {
    this.#geocoder = geocoder
    this.#pool = pool
    this.#forecasts = forecasts
  }

  /**
   * Whether the boat's passage is being watched now: then the warning at its position is held back from those who get
   * `passageWorse` (weather-alerts.ts). Not while offline, off the route or without a forecast.
   */
  covers(boatId: string): boolean {
    return this.#covered.has(boatId)
  }

  /**
   * What to expect on the passage to another destination, for the message that tells it (watch.ts); the passage then counts as told here. Null: no
   * forecast, or nothing new; then `run` tells it by itself as soon as it can.
   */
  async outlook(boatId: string, log: Log, now: Date): Promise<Outlook | null> {
    const { rows } = await this.#pool.query<{ passage: PassageState | null }>('SELECT passage FROM boat_alerts WHERE boat_id = $1', [boatId])
    try {
      const ahead = await passageAhead(this.#pool, this.#forecasts, boatId, now)
      const level = ahead?.rating.level ?? null
      if (!ahead || level === null) return null
      const { state, news } = passageNews(rows[0]?.passage ?? null, { routeId: ahead.routeId, reverse: ahead.reverse, rating: { ...ahead.rating, level } })
      if (news?.kind !== 'outlook') return null
      await this.#told(boatId, ahead, state, now)
      return { level, warnings: news.warnings, arrive: ahead.arrive }
    } catch (err) {
      log.warn({ err: { message: (err as Error).message }, boatId }, 'passage ahead not checked')
      return null
    }
  }

  /** The passage is watched, as told so far, and looked at again in a while. */
  async #told(boatId: string, { routeId, reverse }: PassageAhead, state: PassageState, now: Date): Promise<void> {
    await this.#pool.query('UPDATE boat_alerts SET passage = $2, updated_at = now() WHERE boat_id = $1', [boatId, JSON.stringify(state)])
    this.#covered.add(boatId)
    this.#next.set(boatId, { passage: `${routeId} ${reverse} true`, at: now.getTime() + WEATHER_CHECK_MS })
  }

  async run(opts: { dispatchers: Dispatcher[]; log: Log; now: Date }): Promise<number> {
    // over: arrived, or no destination any more
    await this.#pool.query(
      `UPDATE boat_alerts a SET passage = NULL WHERE passage IS NOT NULL
          AND (moving IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM boat_destinations d WHERE d.boat_id = a.boat_id AND d.ended_at IS NULL))`,
    )
    const { rows: boats } = await this.#pool.query<{ id: string; name: string; route_id: string; reverse: boolean; passage: PassageState | null; bound: BoundState | null; set_at: Date }>(
      `SELECT b.id::text, coalesce(b.name, 'Boat') AS name, d.route_id::text, d.reverse, a.passage, a.bound, d.set_at
         FROM boats b JOIN boat_alerts a ON a.boat_id = b.id
         JOIN boat_destinations d ON d.boat_id = b.id AND d.ended_at IS NULL AND d.route_id IS NOT NULL
        WHERE a.moving AND a.online`,
    )
    const underWay = new Set(boats.map((b) => b.id))
    for (const id of this.#covered) if (!underWay.has(id)) this.#covered.delete(id)
    let sent = 0
    for (const boat of boats) {
      const wanted = await Promise.all(opts.dispatchers.flatMap((d) => [d.wants(boat.id, 'passageOutlook'), d.wants(boat.id, 'passageWorse')]))
      if (!wanted.some(Boolean)) {
        this.#covered.delete(boat.id)
        continue
      }
      // changed a moment ago: with "now bound for", or not at all when it was a slip (bound.ts)
      if (opts.now.getTime() - boat.set_at.getTime() < SETTLE_MS && boundNews(boat.bound, await boundNow(this.#pool, boat.id), opts.now).waiting) continue
      // without a state it is a new passage: at once, whenever the last one was looked at
      const passage = `${boat.route_id} ${boat.reverse} ${boat.passage !== null}`
      const next = this.#next.get(boat.id)
      if (next?.passage === passage && opts.now.getTime() < next.at) continue
      let ahead: PassageAhead | null
      try {
        ahead = await passageAhead(this.#pool, this.#forecasts, boat.id, opts.now)
      } catch (err) {
        // no forecast this time (budget, outage): the state stays, the warning at the position takes over
        opts.log.warn({ err: { message: (err as Error).message }, boatId: boat.id }, 'passage ahead not checked')
        this.#covered.delete(boat.id)
        this.#next.set(boat.id, { passage, at: opts.now.getTime() + PASSAGE_RETRY_MS })
        continue
      }
      const level = ahead?.rating.level ?? null
      if (!ahead || level === null) {
        // off its route, or no forecast there: looked at again next run (the forecast is cached)
        this.#covered.delete(boat.id)
        continue
      }
      const { state, news } = passageNews(boat.passage, { routeId: ahead.routeId, reverse: ahead.reverse, rating: { ...ahead.rating, level } })
      await this.#told(boat.id, ahead, state, opts.now)
      if (!news) continue
      // a route just added may not have its name yet: looked up as for "arrived"
      const { latitude, longitude } = ahead.position
      const place = ahead.place ?? (await placeAt(this.#pool, this.#geocoder, boat.id, latitude, longitude, HOME_RADIUS))
      const about = { place, level, warnings: news.warnings }
      const event: NotifyEvent =
        news.kind === 'outlook' ? { kind: 'passageOutlook', ...about, arrive: ahead.arrive } : { kind: 'passageWorse', ...about, raised: news.raised, arrive: ahead.arrive }
      sent++
      opts.log.info({ boatId: boat.id, event: event.kind, level }, 'notification')
      for (const d of opts.dispatchers) {
        try {
          await d.send({ id: boat.id, name: boat.name }, event)
        } catch (err) {
          opts.log.warn({ err: { message: (err as Error).message }, boatId: boat.id }, 'notification not sent')
        }
      }
    }
    return sent
  }
}
