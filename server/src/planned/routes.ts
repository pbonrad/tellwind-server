import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from '../db.ts'
import { HttpError } from '../errors.ts'
import { placeAt, type Geocoder, type Place } from '../tracks/geocode.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { DEFAULT_TRACK_PARAMS, HOME_RADIUS } from '../tracks/params.ts'
import { endDestinationOf } from './destination.ts'
import type { ParsedRoute } from './parse.ts'

/**
 * Planned routes (release 0.15): lines without times, imported from planning tools or saved from a track.
 * The owner and crew may do everything with them.
 */
const ID = /^\d{1,18}$/

interface RouteEnd {
  position: { latitude: number; longitude: number }
  place: Place | null
  placeEdited: boolean
  home: boolean
}

export interface PlannedRouteDto {
  id: string
  /** The route's own name in its file, or typed by a user. */
  name: string | null
  /** The app that made it, e.g. "Navionics Boating App"; "Tellwind" for one saved from a track. */
  creator: string | null
  source: 'file' | 'track'
  fileName: string | null
  distance: number
  start: RouteEnd
  end: RouteEnd
  pointCount: number
  geometry: { type: 'LineString'; coordinates: number[][] }
  createdAt: string
  updatedAt: string
}

/** added: new; updated: a newer version of a known route (same creator and time); unchanged: the line is stored already. */
export type SaveOutcome = 'added' | 'updated' | 'unchanged'

export interface RoutePreviewDto {
  name: string | null
  creator: string | null
  outcome: SaveOutcome
  distance: number
  start: Pick<RouteEnd, 'position' | 'place'>
  end: Pick<RouteEnd, 'position' | 'place'>
  pointCount: number
  geometry: { type: 'LineString'; coordinates: number[][] }
}

type Queryable = Pick<PoolClient, 'query'>

const select = (geometry: 'full' | 'simplified') => `
  SELECT r.id::text, r.name, r.creator, r.source, r.file_name, r.distance_m, r.point_count, r.created_at, r.updated_at,
         r.start_place, r.start_place_edited, r.end_place, r.end_place_edited,
         ST_Y(r.start_position::geometry) AS slat, ST_X(r.start_position::geometry) AS slon,
         ST_Y(r.end_position::geometry) AS elat, ST_X(r.end_position::geometry) AS elon,
         COALESCE(ST_DWithin(r.start_position, b.home_position, ${HOME_RADIUS}), false) AS shome,
         COALESCE(ST_DWithin(r.end_position, b.home_position, ${HOME_RADIUS}), false) AS ehome,
         ${
           geometry === 'full'
             ? 'ST_AsGeoJSON(r.geom::geometry, 7)::json'
             : 'ST_AsGeoJSON(COALESCE(ST_Simplify(r.geom::geometry, 0.0005, true), r.geom::geometry), 6)::json'
         } AS geometry
    FROM planned_routes r JOIN boats b ON b.id = r.boat_id`

interface RouteRow {
  id: string
  name: string | null
  creator: string | null
  source: 'file' | 'track'
  file_name: string | null
  distance_m: number
  point_count: number
  created_at: Date
  updated_at: Date
  start_place: Place | null
  start_place_edited: boolean
  end_place: Place | null
  end_place_edited: boolean
  slat: number
  slon: number
  elat: number
  elon: number
  shome: boolean
  ehome: boolean
  geometry: PlannedRouteDto['geometry']
}

const dto = (r: RouteRow): PlannedRouteDto => ({
  id: r.id,
  name: r.name,
  creator: r.creator,
  source: r.source,
  fileName: r.file_name,
  distance: r.distance_m,
  start: { position: { latitude: r.slat, longitude: r.slon }, place: r.start_place, placeEdited: r.start_place_edited, home: r.shome },
  end: { position: { latitude: r.elat, longitude: r.elon }, place: r.end_place, placeEdited: r.end_place_edited, home: r.ehome },
  pointCount: r.point_count,
  geometry: r.geometry,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

/** Every route of the boat, the one added last first; simplified lines. */
export async function listRoutes(pool: Pool, boatId: string): Promise<PlannedRouteDto[]> {
  const { rows } = await pool.query<RouteRow>(`${select('simplified')} WHERE r.boat_id = $1 ORDER BY r.created_at DESC, r.id DESC`, [boatId])
  return rows.map(dto)
}

export async function getRoute(pool: Pool, boatId: string, routeId: string): Promise<PlannedRouteDto | undefined> {
  if (!ID.test(routeId)) return undefined
  const { rows } = await pool.query<RouteRow>(`${select('full')} WHERE r.boat_id = $1 AND r.id = $2`, [boatId, routeId])
  return rows[0] && dto(rows[0])
}

/** The same line (to about 0.1 m) has the same hash. */
const hashOf = (coordinates: number[][]) =>
  createHash('sha256').update(coordinates.map(([x, y]) => `${x!.toFixed(6)},${y!.toFixed(6)}`).join(' ')).digest('hex')

const keyOf = ([lon, lat]: number[]) => `${lat!.toFixed(2)},${lon!.toFixed(2)}`

/** Measured like the stored routes, so the preview shows the same distance. */
async function lengthsOf(pool: Pool, routes: ParsedRoute[]): Promise<number[]> {
  const { rows } = await pool.query<{ m: number }>(
    `SELECT ST_Length(ST_SetSRID(ST_GeomFromGeoJSON(line), 4326)::geography) AS m FROM unnest($1::text[]) WITH ORDINALITY AS l(line, n) ORDER BY n`,
    [routes.map((r) => JSON.stringify({ type: 'LineString', coordinates: r.coordinates }))],
  )
  return rows.map((r) => r.m)
}

/** The route this one is already stored as: the same line, else an earlier version of it. */
async function findStored(db: Queryable, boatId: string, hash: string, externalKey: string | null): Promise<{ id: string; outcome: SaveOutcome } | undefined> {
  const { rows } = await db.query<{ id: string; same: boolean }>(
    `SELECT id::text, geom_hash = $2 AS same FROM planned_routes
      WHERE boat_id = $1 AND (geom_hash = $2 OR external_key = $3) ORDER BY (geom_hash = $2) DESC LIMIT 1`,
    [boatId, hash, externalKey],
  )
  return rows[0] && { id: rows[0].id, outcome: rows[0].same ? 'unchanged' : 'updated' }
}

/** Files with more routes get their place names from the worker: one lookup after the other would take too long. */
const LOOK_UP_NOW = 5

type Ends = { start: Place | null; end: Place | null }

async function lookUpEnds(pool: Pool, geocoder: Geocoder | undefined, boatId: string, routes: ParsedRoute[]): Promise<Ends[]> {
  const out: Ends[] = []
  for (const r of routes) {
    if (routes.length > LOOK_UP_NOW) {
      out.push({ start: null, end: null })
      continue
    }
    const at = ([lon, lat]: number[]) => placeAt(pool, geocoder, boatId, lat!, lon!, HOME_RADIUS)
    out.push({ start: await at(r.coordinates[0]!), end: await at(r.coordinates[r.coordinates.length - 1]!) })
  }
  return out
}

/** What saving these routes would do, without storing anything. */
export async function previewRoutes(pool: Pool, boatId: string, routes: ParsedRoute[], geocoder?: Geocoder): Promise<RoutePreviewDto[]> {
  const ends = await lookUpEnds(pool, geocoder, boatId, routes)
  const lengths = await lengthsOf(pool, routes)
  const out: RoutePreviewDto[] = []
  for (const [i, r] of routes.entries()) {
    const end = ([lon, lat]: number[], place: Place | null) => ({ position: { latitude: lat!, longitude: lon! }, place })
    out.push({
      name: r.name,
      creator: r.creator,
      outcome: (await findStored(pool, boatId, hashOf(r.coordinates), r.externalKey))?.outcome ?? 'added',
      distance: lengths[i]!,
      start: end(r.coordinates[0]!, ends[i]!.start),
      end: end(r.coordinates[r.coordinates.length - 1]!, ends[i]!.end),
      pointCount: r.coordinates.length,
      geometry: { type: 'LineString', coordinates: r.coordinates },
    })
  }
  return out
}

const LINE = `WITH l AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) AS g)`

/**
 * Stores routes read from a file, all or none. A line already there is left alone; a newer version of a known
 * route (same creator and time) replaces its line, while names typed by a user stay. Place names that are
 * not known yet are filled in by the worker (geocodePending).
 */
export async function saveRoutes(
  pool: Pool,
  boatId: string,
  routes: ParsedRoute[],
  opts: { fileName?: string | undefined; geocoder?: Geocoder | undefined } = {},
): Promise<Array<{ outcome: SaveOutcome; route: PlannedRouteDto }>> {
  const ends = await lookUpEnds(pool, opts.geocoder, boatId, routes)
  const saved = await withTrackLock(pool, boatId, async (client) => {
    const done: Array<{ id: string; outcome: SaveOutcome }> = []
    for (const [i, r] of routes.entries()) {
      const hash = hashOf(r.coordinates)
      const stored = await findStored(client, boatId, hash, r.externalKey)
      if (stored?.outcome === 'unchanged') {
        done.push(stored)
        continue
      }
      const { start, end } = ends[i]!
      const line = JSON.stringify({ type: 'LineString', coordinates: r.coordinates })
      // a key only with a place: without one the worker looks the position up
      const json = (p: Place | null) => (p ? JSON.stringify(p) : null)
      const places = [json(start), start ? keyOf(r.coordinates[0]!) : null, json(end), end ? keyOf(r.coordinates[r.coordinates.length - 1]!) : null]
      if (stored) {
        await client.query(
          `${LINE}
           UPDATE planned_routes SET geom = l.g::geography, point_count = ST_NPoints(l.g), distance_m = ST_Length(l.g::geography),
                  start_position = ST_StartPoint(l.g)::geography, end_position = ST_EndPoint(l.g)::geography,
                  geom_hash = $3, file_name = $4, name = CASE WHEN name_edited THEN name ELSE $5 END,
                  start_place = CASE WHEN start_place_edited THEN start_place ELSE $6::jsonb END,
                  start_place_key = CASE WHEN start_place_edited THEN start_place_key ELSE $7 END,
                  end_place = CASE WHEN end_place_edited THEN end_place ELSE $8::jsonb END,
                  end_place_key = CASE WHEN end_place_edited THEN end_place_key ELSE $9 END,
                  updated_at = now()
             FROM l WHERE planned_routes.id = $1`,
          [stored.id, line, hash, opts.fileName ?? null, r.name, ...places],
        )
        done.push(stored)
      } else {
        const { rows } = await client.query<{ id: string }>(
          `${LINE}
           INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, geom_hash, file_name, name,
                                       start_place, start_place_key, end_place, end_place_key, creator, external_key, source)
           SELECT $1, g::geography, ST_NPoints(g), ST_Length(g::geography), ST_StartPoint(g)::geography, ST_EndPoint(g)::geography, $3, $4, $5,
                  $6::jsonb, $7, $8::jsonb, $9, $10, $11, 'file' FROM l
           RETURNING id::text`,
          [boatId, line, hash, opts.fileName ?? null, r.name, ...places, r.creator, r.externalKey],
        )
        done.push({ id: rows[0]!.id, outcome: 'added' })
      }
    }
    return done
  })
  const { rows } = await pool.query<RouteRow>(`${select('simplified')} WHERE r.boat_id = $1 AND r.id = ANY($2::bigint[])`, [boatId, saved.map((s) => s.id)])
  const byId = new Map(rows.map((r) => [r.id, dto(r)]))
  return saved.flatMap((s) => (byId.has(s.id) ? [{ outcome: s.outcome, route: byId.get(s.id)! }] : []))
}

/** Saves a finished track as a route (simplified to about 10 m), with the track's place names. Undefined: no such track. */
export async function routeFromTrack(
  pool: Pool,
  boatId: string,
  trackId: string,
  now = new Date(),
): Promise<{ outcome: SaveOutcome; route: PlannedRouteDto } | undefined> {
  if (!ID.test(trackId)) return undefined
  const saved = await withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<{ ended: boolean; line: { coordinates: number[][] } }>(
      `SELECT (ended OR end_ts < $3) AS ended, ST_AsGeoJSON(COALESCE(ST_Simplify(geom::geometry, 0.0001, true), geom::geometry), 6)::json AS line
         FROM tracks WHERE boat_id = $1 AND id = $2`,
      [boatId, trackId, new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)],
    )
    const track = rows[0]
    if (!track) return undefined
    if (!track.ended) throw new HttpError(409, 'conflict', 'The track is still under way; save it as a route once it has ended')
    const hash = hashOf(track.line.coordinates)
    const stored = await findStored(client, boatId, hash, null)
    if (stored) return stored
    const inserted = await client.query<{ id: string }>(
      `${LINE}
       INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, geom_hash,
                                   start_place, start_place_key, start_place_edited, end_place, end_place_key, end_place_edited, creator, source)
       SELECT $1, g::geography, ST_NPoints(g), ST_Length(g::geography), ST_StartPoint(g)::geography, ST_EndPoint(g)::geography, $3,
              t.start_place, t.start_place_key, t.start_place_edited, t.end_place, t.end_place_key, t.end_place_edited, 'Tellwind', 'track'
         FROM l, tracks t WHERE t.id = $4
       RETURNING id::text`,
      [boatId, JSON.stringify({ type: 'LineString', coordinates: track.line.coordinates }), hash, trackId],
    )
    return { id: inserted.rows[0]!.id, outcome: 'added' as const }
  })
  const route = saved && (await getRoute(pool, boatId, saved.id))
  return route && { outcome: saved.outcome, route }
}

export interface RouteUpdate {
  /** Trimmed; empty or null removes it. */
  name?: string | null
  /** A place sets the name (kept from now on); null returns to automatic reverse geocoding. */
  startPlace?: Place | null
  endPlace?: Place | null
}

/** Returns false if the boat has no such route. */
export async function updateRoute(pool: Pool, boatId: string, routeId: string, update: RouteUpdate): Promise<boolean> {
  if (!ID.test(routeId)) return false
  const sets: string[] = []
  const params: unknown[] = [boatId, routeId]
  if (update.name !== undefined) {
    params.push(update.name?.trim() || null)
    sets.push(`name = $${params.length}, name_edited = true`)
  }
  for (const side of ['start', 'end'] as const) {
    const value = update[`${side}Place`]
    if (value === undefined) continue
    if (value === null) sets.push(`${side}_place = NULL, ${side}_place_key = NULL, ${side}_place_edited = false`)
    else {
      params.push(JSON.stringify(value))
      sets.push(`${side}_place = $${params.length}, ${side}_place_edited = true`)
    }
  }
  if (!sets.length) throw new HttpError(400, 'bad_request', 'name, startPlace and/or endPlace required')
  const { rowCount } = await pool.query(`UPDATE planned_routes SET ${sets.join(', ')}, updated_at = now() WHERE boat_id = $1 AND id = $2`, params)
  return (rowCount ?? 0) > 0
}

/** Also ends the destination it may be. Returns false if the boat has no such route. */
export async function deleteRoute(pool: Pool, boatId: string, routeId: string): Promise<boolean> {
  if (!ID.test(routeId)) return false
  return withTrackLock(pool, boatId, async (client) => {
    await endDestinationOf(client, boatId, routeId)
    const { rowCount } = await client.query('DELETE FROM planned_routes WHERE boat_id = $1 AND id = $2', [boatId, routeId])
    return (rowCount ?? 0) > 0
  })
}
