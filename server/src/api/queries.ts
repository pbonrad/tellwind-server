import { getCourse, type CourseDto } from '../planned/course.ts'
import { getDestination, type DestinationDto } from '../planned/destination.ts'
import type { SailIndexDto } from '../planned/departures.ts'
import type { WaterCurrent, Waves } from '../weather/provider.ts'
import type { Pool } from '../db.ts'
import { TRACK_FEATURES_KEY, TRACK_START_KEY } from '../seamap/features.ts'
import { harbourOf, type HarbourDto, type HarbourRow } from '../seamap/on-the-way.ts'
import { HOME_RADIUS } from '../tracks/params.ts'
import { mergeDetails, planningSpeedOf, type BoatDetails, type DetailField } from '../boats/details.ts'
import type { BoatRole } from '../crew/crew.ts'
import type { Place } from '../tracks/geocode.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { getBoatStatus, type BoatActivity, type BoatState, type BoatStatus } from '../tracks/status.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { getMooring, type MooringDto } from '../tracks/moored.ts'

/** Response shapes of contract/api.yaml. */
export interface BoatDto {
  id: string
  name: string | null
  /** null until the boat's first upload. */
  signalkId: string | null
}

export interface StatusDto {
  state: BoatState
  online: boolean
  activity: BoatActivity | null
  lastSeenAt: string | null
  lastRecordAt: string | null
}

export interface LatestDto {
  /** End of the interval. */
  ts: string
  intervalSeconds: number
  values: Record<string, unknown>
  position: { latitude: number; longitude: number; ts: string } | null
}

export interface WeatherDto {
  recordTs: string
  observedAt: string
  position: { latitude: number; longitude: number }
  /** A track's weather only (0.17): metres sailed from the track's start up to `recordTs`. */
  along?: number | null
  temperature: number | null
  feelsLike: number | null
  pressure: number | null
  humidity: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  clouds: number | null
  visibility: number | null
  rain1h: number | null
  snow1h: number | null
  conditionId: number | null
  condition: string | null
  description: string | null
  icon: string | null
  waves: Waves | null
  /** Sea surface temperature (K). */
  seaTemperature: number | null
  waterCurrent: WaterCurrent | null
  /** Sea level above mean sea level (m), tides included. */
  seaLevel: number | null
  source: 'open-meteo' | 'openweathermap' | 'simulated'
  /** live: fetched while the data was fresh; history: from the archives for late data. */
  kind: 'live' | 'history'
  /** Test data (SIMULATED_WEATHER), not a weather service. */
  simulated: boolean
}

export interface TrackEndDto {
  ts: string
  position: { latitude: number; longitude: number }
  place: Place | null
  placeEdited: boolean
  home: boolean
  harbour: HarbourDto | null
}

export interface TrackDto {
  id: string
  /**
   * `home`: within the boat's home harbour (HOME_RADIUS). `harbour` (0.23): the Seamap harbour the end lies in, else the
   * nearest within 300 m, once the worker has looked at the track as it is (seamap/features.ts); its pin opens it.
   */
  start: TrackEndDto
  end: TrackEndDto
  ended: boolean
  locked: boolean
  /** Written by the owner or crew; empty = none. */
  description: string
  durationSeconds: number
  distance: number
  avgSpeed: number
  maxSpeed: number | null
  /** True wind (m/s) during the track: lowest and highest interval average, highest gust; null without wind data. */
  trueWind: { min: number; max: number; gust: number | null } | null
  /** The track's level 1–5 from its weather, as its Weather tab rates it (0.20); null until the worker has worked it
   * out for the track as it is now, while under way, or without weather. */
  level: number | null
  /** The track's Sail index, stored with its level (owner's decision 2026-12-20); null with the level, or without wind. */
  sailIndex: SailIndexDto | null
  pointCount: number
  geometry: { type: 'LineString'; coordinates: number[][] }
  /** Sailed and motored (seconds, metres) when the boat has engine detection and the track has its battery's voltage; else null. */
  engine: { motorSeconds: number; motorDistance: number; sailSeconds: number; sailDistance: number } | null
}

export type MultiLine = { type: 'MultiLineString'; coordinates: number[][][] }

export interface DashboardDto {
  boat: BoatDto
  status: StatusDto
  latest: LatestDto | null
  weather: WeatherDto | null
  track: TrackDto | null
  /** Weather during the track, oldest first. */
  trackWeather: WeatherDto[]
  /** The track's stretches under engine (for the map). */
  motoring: MultiLine | null
  /** Mooring mode: where the boat lies while it is still; null under way. */
  mooring: MooringDto | null
  /** Where the boat is bound for; moored: the next destination. */
  destination: DestinationDto | null
  /** What the instruments follow (0.26); null for boats without the plugin's course reports. Never on share pages. */
  course: CourseDto | null
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** A boat as one user sees it: theirs (owner) or one they are crew on. */
export interface UserBoatDto extends BoatDto {
  /** What the boat records with. */
  source: 'signalk' | 'phone'
  role: BoatRole
  /** The owner's username (null for a boat without owner). */
  owner: string | null
  /** Engine detection: the battery whose voltage shows the engine running, and the threshold (V); null = off. */
  engine: EngineSetting | null
  /** Model, home port, MMSI, dimensions …: the owner's values, else what Signal K reports (boats/details.ts). */
  details: BoatDetails
  /** The fields of `details` that come from Signal K (the owner left them empty). */
  detailsFromSignalK: DetailField[]
  /** What the boat's Signal K reported last, also where the owner's values differ (owner only; null for crew or before a report). */
  signalkDetails: { values: Partial<Record<DetailField, string | number>>; reportedAt: string } | null
  /** The home harbour (its berth); null = not set. */
  home: { latitude: number; longitude: number; setAt: string } | null
  /** The owner's planning speed (m/s) for the weather along a route (release 0.16); null = unset (the web app assumes 5 kn). */
  planningSpeed: number | null
  /** Distance over time of all the boat's finished tracks (m/s), a hint for the planning speed; null without any. */
  averageSpeed: number | null
}

type UserBoatRow = Omit<UserBoatDto, 'details' | 'detailsFromSignalK' | 'signalkDetails' | 'home' | 'planningSpeed'> & {
  own_details: Record<string, unknown>
  reported_details: Record<string, unknown>
  reported_at: Date | null
  home_lat: number | null
  home_lon: number | null
  home_set_at: Date | null
}

function userBoatDto({ own_details, reported_details, reported_at, home_lat, home_lon, home_set_at, ...b }: UserBoatRow): UserBoatDto {
  const { details, fromSignalK } = mergeDetails(own_details, reported_details)
  return {
    ...b,
    details,
    detailsFromSignalK: fromSignalK,
    signalkDetails: b.role === 'owner' && reported_at ? { values: reported_details, reportedAt: reported_at.toISOString() } : null,
    home: home_lat !== null && home_lon !== null && home_set_at ? { latitude: home_lat, longitude: home_lon, setAt: home_set_at.toISOString() } : null,
    planningSpeed: planningSpeedOf(own_details),
  }
}

export interface EngineSetting {
  battery: string
  threshold: number
}

const userBoatSelect = `SELECT b.id::text, b.name, b.signalk_id AS "signalkId", b.source,
       CASE WHEN b.engine_battery IS NULL THEN NULL
            ELSE json_build_object('battery', b.engine_battery, 'threshold', b.engine_threshold::numeric) END AS engine,
       CASE WHEN b.user_id = $1 THEN 'owner' ELSE 'crew' END AS role, o.username AS owner,
       b.details AS own_details, b.signalk_details AS reported_details, b.signalk_details_at AS reported_at,
       ST_Y(b.home_position::geometry) AS home_lat, ST_X(b.home_position::geometry) AS home_lon, b.home_set_at,
       (SELECT sum(t.distance_m) / nullif(sum(extract(epoch FROM t.end_ts - t.start_ts)), 0)
          FROM tracks t WHERE t.boat_id = b.id AND (t.ended OR t.end_ts < now() - interval '30 minutes'))::float8 AS "averageSpeed"
  FROM boats b LEFT JOIN users o ON o.id = b.user_id
 WHERE (b.user_id = $1 OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = b.id AND c.user_id = $1))`

/** The boat, if this user owns it or is on its crew. */
export async function getUserBoat(pool: Pool, boatId: string, userId: string): Promise<UserBoatDto | undefined> {
  if (!/^\d{1,18}$/.test(boatId)) return undefined
  const { rows } = await pool.query<UserBoatRow>(`${userBoatSelect} AND b.id = $2`, [userId, boatId])
  return rows[0] && userBoatDto(rows[0])
}

/** The boat (no access check: for callers that checked already, and the public share pages). */
export async function getBoat(pool: Pool, boatId: string): Promise<BoatDto | undefined> {
  if (!/^\d{1,18}$/.test(boatId)) return undefined
  const { rows } = await pool.query<BoatDto>('SELECT id::text, name, signalk_id AS "signalkId" FROM boats WHERE id = $1', [boatId])
  return rows[0]
}

/** The user's boats (own first, then those they are crew on) with their status, the same as the dashboard's. */
export async function listBoats(pool: Pool, userId: string, now = new Date()): Promise<Array<UserBoatDto & { status: StatusDto }>> {
  const { rows } = await pool.query<UserBoatRow>(`${userBoatSelect} ORDER BY (b.user_id = $1) DESC, b.id`, [userId])
  return Promise.all(rows.map(async (b) => withStatus(pool, userBoatDto(b), now)))
}

export async function withStatus<B extends BoatDto>(pool: Pool, boat: B, now = new Date()): Promise<B & { status: StatusDto }> {
  return { ...boat, status: await getStatus(pool, boat.id, now) }
}

export interface ApiKeyDto {
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  /** The client that last uploaded with it (User-Agent, e.g. `signalk-tellwind/0.2.3`). */
  client: string | null
}

/** The boat's active API key (the newest, if the CLI made several) and how many there are. */
export async function getApiKey(pool: Pool, boatId: string): Promise<{ apiKey: ApiKeyDto | null; activeKeys: number }> {
  const { rows } = await pool.query<{ prefix: string; created_at: Date; last_used_at: Date | null; client: string | null; n: number }>(
    `SELECT prefix, created_at, last_used_at, client, count(*) OVER ()::int AS n
       FROM api_keys WHERE boat_id = $1 AND revoked_at IS NULL AND kind = 'signalk'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [boatId],
  )
  const k = rows[0]
  return {
    apiKey: k ? { prefix: k.prefix, createdAt: k.created_at.toISOString(), lastUsedAt: iso(k.last_used_at), client: k.client } : null,
    activeKeys: k?.n ?? 0,
  }
}

export async function getStatus(pool: Pool, boatId: string, now = new Date()): Promise<StatusDto> {
  return statusDto(await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now))
}

export const statusDto = (s: BoatStatus): StatusDto => ({
  state: s.state,
  online: s.online,
  activity: s.activity,
  lastSeenAt: iso(s.lastSeenAt),
  lastRecordAt: iso(s.lastRecordAt),
})

export async function getLatest(pool: Pool, boatId: string): Promise<LatestDto | null> {
  const { rows } = await pool.query<{ ts: Date; interval_seconds: number; data: Record<string, unknown>; position_outlier: boolean }>(
    `SELECT ts, interval_seconds, data, position_outlier FROM records
      WHERE boat_id = $1 AND NOT is_hidden(boat_id, ts) ORDER BY ts DESC LIMIT 1`,
    [boatId],
  )
  const latest = rows[0]
  if (!latest) return null
  const pos = await pool.query<{ ts: Date; lat: number; lon: number }>(
    `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM records
      WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)
      ORDER BY ts DESC LIMIT 1`,
    [boatId],
  )
  const p = pos.rows[0]
  return {
    ts: latest.ts.toISOString(),
    intervalSeconds: latest.interval_seconds,
    // a GPS glitch in the newest snapshot: its other values are fine, its position is not shown
    values: latest.position_outlier ? { ...latest.data, 'navigation.position': null } : latest.data,
    position: p ? { latitude: p.lat, longitude: p.lon, ts: p.ts.toISOString() } : null,
  }
}

const weatherSelect = `SELECT record_ts, observed_at, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon,
  temperature, feels_like, pressure, humidity, wind_speed, wind_direction, wind_gust, clouds, visibility,
  rain_1h, snow_1h, condition_id, condition, description, icon, source, kind,
  wave_height, wave_direction, wave_period, swell_height, swell_direction, swell_period, sea_temperature,
  current_drift, current_set, sea_level, wave_peak_period
  FROM weather_observations`

interface WeatherRow {
  record_ts: Date
  observed_at: Date
  lat: number
  lon: number
  temperature: number | null
  feels_like: number | null
  pressure: number | null
  humidity: number | null
  wind_speed: number | null
  wind_direction: number | null
  wind_gust: number | null
  clouds: number | null
  visibility: number | null
  rain_1h: number | null
  snow_1h: number | null
  condition_id: number | null
  condition: string | null
  description: string | null
  icon: string | null
  source: 'open-meteo' | 'openweathermap' | 'simulated'
  kind: 'live' | 'history'
  wave_height: number | null
  wave_direction: number | null
  wave_period: number | null
  swell_height: number | null
  swell_direction: number | null
  swell_period: number | null
  sea_temperature: number | null
  current_drift: number | null
  current_set: number | null
  sea_level: number | null
  wave_peak_period: number | null
}

function weatherDto(r: WeatherRow): WeatherDto {
  const waves = {
    height: r.wave_height,
    direction: r.wave_direction,
    period: r.wave_period,
    swellHeight: r.swell_height,
    swellDirection: r.swell_direction,
    swellPeriod: r.swell_period,
    peakPeriod: r.wave_peak_period,
  }
  return {
    recordTs: r.record_ts.toISOString(),
    observedAt: r.observed_at.toISOString(),
    position: { latitude: r.lat, longitude: r.lon },
    temperature: r.temperature,
    feelsLike: r.feels_like,
    pressure: r.pressure,
    humidity: r.humidity,
    windSpeed: r.wind_speed,
    windDirection: r.wind_direction,
    windGust: r.wind_gust,
    clouds: r.clouds,
    visibility: r.visibility,
    rain1h: r.rain_1h,
    snow1h: r.snow_1h,
    conditionId: r.condition_id,
    condition: r.condition,
    description: r.description,
    icon: r.icon,
    waves: Object.values(waves).some((v) => v !== null) ? waves : null,
    seaTemperature: r.sea_temperature,
    waterCurrent: r.current_drift !== null || r.current_set !== null ? { drift: r.current_drift, set: r.current_set } : null,
    seaLevel: r.sea_level,
    source: r.source,
    kind: r.kind,
    simulated: r.source === 'simulated',
  }
}

export async function getLatestWeather(pool: Pool, boatId: string): Promise<WeatherDto | null> {
  const { rows } = await pool.query<WeatherRow>(
    `${weatherSelect} WHERE boat_id = $1 AND NOT is_hidden(boat_id, record_ts) ORDER BY record_ts DESC LIMIT 1`,
    [boatId],
  )
  return rows[0] ? weatherDto(rows[0]) : null
}

/** The newest observation in [from, to), or null. */
export async function latestWeatherIn(pool: Pool, boatId: string, from: Date, to: Date): Promise<WeatherDto | null> {
  const { rows } = await pool.query<WeatherRow>(
    `${weatherSelect} WHERE boat_id = $1 AND record_ts >= $2 AND record_ts < $3 AND NOT is_hidden(boat_id, record_ts)
      ORDER BY record_ts DESC LIMIT 1`,
    [boatId, from, to],
  )
  return rows[0] ? weatherDto(rows[0]) : null
}

/**
 * A track's weather with `along` (0.17): the distance sailed from `from` (the track's start) up to each observation,
 * summed over the steps between the visible, good fixes in [from, to] like the track's own distance, so a round trip
 * passing a spot twice still counts right. Null before the first fix.
 */
export async function alongTrack(pool: Pool, boatId: string, from: Date, to: Date, weather: WeatherDto[]): Promise<WeatherDto[]> {
  if (!weather.length) return weather
  const fixes = await fixesAlong(pool, boatId, from, to)
  return weather.map((w) => {
    // the newest fix at or before the observation's snapshot
    const found = lastAtOrBefore(fixes.times, Date.parse(w.recordTs))
    return { ...w, along: found < 0 ? null : fixes.along[found]! }
  })
}

/**
 * The visible, good fixes in [from, to] with the distance sailed up to each (m), summed over the steps between them
 * like the track's own distance (0.17; shared with a track's weather in 0.20).
 */
export async function fixesAlong(pool: Pool, boatId: string, from: Date, to: Date): Promise<{ times: number[]; along: number[] }> {
  const { rows } = await pool.query<{ ts: Date; along: number }>(
    `SELECT ts, sum(step) OVER (ORDER BY ts) AS along
       FROM (SELECT ts, coalesce(ST_Distance(position, lag(position) OVER (ORDER BY ts)), 0) AS step
               FROM records
              WHERE boat_id = $1 AND ts >= $2 AND ts <= $3 AND position IS NOT NULL
                AND NOT position_outlier AND NOT is_hidden(boat_id, ts)) steps
      ORDER BY ts`,
    [boatId, from, to],
  )
  return { times: rows.map((r) => r.ts.getTime()), along: rows.map((r) => Number(r.along)) }
}

/** The index of the last of the sorted `times` at or before `t`; −1 where there is none. */
export function lastAtOrBefore(times: number[], t: number): number {
  let lo = 0
  let hi = times.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= t) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

export async function listWeather(pool: Pool, boatId: string, from: Date, to: Date): Promise<WeatherDto[]> {
  const { rows } = await pool.query<WeatherRow>(
    `${weatherSelect} WHERE boat_id = $1 AND record_ts >= $2 AND record_ts < $3 AND NOT is_hidden(boat_id, record_ts)
      ORDER BY record_ts LIMIT 5000`,
    [boatId, from, to],
  )
  return rows.map(weatherDto)
}

/** Simplification tolerance for list geometry, in degrees (~50 m). */
const SIMPLIFY_DEG = 0.0005

const TWS = 'environment.wind.speedTrue'

function trackSelect(geometry: 'full' | 'simplified'): string {
  const geom =
    geometry === 'full'
      ? 'ST_AsGeoJSON(t.geom::geometry, 7)::json'
      : `ST_AsGeoJSON(COALESCE(ST_Simplify(t.geom::geometry, ${SIMPLIFY_DEG}, true), t.geom::geometry), 6)::json`
  return `SELECT t.id::text, t.start_ts, t.end_ts, (t.ended OR t.end_ts < $1) AS ended, t.locked, t.point_count,
    t.distance_m, t.max_sog, t.start_place, t.end_place, t.start_place_edited, t.end_place_edited, t.description,
    ST_Y(t.start_position::geometry) AS slat, ST_X(t.start_position::geometry) AS slon,
    ST_Y(t.end_position::geometry) AS elat, ST_X(t.end_position::geometry) AS elon,
    ${geom} AS geometry, w.tws_min, w.tws_max, w.tws_gust, tl.level, tl.sail_index, tl.upwind_m, tl.light_wind_m, e.motor_s, e.motor_m, e.sail_s, e.sail_m, hf.harbours,
    COALESCE(ST_DWithin(t.start_position, hb.home_position, ${HOME_RADIUS}), false) AS shome,
    COALESCE(ST_DWithin(t.end_position, hb.home_position, ${HOME_RADIUS}), false) AS ehome
    FROM tracks t
    JOIN boats hb ON hb.id = t.boat_id
    -- the level the worker stored (tracks/levels.ts), only while it belongs to the track as it is
    LEFT JOIN track_levels tl ON tl.track_id = t.id AND tl.track_updated_at = t.updated_at
    -- true wind over the track's records (hidden ranges and missing values left out); PK range scan:
    -- range of the interval averages, and the highest gust (interval max)
    LEFT JOIN LATERAL (
      SELECT min((r.data->'${TWS}'->>'avg')::float8) AS tws_min, max((r.data->'${TWS}'->>'avg')::float8) AS tws_max,
             max((r.data->'${TWS}'->>'max')::float8) AS tws_gust
        FROM records r
       WHERE r.boat_id = t.boat_id AND r.ts BETWEEN t.start_ts AND t.end_ts
         AND jsonb_typeof(r.data->'${TWS}'->'avg') = 'number' AND NOT is_hidden(r.boat_id, r.ts)
    ) w ON true
    -- the harbours at its ends (0.23), only while they belong to the line as it is; under way the one it started in
    -- (seamap/features.ts; geom is the track's: track_features has none)
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', f.id::text, 'osm_id', f.osm_id::text, 'name', f.name, 'lat', ST_Y(f.position::geometry),
                                          'lon', ST_X(f.position::geometry), 'distance_m', f.distance_m, 'details', f.details)) AS harbours
        FROM track_features f
       WHERE f.track_id = t.id AND f.kind = 'harbour' AND t.features_key IN (${TRACK_FEATURES_KEY}, ${TRACK_START_KEY})
    ) hf ON true
    ${engineJoin('t')}`
}

/**
 * Sailed and motored of track `t` (when the boat has engine detection): `<alias>.motor_s`,
 * `motor_m`, `sail_s`, `sail_m`, all NULL without values. Each stretch between two good fixes
 * counts as motored when the record ending it has the battery above the threshold.
 */
export function engineJoin(t: string, alias = 'e'): string {
  return `LEFT JOIN LATERAL (
      SELECT sum(s.secs) FILTER (WHERE s.motor) AS motor_s, sum(s.dist) FILTER (WHERE s.motor) AS motor_m,
             sum(s.secs) FILTER (WHERE NOT s.motor) AS sail_s, sum(s.dist) FILTER (WHERE NOT s.motor) AS sail_m
        FROM (${engineSteps(`${t}.boat_id`, `${t}.start_ts`, `${t}.end_ts`)}) s
    ) ${alias} ON true`
}

export type EngineSplitDto = NonNullable<TrackDto['engine']>

/** Engine sums from SQL (`engineJoin`) → the API's split; null when nothing had a value. */
export function engineDto(r: { motor_s: number | null; motor_m: number | null; sail_s: number | null; sail_m: number | null }): EngineSplitDto | null {
  return r.motor_s === null && r.sail_s === null
    ? null
    : { motorSeconds: r.motor_s ?? 0, motorDistance: r.motor_m ?? 0, sailSeconds: r.sail_s ?? 0, sailDistance: r.sail_m ?? 0 }
}

/** The splits of several tracks added up; null when none has one. */
export function sumEngine(splits: Array<EngineSplitDto | null>): EngineSplitDto | null {
  const known = splits.filter((e) => e !== null)
  if (!known.length) return null
  return {
    motorSeconds: known.reduce((s, e) => s + e.motorSeconds, 0),
    motorDistance: known.reduce((s, e) => s + e.motorDistance, 0),
    sailSeconds: known.reduce((s, e) => s + e.sailSeconds, 0),
    sailDistance: known.reduce((s, e) => s + e.sailDistance, 0),
  }
}

/**
 * The steps of a track for engine detection: one row per good fix in [from, to] (visible, not a
 * glitch) with `motor` (the record's battery voltage average above the boat's threshold; NULL
 * without a value, or when the boat has no engine detection), and the seconds, metres and line
 * from the previous fix (NULL for the first).
 */
function engineSteps(boat: string, from: string, to: string): string {
  return `SELECT r.ts,
           (r.data->('electrical.batteries.' || b.engine_battery || '.voltage')->>'avg')::float8 > b.engine_threshold AS motor,
           extract(epoch FROM r.ts - lag(r.ts) OVER w)::float8 AS secs,
           ST_Distance(r.position, lag(r.position) OVER w) AS dist,
           ST_MakeLine(lag(r.position::geometry) OVER w, r.position::geometry) AS seg
      FROM boats b JOIN records r ON r.boat_id = b.id
     WHERE b.id = ${boat} AND b.engine_battery IS NOT NULL AND r.ts BETWEEN ${from} AND ${to}
       AND r.position IS NOT NULL AND NOT r.position_outlier AND NOT is_hidden(r.boat_id, r.ts)
    WINDOW w AS (ORDER BY r.ts)`
}

/** The stretches of a track under engine, as one MultiLineString (null without any or without engine detection). */
export async function motoringLines(pool: Pool, boatId: string, from: Date, to: Date): Promise<MultiLine | null> {
  const { rows } = await pool.query<{ lines: MultiLine | null }>(
    `SELECT ST_AsGeoJSON(ST_Multi(ST_LineMerge(ST_Collect(s.seg ORDER BY s.ts))), 7)::json AS lines
       FROM (${engineSteps('$1', '$2', '$3')}) s
      WHERE s.motor AND s.secs IS NOT NULL`,
    [boatId, from, to],
  )
  return rows[0]?.lines ?? null
}

interface TrackRow {
  id: string
  start_ts: Date
  end_ts: Date
  ended: boolean
  locked: boolean
  point_count: number
  distance_m: number
  max_sog: number | null
  start_place: Place | null
  end_place: Place | null
  start_place_edited: boolean
  end_place_edited: boolean
  description: string
  shome: boolean
  ehome: boolean
  slat: number
  slon: number
  elat: number
  elon: number
  geometry: { type: 'LineString'; coordinates: number[][] }
  tws_min: number | null
  tws_max: number | null
  tws_gust: number | null
  level: number | null
  sail_index: number | null
  upwind_m: number | null
  light_wind_m: number | null
  motor_s: number | null
  motor_m: number | null
  sail_s: number | null
  sail_m: number | null
  harbours: HarbourRow[] | null
}

function trackDto(r: TrackRow): TrackDto {
  const durationSeconds = (r.end_ts.getTime() - r.start_ts.getTime()) / 1000
  const harbours = (r.harbours ?? []).map(harbourOf)
  const harbour = (end: 'start' | 'end') => harbours.find((h) => h.end === end) ?? null
  return {
    id: r.id,
    start: {
      ts: r.start_ts.toISOString(),
      position: { latitude: r.slat, longitude: r.slon },
      place: r.start_place,
      placeEdited: r.start_place_edited,
      home: r.shome,
      harbour: harbour('start'),
    },
    end: {
      ts: r.end_ts.toISOString(),
      position: { latitude: r.elat, longitude: r.elon },
      place: r.end_place,
      placeEdited: r.end_place_edited,
      home: r.ehome,
      harbour: harbour('end'),
    },
    ended: r.ended,
    locked: r.locked,
    description: r.description,
    durationSeconds,
    distance: r.distance_m,
    avgSpeed: durationSeconds > 0 ? r.distance_m / durationSeconds : 0,
    maxSpeed: r.max_sog,
    trueWind: r.tws_min === null || r.tws_max === null ? null : { min: r.tws_min, max: r.tws_max, gust: r.tws_gust },
    level: r.level,
    sailIndex:
      r.level === null || r.sail_index === null ? null : { sailIndex: r.sail_index, upwind: r.upwind_m ?? 0, lightWind: r.light_wind_m ?? 0 },
    engine: engineDto(r),
    pointCount: r.point_count,
    geometry: r.geometry,
  }
}

/** A track counts as ended once nothing extended it for this long. */
export const finishedBefore = (now: Date) => new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)

/** The current track, or else the most recent one (full geometry). */
export async function getCurrentTrack(pool: Pool, boatId: string, now = new Date()): Promise<TrackDto | null> {
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect('full')} WHERE t.boat_id = $2 ORDER BY t.start_ts DESC LIMIT 1`,
    [finishedBefore(now), boatId],
  )
  return rows[0] ? trackDto(rows[0]) : null
}

/** Tracks lying entirely within [from, to], oldest first (trips and share links). */
export async function listTracksWithin(
  pool: Pool,
  boatId: string,
  from: Date,
  to: Date,
  geometry: 'full' | 'simplified',
  now = new Date(),
): Promise<TrackDto[]> {
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect(geometry)} WHERE t.boat_id = $2 AND t.start_ts >= $3 AND t.end_ts <= $4 ORDER BY t.start_ts LIMIT 5000`,
    [finishedBefore(now), boatId, from, to],
  )
  return rows.map(trackDto)
}

/** Tracks by id (simplified geometry), oldest first; ids the boat does not have are left out. */
export async function listTracksByIds(pool: Pool, boatId: string, ids: string[], now = new Date()): Promise<TrackDto[]> {
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect('simplified')} WHERE t.boat_id = $2 AND t.id = ANY($3::bigint[]) ORDER BY t.start_ts`,
    [finishedBefore(now), boatId, ids],
  )
  return rows.map(trackDto)
}

interface LatLon {
  latitude: number
  longitude: number
}

/**
 * Finished tracks from one place to another, either way: the start within `radius` m of one point and the
 * end within it of the other (a planned route's history, release 0.15), newest first.
 */
export async function listTracksBetween(pool: Pool, boatId: string, a: LatLon, b: LatLon, radius: number, now = new Date()): Promise<TrackDto[]> {
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect('simplified')}
     WHERE t.boat_id = $2 AND (t.ended OR t.end_ts < $1) AND t.id IN (
       -- the ends first, so the wind and engine sums are only made for these
       SELECT m.id FROM tracks m,
              LATERAL (SELECT ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography AS a, ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography AS b) p
        WHERE m.boat_id = $2
          AND ((ST_DWithin(m.start_position, p.a, $7) AND ST_DWithin(m.end_position, p.b, $7))
            OR (ST_DWithin(m.start_position, p.b, $7) AND ST_DWithin(m.end_position, p.a, $7))))
     ORDER BY t.start_ts DESC LIMIT 500`,
    [finishedBefore(now), boatId, a.longitude, a.latitude, b.longitude, b.latitude, radius],
  )
  return rows.map(trackDto)
}

/** One track with full geometry, without weather and shares. */
export async function getTrackOnly(pool: Pool, boatId: string, trackId: string, now = new Date()): Promise<TrackDto | undefined> {
  if (!/^\d{1,18}$/.test(trackId)) return undefined
  const { rows } = await pool.query<TrackRow>(`${trackSelect('full')} WHERE t.boat_id = $2 AND t.id = $3`, [
    finishedBefore(now),
    boatId,
    trackId,
  ])
  return rows[0] ? trackDto(rows[0]) : undefined
}

export async function listTracks(pool: Pool, boatId: string, from: Date, to: Date, now = new Date()): Promise<TrackDto[]> {
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect('simplified')} WHERE t.boat_id = $2 AND t.start_ts >= $3 AND t.start_ts < $4
      ORDER BY t.start_ts DESC LIMIT 2000`,
    [finishedBefore(now), boatId, from, to],
  )
  return rows.map(trackDto)
}

/** At most this many tracks in a search result (newest first). */
export const SEARCH_LIMIT = 200

/**
 * Tracks that started or ended at a place whose name (or region) contains `q`, or whose description
 * does, case-insensitive, newest first (simplified geometry, like the list).
 */
export async function searchTracks(pool: Pool, boatId: string, q: string, now = new Date()): Promise<TrackDto[]> {
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const { rows } = await pool.query<TrackRow>(
    `${trackSelect('simplified')} WHERE t.boat_id = $2 AND (
        t.start_place->>'name' ILIKE $3 OR t.end_place->>'name' ILIKE $3 OR
        t.start_place->>'state' ILIKE $3 OR t.end_place->>'state' ILIKE $3 OR t.description ILIKE $3)
      ORDER BY t.start_ts DESC LIMIT ${SEARCH_LIMIT}`,
    [finishedBefore(now), boatId, pattern],
  )
  return rows.map(trackDto)
}

export async function getTrack(
  pool: Pool,
  boatId: string,
  trackId: string,
  now = new Date(),
): Promise<(TrackDto & { weather: WeatherDto[]; motoring: MultiLine | null }) | undefined> {
  if (!/^\d{1,18}$/.test(trackId)) return undefined
  const { rows } = await pool.query<TrackRow>(`${trackSelect('full')} WHERE t.boat_id = $2 AND t.id = $3`, [
    finishedBefore(now),
    boatId,
    trackId,
  ])
  const row = rows[0]
  if (!row) return undefined
  // Weather during the track: snapshot times within [start, end].
  const weather = await pool.query<WeatherRow>(
    `${weatherSelect} WHERE boat_id = $1 AND record_ts >= $2 AND record_ts <= $3 AND NOT is_hidden(boat_id, record_ts)
      ORDER BY record_ts`,
    [boatId, row.start_ts, row.end_ts],
  )
  const dto = trackDto(row)
  return {
    ...dto,
    weather: await alongTrack(pool, boatId, row.start_ts, row.end_ts, weather.rows.map(weatherDto)),
    motoring: dto.engine?.motorSeconds ? await motoringLines(pool, boatId, row.start_ts, row.end_ts) : null,
  }
}

/** The track before and after another one (by start), for the track page's arrows. */
export interface TrackNeighbourDto {
  id: string
  start: string
  startPlace: Place | null
  endPlace: Place | null
}

export async function trackNeighbours(
  pool: Pool,
  boatId: string,
  start: string,
): Promise<{ previous: TrackNeighbourDto | null; next: TrackNeighbourDto | null }> {
  const one = async (cmp: '<' | '>', order: 'ASC' | 'DESC') => {
    const { rows } = await pool.query<{ id: string; start_ts: Date; start_place: Place | null; end_place: Place | null }>(
      `SELECT id::text, start_ts, start_place, end_place FROM tracks
        WHERE boat_id = $1 AND start_ts ${cmp} $2 ORDER BY start_ts ${order} LIMIT 1`,
      [boatId, start],
    )
    const r = rows[0]
    return r ? { id: r.id, start: r.start_ts.toISOString(), startPlace: r.start_place, endPlace: r.end_place } : null
  }
  const [previous, next] = await Promise.all([one('<', 'DESC'), one('>', 'ASC')])
  return { previous, next }
}

/** The batteries a boat reports (newest records), with their latest voltage: the choice for engine detection. */
export async function listBatteries(pool: Pool, boatId: string): Promise<Array<{ id: string; voltage: number | null; ts: string }>> {
  const { rows } = await pool.query<{ id: string; voltage: number | null; ts: Date }>(
    `SELECT DISTINCT ON (k.id) k.id, (r.data->k.key->>'avg')::float8 AS voltage, r.ts
       FROM (SELECT ts, data FROM records WHERE boat_id = $1 ORDER BY ts DESC LIMIT 300) r
      CROSS JOIN LATERAL (
        SELECT key, substring(key FROM '^electrical\\.batteries\\.([^.]+)\\.voltage$') AS id FROM jsonb_object_keys(r.data) key
      ) k
      WHERE k.id IS NOT NULL
      ORDER BY k.id, r.ts DESC`,
    [boatId],
  )
  return rows.map((r) => ({ id: r.id, voltage: r.voltage, ts: r.ts.toISOString() }))
}

/** How many of the newest uploaded records "What the boat sends" looks at (≈ 25 h at 5 min). */
export const RECEIVED_RECORDS = 300

export interface ReceivedDto {
  /** Records looked at, and the time they span; 0 and nulls without uploads. */
  records: number
  from: string | null
  to: string | null
  values: Array<{ path: string; records: number; lastSeen: string; latest: unknown }>
}

/**
 * Which values the boat sends: every key in its newest uploaded records (plugin uploads only,
 * not imports), with how many records have a value, when it was last there and that newest
 * value as stored. Keys that are only ever null (the plugin knows the path, the boat never sent
 * it) are left out, so "not received" is anything missing from the list.
 */
export async function listReceived(pool: Pool, boatId: string): Promise<ReceivedDto> {
  const recent = `SELECT r.ts, r.data FROM records r JOIN ingest_batches b ON b.id = r.batch_id
                   WHERE r.boat_id = $1 AND b.import_id IS NULL AND NOT is_hidden(r.boat_id, r.ts)
                   ORDER BY r.ts DESC LIMIT ${RECEIVED_RECORDS}`
  const [span, values] = await Promise.all([
    pool.query<{ n: number; from: Date | null; to: Date | null }>(`SELECT count(*)::int AS n, min(ts) AS from, max(ts) AS to FROM (${recent}) r`, [boatId]),
    pool.query<{ path: string; records: number; last_seen: Date; latest: unknown }>(
      `SELECT e.key AS path, count(*)::int AS records, max(r.ts) AS last_seen, (array_agg(e.value ORDER BY r.ts DESC))[1] AS latest
         FROM (${recent}) r CROSS JOIN LATERAL jsonb_each(r.data) e
        WHERE e.value <> 'null'::jsonb
        GROUP BY e.key
        ORDER BY e.key`,
      [boatId],
    ),
  ])
  const s = span.rows[0]!
  return {
    records: s.n,
    from: s.from?.toISOString() ?? null,
    to: s.to?.toISOString() ?? null,
    values: values.rows.map((v) => ({ path: v.path, records: v.records, lastSeen: v.last_seen.toISOString(), latest: v.latest })),
  }
}

/** Switches engine detection on (battery + threshold in V) or off (null). */
export async function setEngineSetting(pool: Pool, boatId: string, engine: EngineSetting | null): Promise<void> {
  await pool.query('UPDATE boats SET engine_battery = $2, engine_threshold = $3 WHERE id = $1', [boatId, engine?.battery ?? null, engine?.threshold ?? null])
}

/**
 * Every snapshot of a track, oldest first, each as the dashboard's `latest` would have shown it
 * at that moment (for the replay): values as stored (a GPS glitch's `navigation.position` null),
 * `position` = the newest good fix up to then. Hidden ranges are left out.
 */
export async function getTrackRecords(pool: Pool, boatId: string, trackId: string): Promise<LatestDto[] | undefined> {
  if (!/^\d{1,18}$/.test(trackId)) return undefined
  const track = await pool.query<{ start_ts: Date; end_ts: Date }>('SELECT start_ts, end_ts FROM tracks WHERE boat_id = $1 AND id = $2', [
    boatId,
    trackId,
  ])
  const t = track.rows[0]
  if (!t) return undefined
  const { rows } = await pool.query<{
    ts: Date
    interval_seconds: number
    data: Record<string, unknown>
    position_outlier: boolean
    lat: number | null
    lon: number | null
  }>(
    `SELECT ts, interval_seconds, data, position_outlier, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon
       FROM records WHERE boat_id = $1 AND ts >= $2 AND ts <= $3 AND NOT is_hidden(boat_id, ts) ORDER BY ts`,
    [boatId, t.start_ts, t.end_ts],
  )
  let fix: LatestDto['position'] = null
  return rows.map((r) => {
    if (r.lat !== null && r.lon !== null && !r.position_outlier) fix = { latitude: r.lat, longitude: r.lon, ts: r.ts.toISOString() }
    return {
      ts: r.ts.toISOString(),
      intervalSeconds: r.interval_seconds,
      values: r.position_outlier ? { ...r.data, 'navigation.position': null } : r.data,
      position: fix,
    }
  })
}

export async function listTrackMonths(pool: Pool, boatId: string, timeZone: string) {
  const { rows } = await pool.query<{ year: number; month: number; count: number; distance: number }>(
    `SELECT extract(year FROM start_ts AT TIME ZONE $2)::int AS year,
            extract(month FROM start_ts AT TIME ZONE $2)::int AS month,
            count(*)::int AS count, sum(distance_m) AS distance
       FROM tracks WHERE boat_id = $1 GROUP BY 1, 2 ORDER BY 1 DESC, 2 DESC`,
    [boatId, timeZone],
  )
  return rows
}

export async function getDashboard(pool: Pool, boat: BoatDto, opts: { now?: Date; geocoder?: Geocoder | undefined } = {}): Promise<DashboardDto> {
  const now = opts.now ?? new Date()
  const [status, latest, weather, track] = await Promise.all([
    getBoatStatus(pool, boat.id, DEFAULT_TRACK_PARAMS, now),
    getLatest(pool, boat.id),
    getLatestWeather(pool, boat.id),
    getCurrentTrack(pool, boat.id, now),
  ])
  // the track's weather (Weather tab) and its stretches under engine (map)
  const [trackWeather, motoring] = track
    ? await Promise.all([
        listWeather(pool, boat.id, new Date(track.start.ts), new Date(Date.parse(track.end.ts) + 1)).then((w) =>
          alongTrack(pool, boat.id, new Date(track.start.ts), new Date(track.end.ts), w),
        ),
        track.engine?.motorSeconds ? motoringLines(pool, boat.id, new Date(track.start.ts), new Date(track.end.ts)) : null,
      ])
    : [[], null]
  const mooring = await getMooring(pool, boat.id, status, latest, track, opts.geocoder)
  const destination = await getDestination(pool, boat.id, status, latest?.position ?? null, track)
  const course = await getCourse(pool, boat.id, now)
  return { boat, status: statusDto(status), latest, weather, track, trackWeather, motoring, mooring, destination, course }
}
