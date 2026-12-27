import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { engineDto, engineJoin, listTracksWithin, type EngineSplitDto, type TrackDto } from '../api/queries.ts'
import type { Place } from '../tracks/geocode.ts'
import type { BoatSize } from '../seamap/on-the-way.ts'
import { legsOf, planOf, type TripLegDto, type TripPlanDto } from './legs.ts'

export type TripState = 'planned' | 'current' | 'past'

export interface TripSummaryDto {
  trackCount: number
  distance: number
  underwaySeconds: number
  /** Sailed and motored over the tracks that have a split (engine detection); null when none has. */
  engine: EngineSplitDto | null
}

export interface TripDto {
  id: string
  title: string
  description: string
  start: string
  end: string
  state: TripState
  summary: TripSummaryDto
  startPlace: Place | null
  endPlace: Place | null
  shared: boolean
  geometry: { type: 'MultiLineString'; coordinates: number[][][] } | null
  /** Countries its tracks started or ended in (ISO codes, upper case), in the order first reached. */
  countries: string[]
  /** The planned routes it is made of (trips/legs.ts); null without any. */
  plan: TripPlanDto | null
}

export interface TripRow {
  id: string
  boat_id: string
  title: string
  description: string
  start_ts: Date
  end_ts: Date
}

const ID = /^\d{1,18}$/

export function tripState(start: Date, end: Date, now = new Date()): TripState {
  if (now < start) return 'planned'
  if (now > end) return 'past'
  return 'current'
}

/** A trip's tracks are those lying entirely within [start, end]. */
const SELECT = `
  SELECT tr.id::text, tr.boat_id::text, tr.title, tr.description, tr.start_ts, tr.end_ts,
         agg.n, agg.distance, agg.underway, agg.geometry, fp.start_place, lp.end_place, cs.countries,
         en.motor_s, en.motor_m, en.sail_s, en.sail_m,
         EXISTS (SELECT 1 FROM share_links s WHERE s.trip_id = tr.id AND (s.expires_at IS NULL OR s.expires_at > now())) AS shared
    FROM trips tr
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS n, COALESCE(sum(t.distance_m), 0) AS distance,
             COALESCE(sum(extract(epoch FROM t.end_ts - t.start_ts)), 0)::float8 AS underway,
             ST_AsGeoJSON(ST_Multi(ST_Collect(COALESCE(ST_Simplify(t.geom::geometry, 0.0005, true), t.geom::geometry) ORDER BY t.start_ts)), 6)::json AS geometry
        FROM tracks t WHERE t.boat_id = tr.boat_id AND t.start_ts >= tr.start_ts AND t.end_ts <= tr.end_ts
    ) agg ON true
    LEFT JOIN LATERAL (
      SELECT t.start_place FROM tracks t
       WHERE t.boat_id = tr.boat_id AND t.start_ts >= tr.start_ts AND t.end_ts <= tr.end_ts ORDER BY t.start_ts LIMIT 1
    ) fp ON true
    LEFT JOIN LATERAL (
      SELECT t.end_place FROM tracks t
       WHERE t.boat_id = tr.boat_id AND t.start_ts >= tr.start_ts AND t.end_ts <= tr.end_ts ORDER BY t.start_ts DESC LIMIT 1
    ) lp ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(array_agg(c.code ORDER BY c.first_ts), '{}') AS countries FROM (
        SELECT upper(v.place->>'country') AS code, min(v.ts) AS first_ts
          FROM tracks t CROSS JOIN LATERAL (VALUES (t.start_place, t.start_ts), (t.end_place, t.end_ts)) v(place, ts)
         WHERE t.boat_id = tr.boat_id AND t.start_ts >= tr.start_ts AND t.end_ts <= tr.end_ts
           AND coalesce(v.place->>'country', '') <> ''
         GROUP BY 1
      ) c
    ) cs ON true
    LEFT JOIN LATERAL (
      SELECT sum(e.motor_s) AS motor_s, sum(e.motor_m) AS motor_m, sum(e.sail_s) AS sail_s, sum(e.sail_m) AS sail_m
        FROM tracks t ${engineJoin('t')}
       WHERE t.boat_id = tr.boat_id AND t.start_ts >= tr.start_ts AND t.end_ts <= tr.end_ts
    ) en ON true`

interface Row extends TripRow {
  n: number
  distance: number
  underway: number
  geometry: TripDto['geometry']
  start_place: Place | null
  end_place: Place | null
  shared: boolean
  countries: string[]
  motor_s: number | null
  motor_m: number | null
  sail_s: number | null
  sail_m: number | null
}

function dto(r: Row, now: Date, legs: TripLegDto[] | undefined): TripDto {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    start: r.start_ts.toISOString(),
    end: r.end_ts.toISOString(),
    state: tripState(r.start_ts, r.end_ts, now),
    summary: { trackCount: r.n, distance: r.distance, underwaySeconds: r.underway, engine: engineDto(r) },
    startPlace: r.start_place ?? null,
    endPlace: r.end_place ?? null,
    shared: r.shared,
    geometry: r.n > 0 ? r.geometry : null,
    countries: r.countries,
    plan: planOf(legs),
  }
}

export async function listTrips(pool: Pool, boatId: string, now = new Date()): Promise<TripDto[]> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE tr.boat_id = $1 ORDER BY tr.start_ts DESC`, [boatId])
  const legs = await legsOf(pool, boatId, rows, now)
  return rows.map((r) => dto(r, now, legs.get(r.id)))
}

export async function getTripRow(pool: Pool, boatId: string, tripId: string): Promise<TripRow | undefined> {
  if (!ID.test(tripId)) return undefined
  const { rows } = await pool.query<TripRow>(
    'SELECT id::text, boat_id::text, title, description, start_ts, end_ts FROM trips WHERE boat_id = $1 AND id = $2',
    [boatId, tripId],
  )
  return rows[0]
}

/**
 * Trip with its tracks (full geometry). No weather: a season-long trip has thousands of
 * observations and the trip page shows none (each track's page has its own).
 */
export async function getTrip(
  pool: Pool,
  boatId: string,
  tripId: string,
  now = new Date(),
  boat?: BoatSize,
): Promise<(TripDto & { tracks: TrackDto[]; legs: TripLegDto[] }) | undefined> {
  if (!ID.test(tripId)) return undefined
  const { rows } = await pool.query<Row>(`${SELECT} WHERE tr.boat_id = $1 AND tr.id = $2`, [boatId, tripId])
  const r = rows[0]
  if (!r) return undefined
  const [tracks, plans] = await Promise.all([listTracksWithin(pool, boatId, r.start_ts, r.end_ts, 'full', now), legsOf(pool, boatId, [r], now, boat)])
  const legs = plans.get(r.id)
  return { ...dto(r, now, legs), tracks, legs: legs ?? [] }
}

export interface TripInput {
  title: string
  description?: string
  start: string
  end: string
}

function checkWindow(start: Date, end: Date): void {
  if (!(end > start)) throw new HttpError(400, 'bad_request', 'end must be after start')
}

export async function createTrip(pool: Pool, boatId: string, input: TripInput): Promise<string> {
  const start = new Date(input.start)
  const end = new Date(input.end)
  checkWindow(start, end)
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO trips (boat_id, title, description, start_ts, end_ts) VALUES ($1, $2, $3, $4, $5) RETURNING id::text',
    [boatId, input.title, input.description ?? '', start, end],
  )
  return rows[0]!.id
}

/** Returns false if the boat has no such trip. */
export async function updateTrip(pool: Pool, boatId: string, tripId: string, input: Partial<TripInput>): Promise<boolean> {
  const trip = await getTripRow(pool, boatId, tripId)
  if (!trip) return false
  const start = input.start ? new Date(input.start) : trip.start_ts
  const end = input.end ? new Date(input.end) : trip.end_ts
  checkWindow(start, end)
  await pool.query(
    `UPDATE trips SET title = $3, description = $4, start_ts = $5, end_ts = $6, updated_at = now()
      WHERE boat_id = $1 AND id = $2`,
    [boatId, tripId, input.title ?? trip.title, input.description ?? trip.description, start, end],
  )
  return true
}

export async function deleteTrip(pool: Pool, boatId: string, tripId: string): Promise<boolean> {
  if (!ID.test(tripId)) return false
  const { rowCount } = await pool.query('DELETE FROM trips WHERE boat_id = $1 AND id = $2', [boatId, tripId])
  return (rowCount ?? 0) > 0
}
