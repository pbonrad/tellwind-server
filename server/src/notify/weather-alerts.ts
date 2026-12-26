import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import { placeAt, type Geocoder, type Place } from '../tracks/geocode.ts'
import { HOME_RADIUS } from '../tracks/params.ts'
import type { WarningHour, WeatherNow } from '../weather/now.ts'
import { alertSettings, warnedPeriods, weatherWarnings, type WarnedPeriodDto, type WarningKind, type WeatherAlertSettings, type WeatherWarningDto } from '../weather/warnings.ts'
import type { Audience, Dispatcher } from './events.ts'
import { STRONGER_BY } from './passage.ts'

/** How often a boat's forecast is looked at for warnings (ms). */
export const WEATHER_CHECK_MS = 30 * 60_000

/** The owner's thresholds for a boat. */
export async function getWeatherAlert(pool: Pool, boatId: string): Promise<WeatherAlertSettings> {
  const { rows } = await pool.query<{ w: Partial<WeatherAlertSettings> | null }>('SELECT weather_alert AS w FROM boats WHERE id = $1', [boatId])
  return alertSettings(rows[0]?.w)
}

/** The owner's thresholds and the kinds warned about now. */
async function rulesFor(pool: Pool, boatId: string): Promise<{ settings: WeatherAlertSettings; active: WarningKind[] }> {
  const { rows } = await pool.query<{ kinds: WarningKind[] | null }>(
    `SELECT (SELECT array_agg(k) FROM jsonb_array_elements_text(weather->'kinds') k) AS kinds FROM boat_alerts WHERE boat_id = $1`,
    [boatId],
  )
  return { settings: await getWeatherAlert(pool, boatId), active: rows[0]?.kinds ?? [] }
}

/** What a forecast at the boat's position warns about, as the notifications do (the owner's thresholds). Never on share pages. */
export async function boatWarnings(pool: Pool, boatId: string, hours: WarningHour[], now = new Date()): Promise<WeatherWarningDto[]> {
  const { settings, active } = await rulesFor(pool, boatId)
  return weatherWarnings(hours, settings, now, active)
}

/** The same for the dashboard, each spell to its end, with every period to mark in the forecast (`warnedPeriods`). */
export async function boatWarningsAndPeriods(
  pool: Pool,
  boatId: string,
  hours: WarningHour[],
  now = new Date(),
): Promise<{ warnings: WeatherWarningDto[]; warnedPeriods: WarnedPeriodDto[] }> {
  const { settings, active } = await rulesFor(pool, boatId)
  const warnings = weatherWarnings(hours, settings, now, active, { wholeSpell: true })
  return { warnings, warnedPeriods: warnedPeriods(hours, settings, now, active, warnings) }
}

/**
 * Weather warnings (release 0.14), a worker step: every WEATHER_CHECK_MS for each boat someone wants them
 * for, the forecast at its newest good fix (also while offline: a storm over the harbour matters most then)
 * through the same WeatherNow cache as the dashboards. A kind is notified when it appears; it is kept in
 * boat_alerts.weather until the forecast no longer has it, so it is sent once per episode; again only when
 * the gusts are forecast STRONGER_BY above the strongest told (`gust`; owner's decision 2026-12-26). Messages name the
 * place of that fix (looked up only when something is sent), else "where the boat is".
 *
 * While the passage to a destination is watched (`covers`, passage-alerts.ts), those who get `passageWorse` don't get
 * these as well (owner's decision 2026-12-23: only they, it is off until chosen). Such a warning is kept in
 * `withheld` and sent to them if it still stands once the passage is no longer watched (arrived, offline): a gale
 * over tonight's harbour was in no passage forecast.
 */
export class WeatherAlerts {
  readonly #checked = new Map<string, number>()
  readonly #pool: Pool
  readonly #weatherNow: WeatherNow
  readonly #geocoder: Geocoder | undefined
  readonly #covers: (boatId: string) => boolean

  constructor(pool: Pool, weatherNow: WeatherNow, geocoder?: Geocoder, covers: (boatId: string) => boolean = () => false) {
    this.#pool = pool
    this.#weatherNow = weatherNow
    this.#geocoder = geocoder
    this.#covers = covers
  }

  async run(opts: { dispatchers: Dispatcher[]; log: Pick<FastifyBaseLogger, 'info' | 'warn'>; now: Date }): Promise<number> {
    const { rows: boats } = await this.#pool.query<{ id: string; name: string; lat: number; lon: number; kinds: WarningKind[] | null; withheld: WarningKind[] | null; gust: number | null }>(
      `SELECT b.id::text, coalesce(b.name, 'Boat') AS name, ST_Y(p.position::geometry) AS lat, ST_X(p.position::geometry) AS lon,
              (SELECT array_agg(k) FROM jsonb_array_elements_text(a.weather->'kinds') k) AS kinds,
              (SELECT array_agg(k) FROM jsonb_array_elements_text(a.weather->'withheld') k) AS withheld,
              (a.weather->>'gust')::float8 AS gust
         FROM boats b JOIN boat_alerts a ON a.boat_id = b.id
         JOIN LATERAL (SELECT position FROM records WHERE boat_id = b.id AND position IS NOT NULL AND NOT position_outlier
                         AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) p ON true`,
    )
    let sent = 0
    for (const boat of boats) {
      if (opts.now.getTime() - (this.#checked.get(boat.id) ?? 0) < WEATHER_CHECK_MS) continue
      const wanted = (await Promise.all(opts.dispatchers.map((d) => d.wants(boat.id, 'weather')))).some(Boolean)
      if (!wanted) continue
      this.#checked.set(boat.id, opts.now.getTime())
      const before = boat.kinds ?? []
      let warnings
      try {
        const forecast = await this.#weatherNow.at(boat.lat, boat.lon)
        warnings = weatherWarnings(forecast.hours, await getWeatherAlert(this.#pool, boat.id), opts.now, before)
      } catch (err) {
        // no forecast this time (budget, outage): try at the next check, keep the episode as it was
        opts.log.warn({ err: { message: (err as Error).message }, boatId: boat.id }, 'weather warnings not checked')
        continue
      }
      const covered = this.#covers(boat.id)
      const fresh = warnings.filter((w) => !before.includes(w.kind))
      const held = warnings.filter((w) => boat.withheld?.includes(w.kind))
      const gusts = warnings.find((w) => w.kind === 'gusts')
      // the strongest gust told in this spell; not known (a state from before it was kept): today's counts as told
      const told = before.includes('gusts') ? (boat.gust ?? gusts?.gust ?? null) : null
      const stronger = gusts && gusts.gust !== null && told !== null && gusts.gust - told >= STRONGER_BY - 1e-6 ? gusts : undefined
      const gust = gusts ? (stronger || told === null ? gusts.gust : told) : undefined
      const withheld = covered ? [...new Set([...held, ...fresh, ...(stronger ? [stronger] : [])])] : []
      await this.#pool.query('UPDATE boat_alerts SET weather = $2, updated_at = now() WHERE boat_id = $1', [
        boat.id,
        JSON.stringify({ kinds: warnings.map((w) => w.kind), withheld: withheld.map((w) => w.kind), gust }),
      ])
      const sends: Array<{ warning: (typeof warnings)[number]; audience?: Audience; stronger?: boolean }> = [
        ...fresh.map((warning) => (covered ? { warning, audience: { kind: 'passageWorse', on: false } as const } : { warning })),
        // those it was withheld from get it as a first warning, below
        ...(stronger ? [{ warning: stronger, stronger: true, ...(covered || held.includes(stronger) ? { audience: { kind: 'passageWorse', on: false } as const } : {}) }] : []),
        ...(covered ? [] : held.map((warning) => ({ warning, audience: { kind: 'passageWorse', on: true } as const }))),
      ]
      const place: Place | null = sends.length ? await placeAt(this.#pool, this.#geocoder, boat.id, boat.lat, boat.lon, HOME_RADIUS) : null
      for (const { warning, audience, stronger } of sends) {
        sent++
        opts.log.info({ boatId: boat.id, event: 'weather', warning: warning.kind, ...(stronger ? { stronger } : {}) }, 'notification')
        for (const d of opts.dispatchers) {
          try {
            await d.send({ id: boat.id, name: boat.name }, { kind: 'weather', warning, place, ...(stronger ? { stronger } : {}) }, audience)
          } catch (err) {
            opts.log.warn({ err: { message: (err as Error).message }, boatId: boat.id }, 'notification not sent')
          }
        }
      }
    }
    return sent
  }
}
