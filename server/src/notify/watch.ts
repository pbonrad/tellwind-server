import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import { countryAt } from '../geo/countries.ts'
import { central } from '../records.ts'
import { placeAt, type Geocoder, type Place } from '../tracks/geocode.ts'
import { HOME_RADIUS, type TrackParams } from '../tracks/params.ts'
import { getBoatStatus } from '../tracks/status.ts'
import { wayAhead } from '../planned/destination.ts'
import { boundNews, boundNow, type BoundState } from './bound.ts'
import { diffAlerts, type Audience, type AlertSnapshot, type Ahead, type AlertState, type Dispatcher, type NotifyEvent, type Outlook } from './events.ts'

const SOC = /^electrical\.batteries\.([^.]+)\.capacity\.stateOfCharge$/
const VOLTAGE = /^electrical\.batteries\.([^.]+)\.voltage$/

/** A battery value per battery id from a snapshot's values (state of charge or voltage). */
function perBattery(data: Record<string, unknown>, pattern: RegExp): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [path, value] of Object.entries(data)) {
    const id = pattern.exec(path)?.[1]
    const v = id ? central(value) : null
    if (id && v !== null) out[id] = v
  }
  return out
}

/** State of charge per battery from a snapshot's values. */
export const stateOfCharge = (data: Record<string, unknown>) => perBattery(data, SOC)
/** Voltage per battery from a snapshot's values. */
export const batteryVoltages = (data: Record<string, unknown>) => perBattery(data, VOLTAGE)

/** The boat as it is now, for diffAlerts, and where to look for its places. */
export async function alertSnapshot(
  pool: Pool,
  boatId: string,
  params: TrackParams,
  now: Date,
): Promise<{ snapshot: AlertSnapshot; track: TrackStart | null; position: { lat: number; lon: number } | null; lastRecordAt: Date | null }> {
  const status = await getBoatStatus(pool, boatId, params, now)
  const { rows: latest } = await pool.query<{ data: Record<string, unknown>; lat: number | null; lon: number | null }>(
    `SELECT r.data, ST_Y(p.position::geometry) AS lat, ST_X(p.position::geometry) AS lon
       FROM (SELECT data FROM records WHERE boat_id = $1 AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) r
       LEFT JOIN LATERAL (SELECT position FROM records WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier
                             AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1) p ON true`,
    [boatId],
  )
  const row = latest[0]
  let track: TrackStart | null = null
  if (status.moving) {
    // the track the boat is on: unended and reaching its newest snapshot
    const { rows } = await pool.query<TrackStart>(
      `SELECT ST_Y(start_position::geometry) AS lat, ST_X(start_position::geometry) AS lon, start_place AS place, start_ts AS since FROM tracks
        WHERE boat_id = $1 AND NOT ended AND end_ts >= $2 ORDER BY start_ts DESC LIMIT 1`,
      [boatId, new Date((status.lastRecordAt ?? now).getTime() - params.maxGap)],
    )
    track = rows[0] ?? null
  }
  return {
    snapshot: {
      online: status.state !== 'offline',
      lastSeenAt: status.lastSeenAt,
      moving: status.moving,
      underWay: track !== null,
      batteries: row ? stateOfCharge(row.data) : {},
      voltages: row ? batteryVoltages(row.data) : {},
    },
    track,
    position: row?.lat != null && row.lon != null ? { lat: row.lat, lon: row.lon } : null,
    lastRecordAt: status.lastRecordAt,
  }
}

interface TrackStart {
  lat: number
  lon: number
  place: Place | null
  since: Date
}

/** After a border notification, another one waits this long (a boat on a border river may flip between countries). */
export const BORDER_QUIET_MS = 30 * 60_000

export interface WatchResult {
  boats: number
  events: number
}

/**
 * The worker's notification step: for every boat that ever uploaded live, compares the boat now with
 * what was last notified (boat_alerts), stores the new state first (so an event is sent at most once,
 * also when a send fails) and hands each event to the dispatchers.
 */
export async function watchBoats(
  pool: Pool,
  opts: {
    params: TrackParams
    geocoder?: Geocoder
    dispatchers: Dispatcher[]
    log: Pick<FastifyBaseLogger, 'info' | 'warn'>
    now: Date
    /** What to expect on the passage to another destination (passage-alerts.ts), told by this step then; null: not known. */
    outlook?: (boatId: string) => Promise<Outlook | null>
  },
): Promise<WatchResult> {
  const { rows: boats } = await pool.query<{
    id: string
    name: string
    online: boolean | null
    moving: boolean | null
    battery_low: string[] | null
    country: string | null
    border_notified_at: Date | null
    offline_since: Date | null
    bound: BoundState | null
  }>(
    `SELECT b.id::text, coalesce(b.name, 'Boat') AS name, a.online, a.moving, a.battery_low, a.country, a.border_notified_at, a.offline_since, a.bound
       FROM boats b LEFT JOIN boat_alerts a ON a.boat_id = b.id
      WHERE EXISTS (SELECT 1 FROM ingest_batches i WHERE i.boat_id = b.id AND i.import_id IS NULL)`,
  )
  let count = 0
  for (const boat of boats) {
    const prev: AlertState | undefined =
      boat.online === null ? undefined : { online: boat.online, moving: boat.moving, batteryLow: boat.battery_low ?? [] }
    const { snapshot, track, position, lastRecordAt } = await alertSnapshot(pool, boat.id, opts.params, opts.now)
    const { state, events } = diffAlerts(prev, snapshot)
    if (!prev || events.length || JSON.stringify(state) !== JSON.stringify(prev)) {
      await pool.query(
        `INSERT INTO boat_alerts (boat_id, online, moving, battery_low, offline_since) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (boat_id) DO UPDATE SET online = $2, moving = $3, battery_low = $4, offline_since = $5, updated_at = now()`,
        [boat.id, state.online, state.moving, state.batteryLow, state.online ? null : prev?.online === false ? boat.offline_since : snapshot.lastSeenAt],
      )
    }
    // into another country while under way (0.23): international waters keep the country it was in last
    const here = position ? countryAt(position.lat, position.lon) : null
    if (here && here !== boat.country) {
      const quiet = boat.border_notified_at !== null && opts.now.getTime() - boat.border_notified_at.getTime() < BORDER_QUIET_MS
      const crossed = boat.country !== null && snapshot.underWay && !quiet
      await pool.query(`UPDATE boat_alerts SET country = $2${crossed ? ', border_notified_at = $3' : ''} WHERE boat_id = $1`, crossed ? [boat.id, here, opts.now] : [boat.id, here])
      if (crossed) events.push({ kind: 'borderCrossed', from: boat.country!, to: here, ...(lastRecordAt ? { at: lastRecordAt } : {}) })
    }
    // the way to the destination: only for the events that say it, one look for both
    const ahead = events.some((e) => e.kind === 'departed' || e.kind === 'borderCrossed') ? await aheadOf(pool, boat.id, opts.now) : null
    for (const e of events) {
      if (e.kind === 'borderCrossed' && ahead) Object.assign(e, ahead)
      if (e.kind === 'departed' && ahead) e.ahead = ahead.ahead
    }
    // leaving: the destination for "departed", and a reminder when there is none (release 0.15)
    const departed = events.find((e) => e.kind === 'departed')
    if (departed) {
      const { destination, remind } = await destinationOnDeparture(pool, boat.id, opts.now)
      departed.destination = destination
      if (remind) events.splice(events.indexOf(departed) + 1, 0, { kind: 'noDestination' })
    }
    // where the boat lies, looked up once
    let lying: Promise<Place | null> | undefined
    const placeHere = () => (lying ??= position ? placeAt(pool, opts.geocoder, boat.id, position.lat, position.lon, HOME_RADIUS) : Promise.resolve(null))
    for (const event of events) {
      count++
      // places only for the events that name one (the geocoder is asked on a cache miss only)
      if (event.kind === 'departed' && track) {
        event.since = track.since
        event.place = track.place ?? (await placeAt(pool, opts.geocoder, boat.id, track.lat, track.lon, HOME_RADIUS))
      } else if (event.kind === 'arrived') {
        event.place = await placeHere()
        const sailed = lastRecordAt && (await sailedTo(pool, boat.id, new Date(lastRecordAt.getTime() - opts.params.maxGap)))
        if (sailed) {
          event.sailed = { distance: sailed.distance, ms: sailed.ms }
          event.at = sailed.end
        }
      } else if (event.kind === 'offline' || event.kind === 'online' || event.kind === 'batteryLow') {
        if (event.kind === 'online') {
          event.offlineSince = boat.offline_since
          event.at = opts.now
        }
        if (event.kind === 'batteryLow' && lastRecordAt) event.at = lastRecordAt
        if (snapshot.moving !== null) event.moored = !snapshot.moving
        if (event.moored) event.place = await placeHere()
      }
      opts.log.info({ boatId: boat.id, event: event.kind }, 'notification')
      await dispatch(opts.dispatchers, { id: boat.id, name: boat.name }, event, opts.log)
    }
    count += await watchBound(pool, boat, { moving: state.moving === true, online: snapshot.online }, opts)
  }
  return { boats: boats.length, events: count }
}

/** Another destination while under way (bound.ts): tells it, and returns how many events that were. Not while offline: when the boat will be there would be a guess. */
async function watchBound(
  pool: Pool,
  boat: { id: string; name: string; bound: BoundState | null },
  { moving, online }: { moving: boolean; online: boolean },
  opts: Parameters<typeof watchBoats>[1],
): Promise<number> {
  const store = (bound: BoundState | null) => pool.query('UPDATE boat_alerts SET bound = $2 WHERE boat_id = $1', [boat.id, bound && JSON.stringify(bound)])
  if (!moving) {
    if (boat.bound) await store(null)
    return 0
  }
  if (!online) return 0
  const now = await boundNow(pool, boat.id)
  const { state, news } = boundNews(boat.bound, now, opts.now)
  if (!boat.bound || news) await store(state)
  if (!news || !now) return 0
  const wants = async (kind: 'boundFor' | 'passageOutlook') => (await Promise.all(opts.dispatchers.map((d) => d.wants(boat.id, kind)))).some(Boolean)
  if (!(await wants('boundFor'))) return 0
  const way = await aheadOf(pool, boat.id, opts.now)
  const place = now.place ?? (await placeAt(pool, opts.geocoder, boat.id, now.position.latitude, now.position.longitude, HOME_RADIUS))
  const event: NotifyEvent = { kind: 'boundFor', place, ...(way ? { ahead: way.ahead } : {}) }
  const outlook = (await wants('passageOutlook')) ? await opts.outlook?.(boat.id) : null
  // who gets both hears of the passage in one message
  const sends: Array<[NotifyEvent, Audience?]> = outlook
    ? [[{ ...event, outlook }, { kind: 'passageOutlook', on: true }], [event, { kind: 'passageOutlook', on: false }], [{ kind: 'passageOutlook', place, ...outlook }, { kind: 'boundFor', on: false }]]
    : [[event]]
  opts.log.info({ boatId: boat.id, event: event.kind }, 'notification')
  for (const [e, audience] of sends) await dispatch(opts.dispatchers, { id: boat.id, name: boat.name }, e, opts.log, audience)
  return 1
}

/** The way to the destination as the dashboard and share pages show it; null without one, or away from its route. */
async function aheadOf(pool: Pool, boatId: string, now: Date): Promise<{ destination: Place | null; ahead: Ahead } | null> {
  const way = await wayAhead(pool, boatId, now)
  if (typeof way === 'string') return null
  return { destination: way.place, ahead: { distance: way.remaining, arrive: way.eta } }
}

/** The track that ended where the boat lies now; null when its newest one ended before `after` (silent on the way in). */
async function sailedTo(pool: Pool, boatId: string, after: Date): Promise<{ distance: number; ms: number; end: Date } | null> {
  const { rows } = await pool.query<{ distance: number; start: Date; end: Date }>(
    'SELECT distance_m AS distance, start_ts AS start, end_ts AS end FROM tracks WHERE boat_id = $1 ORDER BY start_ts DESC LIMIT 1',
    [boatId],
  )
  const t = rows[0]
  return t && t.end >= after ? { distance: t.distance, ms: t.end.getTime() - t.start.getTime(), end: t.end } : null
}

/**
 * On departure: the open destination's place (the route's end, whose name may have been corrected since),
 * and whether to remind owner and crew to set one: none set, the boat has routes to choose from, and visitors
 * follow it through a live share link (a trip link whose trip is on, or a link of a track still under way).
 */
export async function destinationOnDeparture(pool: Pool, boatId: string, now: Date): Promise<{ destination: Place | null; remind: boolean }> {
  const { rows } = await pool.query<{ open: boolean; place: Place | null; routes: boolean; shared: boolean }>(
    `SELECT d.id IS NOT NULL AS open,
            coalesce(CASE WHEN d.reverse THEN r.start_place ELSE r.end_place END, d.place) AS place,
            EXISTS (SELECT 1 FROM planned_routes WHERE boat_id = $1 AND NOT temporary) AS routes,
            EXISTS (SELECT 1 FROM share_links l
                      LEFT JOIN trips tr ON tr.id = l.trip_id
                      LEFT JOIN tracks tk ON tk.id = l.track_id
                     WHERE l.boat_id = $1 AND (l.expires_at IS NULL OR l.expires_at > $2)
                       AND ((tr.id IS NOT NULL AND tr.start_ts <= $2 AND tr.end_ts >= $2) OR (tk.id IS NOT NULL AND NOT tk.ended))) AS shared
       FROM (SELECT 1) one
       LEFT JOIN boat_destinations d ON d.boat_id = $1 AND d.ended_at IS NULL
       LEFT JOIN planned_routes r ON r.id = d.route_id`,
    [boatId, now],
  )
  const row = rows[0]!
  return { destination: row.open ? row.place : null, remind: !row.open && row.routes && row.shared }
}

async function dispatch(dispatchers: Dispatcher[], boat: { id: string; name: string }, event: NotifyEvent, log: Pick<FastifyBaseLogger, 'warn'>, audience?: Audience) {
  for (const d of dispatchers) {
    try {
      await d.send(boat, event, audience)
    } catch (err) {
      log.warn({ err: { message: (err as Error).message }, boatId: boat.id, event: event.kind }, 'notification not sent')
    }
  }
}
