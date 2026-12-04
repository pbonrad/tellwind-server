import type { Pool } from '../db.ts'
import { engineDto, engineJoin, sumEngine, type EngineSplitDto } from '../api/queries.ts'
import type { Place } from '../tracks/geocode.ts'

/**
 * Statistics of a boat's tracks: for one year (by start time in the browser's time zone) or all
 * years. Derived from `tracks` (deleted tracks are gone, hidden ranges never form one; imported
 * tracks count) and, for the wind, the visible records within them. Nothing is stored.
 */

/** A track a record or the map points to. */
export interface StatsTrack {
  id: string
  start: string
  end: string
  startPlace: Place | null
  endPlace: Place | null
  distance: number
  durationSeconds: number
}

export interface StatsRecord {
  /** SI: m/s for speeds and wind. */
  value: number
  track: StatsTrack
}

export interface StatsPeriod {
  year: number
  /** 1–12 for a year's months; null in the all-years view (one row per year). */
  month: number | null
  tracks: number
  distance: number
  underwaySeconds: number
  days: number
}

export interface StatsPlace {
  name: string | null
  country: string | null
  latitude: number
  longitude: number
  /** Tracks that started or ended here. */
  tracks: number
}

export interface StatsDto {
  years: number[]
  year: number | null
  /** `engine`: sailed and motored over the tracks that have a split (engine detection); null when none has. */
  totals: { tracks: number; distance: number; underwaySeconds: number; days: number; engine: EngineSplitDto | null }
  records: {
    topSpeed: StatsRecord | null
    strongestWind: StatsRecord | null
    strongestGust: StatsRecord | null
    longestDistance: StatsTrack | null
  }
  countries: Array<{ code: string; tracks: number }>
  places: StatsPlace[]
  periods: StatsPeriod[]
  lines: { type: 'MultiLineString'; coordinates: number[][][] } | null
}

const TWS = 'environment.wind.speedTrue'

/** Map lines: simplified more for all years (many tracks, small scale). Degrees. */
const SIMPLIFY_YEAR = 0.0005
const SIMPLIFY_ALL = 0.002

interface Row {
  id: string
  start_ts: Date
  end_ts: Date
  distance_m: number
  max_sog: number | null
  start_place: Place | null
  end_place: Place | null
  slat: number
  slon: number
  elat: number
  elon: number
  year: number
  month: number
  days: string[]
  tws_max: number | null
  tws_gust: number | null
  geometry: { type: 'LineString'; coordinates: number[][] } | null
  motor_s: number | null
  motor_m: number | null
  sail_s: number | null
  sail_m: number | null
}

/** Years with tracks, newest first (local start time). */
async function listYears(pool: Pool, boatId: string, timeZone: string): Promise<number[]> {
  const { rows } = await pool.query<{ year: number }>(
    `SELECT DISTINCT extract(year FROM start_ts AT TIME ZONE $2)::int AS year FROM tracks WHERE boat_id = $1 ORDER BY 1 DESC`,
    [boatId, timeZone],
  )
  return rows.map((r) => r.year)
}

export async function getStats(pool: Pool, boatId: string, timeZone: string, year: number | null): Promise<StatsDto> {
  const years = await listYears(pool, boatId, timeZone)
  const { rows } = await pool.query<Row>(
    `SELECT t.id::text, t.start_ts, t.end_ts, t.distance_m, t.max_sog, t.start_place, t.end_place,
            ST_Y(t.start_position::geometry) AS slat, ST_X(t.start_position::geometry) AS slon,
            ST_Y(t.end_position::geometry) AS elat, ST_X(t.end_position::geometry) AS elon,
            extract(year FROM t.start_ts AT TIME ZONE $2)::int AS year,
            extract(month FROM t.start_ts AT TIME ZONE $2)::int AS month,
            -- every local calendar day the track touches
            (SELECT array_agg(to_char(d, 'YYYY-MM-DD'))
               FROM generate_series(date_trunc('day', t.start_ts AT TIME ZONE $2), t.end_ts AT TIME ZONE $2, interval '1 day') d) AS days,
            w.tws_max, w.tws_gust, e.motor_s, e.motor_m, e.sail_s, e.sail_m,
            ST_AsGeoJSON(COALESCE(ST_Simplify(t.geom::geometry, $4, true), t.geom::geometry), 5)::json AS geometry
       FROM tracks t
       -- true wind within the track: the strongest interval average and the highest gust (interval max)
       LEFT JOIN LATERAL (
         SELECT max((r.data->'${TWS}'->>'avg')::float8) AS tws_max, max((r.data->'${TWS}'->>'max')::float8) AS tws_gust
           FROM records r
          WHERE r.boat_id = t.boat_id AND r.ts BETWEEN t.start_ts AND t.end_ts
            AND jsonb_typeof(r.data->'${TWS}'->'avg') = 'number' AND NOT is_hidden(r.boat_id, r.ts)
       ) w ON true
       ${engineJoin('t')}
      WHERE t.boat_id = $1 AND ($3::int IS NULL OR extract(year FROM t.start_ts AT TIME ZONE $2) = $3)
      ORDER BY t.start_ts`,
    [boatId, timeZone, year, year === null ? SIMPLIFY_ALL : SIMPLIFY_YEAR],
  )
  return { years, year, ...summarise(rows, year === null) }
}

const trackOf = (r: Row): StatsTrack => ({
  id: r.id,
  start: r.start_ts.toISOString(),
  end: r.end_ts.toISOString(),
  startPlace: r.start_place,
  endPlace: r.end_place,
  distance: r.distance_m,
  durationSeconds: (r.end_ts.getTime() - r.start_ts.getTime()) / 1000,
})

/** The row with the highest `value` (the earliest on a tie), or undefined. */
function best(rows: Row[], value: (r: Row) => number | null): Row | undefined {
  let top: Row | undefined
  let topValue = -Infinity
  for (const r of rows) {
    const v = value(r)
    if (v !== null && Number.isFinite(v) && v > topValue) {
      top = r
      topValue = v
    }
  }
  return top
}

const record = (rows: Row[], value: (r: Row) => number | null): StatsRecord | null => {
  const r = best(rows, value)
  return r ? { value: value(r)!, track: trackOf(r) } : null
}

/** Places close together are one place: by name and country, else by position (~1 km). */
const placeKey = (place: Place | null, lat: number, lon: number) =>
  place ? `${place.name}|${place.country}` : `@${lat.toFixed(2)},${lon.toFixed(2)}`

/** Totals, records, countries, places, periods and map lines of the given tracks (pure). */
export function summarise(rows: Row[], byYear: boolean): Omit<StatsDto, 'years' | 'year'> {
  const allDays = new Set<string>()
  const periods = new Map<string, StatsPeriod & { daySet: Set<string> }>()
  const countries = new Map<string, Set<string>>()
  const places = new Map<string, { place: Place | null; lat: number; lon: number; n: number; tracks: Set<string> }>()
  let distance = 0
  let underway = 0
  const lines: number[][][] = []

  for (const r of rows) {
    const seconds = (r.end_ts.getTime() - r.start_ts.getTime()) / 1000
    distance += r.distance_m
    underway += seconds
    const key = byYear ? `${r.year}` : `${r.year}-${r.month}`
    let p = periods.get(key)
    if (!p) {
      p = { year: r.year, month: byYear ? null : r.month, tracks: 0, distance: 0, underwaySeconds: 0, days: 0, daySet: new Set() }
      periods.set(key, p)
    }
    p.tracks++
    p.distance += r.distance_m
    p.underwaySeconds += seconds
    for (const d of r.days ?? []) {
      allDays.add(d)
      p.daySet.add(d)
    }
    for (const [place, lat, lon] of [
      [r.start_place, r.slat, r.slon],
      [r.end_place, r.elat, r.elon],
    ] as Array<[Place | null, number, number]>) {
      if (place?.country) {
        const code = place.country.toUpperCase()
        if (!countries.has(code)) countries.set(code, new Set())
        countries.get(code)!.add(r.id)
      }
      const k = placeKey(place, lat, lon)
      let entry = places.get(k)
      if (!entry) places.set(k, (entry = { place, lat: 0, lon: 0, n: 0, tracks: new Set() }))
      // the pin sits at the average of the positions seen there
      entry.lat += lat
      entry.lon += lon
      entry.n++
      entry.tracks.add(r.id)
    }
    if (r.geometry && r.geometry.coordinates.length >= 2) lines.push(r.geometry.coordinates)
  }

  return {
    totals: { tracks: rows.length, distance, underwaySeconds: underway, days: allDays.size, engine: sumEngine(rows.map(engineDto)) },
    records: {
      topSpeed: record(rows, (r) => r.max_sog),
      strongestWind: record(rows, (r) => r.tws_max),
      strongestGust: record(rows, (r) => r.tws_gust),
      longestDistance: (() => {
        const r = best(rows, (x) => x.distance_m)
        return r ? trackOf(r) : null
      })(),
    },
    countries: [...countries]
      .map(([code, ids]) => ({ code, tracks: ids.size }))
      .sort((a, b) => b.tracks - a.tracks || a.code.localeCompare(b.code)),
    places: [...places.values()]
      .map((e) => ({
        name: e.place?.name ?? null,
        country: e.place?.country?.toUpperCase() ?? null,
        latitude: e.lat / e.n,
        longitude: e.lon / e.n,
        tracks: e.tracks.size,
      }))
      .sort((a, b) => b.tracks - a.tracks),
    // oldest first: a year's months, or the years
    periods: [...periods.values()]
      .map(({ daySet, ...p }) => ({ ...p, days: daySet.size }))
      .sort((a, b) => a.year - b.year || (a.month ?? 0) - (b.month ?? 0)),
    lines: lines.length ? { type: 'MultiLineString', coordinates: lines } : null,
  }
}
