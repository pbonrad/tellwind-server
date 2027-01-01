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
  /** The app that made it, e.g. "Navionics Boating App"; "Tellwind" for one saved from a track. */
  creator: string | null
  source: 'file' | 'track' | 'signalk' | 'drawn'
  /** Stored in the boat's Signal K by another plugin: deleting the route deletes it there too (0.26). */
  onBoard: boolean
  /** Its line can be changed here (`changeLine`); not while another plugin on board holds it: the boat would send the old line again. */
  lineEditable: boolean
  distance: number
  start: RouteEnd
  end: RouteEnd
  pointCount: number
  geometry: { type: 'LineString'; coordinates: number[][] }
  /** The points a suggested route has to pass, in order ([lon, lat]); left out: none. */
  through?: number[][]
  /** Made by changing the destination under way: it goes by itself once it is none any more (sail-to.ts); left out: it stays. */
  temporary?: true
  createdAt: string
  updatedAt: string
}

/** added: new; updated: a newer version of a known route (same creator and time); unchanged: the line is stored already. */
export type SaveOutcome = 'added' | 'updated' | 'unchanged'

export interface RoutePreviewDto {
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
  SELECT r.id::text, r.creator, r.source, r.signalk_provider IS NOT NULL AS on_board, r.distance_m, r.point_count, r.created_at, r.updated_at, r.through, r.temporary,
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
  creator: string | null
  source: 'file' | 'track' | 'signalk' | 'drawn'
  on_board: boolean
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
  through: number[][] | null
  temporary: boolean
}

const dto = (r: RouteRow): PlannedRouteDto => ({
  id: r.id,
  creator: r.creator,
  source: r.source,
  onBoard: r.on_board,
  lineEditable: !r.on_board,
  distance: r.distance_m,
  start: { position: { latitude: r.slat, longitude: r.slon }, place: r.start_place, placeEdited: r.start_place_edited, home: r.shome },
  end: { position: { latitude: r.elat, longitude: r.elon }, place: r.end_place, placeEdited: r.end_place_edited, home: r.ehome },
  pointCount: r.point_count,
  geometry: r.geometry,
  ...(r.through ? { through: r.through } : {}),
  ...(r.temporary ? { temporary: true as const } : {}),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

/** Every route of the boat but the temporary ones, the one added last first; simplified lines. */
export async function listRoutes(pool: Pool, boatId: string, line: 'simplified' | 'full' = 'simplified'): Promise<PlannedRouteDto[]> {
  const { rows } = await pool.query<RouteRow>(`${select(line)} WHERE r.boat_id = $1 AND NOT r.temporary ORDER BY r.created_at DESC, r.id DESC`, [boatId])
  return rows.map(dto)
}

export async function getRoute(pool: Pool, boatId: string, routeId: string): Promise<PlannedRouteDto | undefined> {
  if (!ID.test(routeId)) return undefined
  const { rows } = await pool.query<RouteRow>(`${select('full')} WHERE r.boat_id = $1 AND r.id = $2`, [boatId, routeId])
  return rows[0] && dto(rows[0])
}

/** To about 0.1 m. */
const exactly = ([x, y]: number[]) => `${x!.toFixed(6)},${y!.toFixed(6)}`

/** The same line (to about 0.1 m) has the same hash. */
const hashOf = (coordinates: number[][]) => createHash('sha256').update(coordinates.map(exactly).join(' ')).digest('hex')

/** The points to pass that lie on the line between its ends, in its order, as stored; null: none. */
function throughJson(coordinates: number[][], through: number[][] = []): string | null {
  const wanted = new Set(through.map(exactly))
  const kept = coordinates.slice(1, -1).filter((p) => wanted.delete(exactly(p)))
  return kept.length ? JSON.stringify(kept) : null
}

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
async function findStored(db: Queryable, boatId: string, hash: string, externalKey: string | null, signalkId: string | null = null): Promise<{ id: string; outcome: SaveOutcome } | undefined> {
  const { rows } = await db.query<{ id: string; same: boolean }>(
    `SELECT id::text, geom_hash = $2 AS same FROM planned_routes
      WHERE boat_id = $1 AND (geom_hash = $2 OR external_key = $3 OR signalk_id = $4) ORDER BY (geom_hash = $2) DESC LIMIT 1`,
    [boatId, hash, externalKey, signalkId],
  )
  return rows[0] && { id: rows[0].id, outcome: rows[0].same ? 'unchanged' : 'updated' }
}

/** A temporary route somebody wants after all: imported, drawn or saved again, changed, or part of a trip. */
const keep = (db: Queryable, routeId: string) => db.query('UPDATE planned_routes SET temporary = false WHERE id = $1 AND temporary', [routeId])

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

/** A route as the boat's Signal K knows it (0.26); provider null = given to Tellwind's own provider on board. */
export interface SignalKRoute {
  id: string
  provider: string | null
}

/** Tellwind's own route that another provider on board has too: one route from now on, the one stored on board. */
async function linkOnBoard(db: Queryable, boatId: string, routeId: string, on: SignalKRoute): Promise<void> {
  await db.query(
    `UPDATE planned_routes SET signalk_id = $3, signalk_provider = $4 WHERE boat_id = $1 AND id = $2 AND signalk_provider IS NULL
        AND NOT EXISTS (SELECT 1 FROM planned_routes WHERE boat_id = $1 AND signalk_id = $3 AND id <> $2)`,
    [boatId, routeId, on.id, on.provider],
  )
}

const LINE = `WITH l AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) AS g)`

const lineJson = (coordinates: number[][]) => JSON.stringify({ type: 'LineString', coordinates })

/** Start and end place, each with its key; a key only with a place: without one the worker looks the position up. */
function placeParams(coordinates: number[][], { start, end }: Ends): Array<string | null> {
  const json = (p: Place | null) => (p ? JSON.stringify(p) : null)
  return [json(start), start ? keyOf(coordinates[0]!) : null, json(end), end ? keyOf(coordinates[coordinates.length - 1]!) : null]
}

/** A route's new line and all that follows from it. Place names typed by a user stay; the points to pass go with the old line. */
async function replaceLine(db: Queryable, routeId: string, coordinates: number[][], hash: string, ends: Ends, through?: number[][]): Promise<void> {
  await db.query(
    `${LINE}
     UPDATE planned_routes SET geom = l.g::geography, point_count = ST_NPoints(l.g), distance_m = ST_Length(l.g::geography),
            start_position = ST_StartPoint(l.g)::geography, end_position = ST_EndPoint(l.g)::geography,
            geom_hash = $3, features_checked_at = NULL, through = $8::jsonb,
            start_place = CASE WHEN start_place_edited THEN start_place ELSE $4::jsonb END,
            start_place_key = CASE WHEN start_place_edited THEN start_place_key ELSE $5 END,
            end_place = CASE WHEN end_place_edited THEN end_place ELSE $6::jsonb END,
            end_place_key = CASE WHEN end_place_edited THEN end_place_key ELSE $7 END,
            updated_at = now()
       FROM l WHERE planned_routes.id = $1`,
    [routeId, lineJson(coordinates), hash, ...placeParams(coordinates, ends), throughJson(coordinates, through)],
  )
}

/**
 * Stores routes read from a file, all or none. A line already there is left alone; a newer version of a known
 * route (same creator and time) replaces its line, while place names typed by a user stay. Place names that are
 * not known yet are filled in by the worker (geocodePending), and so are bridges and locks along a new or changed line
 * (seamap/features.ts: `features_checked_at` NULL).
 */
export async function saveRoutes(
  pool: Pool,
  boatId: string,
  routes: ParsedRoute[],
  opts: { geocoder?: Geocoder | undefined; signalk?: SignalKRoute } = {},
): Promise<Array<{ outcome: SaveOutcome; route: PlannedRouteDto }>> {
  const ends = await lookUpEnds(pool, opts.geocoder, boatId, routes)
  const saved = await withTrackLock(pool, boatId, async (client) => {
    const done: Array<{ id: string; outcome: SaveOutcome }> = []
    for (const [i, r] of routes.entries()) {
      const hash = hashOf(r.coordinates)
      const stored = await findStored(client, boatId, hash, r.externalKey, opts.signalk?.id)
      // the boat sends back what it was given: that alone keeps nothing
      if (stored && (!opts.signalk || stored.outcome === 'updated')) await keep(client, stored.id)
      if (stored?.outcome === 'unchanged') {
        if (opts.signalk?.provider) await linkOnBoard(client, boatId, stored.id, opts.signalk)
        done.push(stored)
        continue
      }
      if (stored) {
        await replaceLine(client, stored.id, r.coordinates, hash, ends[i]!)
        done.push(stored)
      } else {
        const { rows } = await client.query<{ id: string }>(
          `${LINE}
           INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, geom_hash,
                                       start_place, start_place_key, end_place, end_place_key, creator, external_key, source, signalk_id, signalk_provider)
           SELECT $1, g::geography, ST_NPoints(g), ST_Length(g::geography), ST_StartPoint(g)::geography, ST_EndPoint(g)::geography, $3,
                  $4::jsonb, $5, $6::jsonb, $7, $8, $9, $10, coalesce($11::uuid, gen_random_uuid()), $12 FROM l
           RETURNING id::text`,
          [boatId, lineJson(r.coordinates), hash, ...placeParams(r.coordinates, ends[i]!), r.creator, r.externalKey, opts.signalk ? 'signalk' : 'file', opts.signalk?.id ?? null, opts.signalk?.provider ?? null],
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
    if (stored) {
      await keep(client, stored.id)
      return stored
    }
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

const drawn = (coordinates: ParsedRoute['coordinates']): ParsedRoute => ({ creator: 'Tellwind', externalKey: null, coordinates })

/** Which ends of route $1 lie within `HOME_RADIUS` of the new line's ends ($2, $3 / $4, $5: lon, lat): a name typed for them still fits. */
const ENDS_KEPT = `SELECT start_place, end_place,
    start_place_edited AND ST_DWithin(start_position, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, ${HOME_RADIUS}) AS start_kept,
    end_place_edited AND ST_DWithin(end_position, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, ${HOME_RADIUS}) AS end_kept
  FROM planned_routes WHERE id = $1`
const endParams = (c: number[][]) => [...c[0]!, ...c[c.length - 1]!]

/** The names of a drawn line's ends, looked up before the transaction that stores it. */
export const endsOfDrawn = async (pool: Pool, geocoder: Geocoder | undefined, boatId: string, coordinates: ParsedRoute['coordinates']): Promise<Ends> =>
  (await lookUpEnds(pool, geocoder, boatId, [drawn(coordinates)]))[0]!

/** Within a transaction; `temporary`: only a new route is, one with this line stays what it is. Without it that one is wanted and kept. */
export async function storeDrawn(
  client: PoolClient,
  boatId: string,
  coordinates: ParsedRoute['coordinates'],
  ends: Ends,
  { copyOf, through, temporary = false }: { copyOf?: string | undefined; through?: number[][] | undefined; temporary?: boolean },
): Promise<{ id: string; outcome: SaveOutcome }> {
  const hash = hashOf(coordinates)
  const stored = await findStored(client, boatId, hash, null)
  if (stored) {
    if (!temporary) await keep(client, stored.id)
    return stored
  }
  const old = copyOf === undefined ? undefined : (await client.query<EndsKept>(ENDS_KEPT, [copyOf, ...endParams(coordinates)])).rows[0]
  const places: Ends = { start: old?.start_kept ? old.start_place : ends.start, end: old?.end_kept ? old.end_place : ends.end }
  const { rows } = await client.query<{ id: string }>(
    `${LINE}
     INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, geom_hash,
                                 start_place, start_place_key, end_place, end_place_key, start_place_edited, end_place_edited, creator, source, through, temporary)
     SELECT $1, g::geography, ST_NPoints(g), ST_Length(g::geography), ST_StartPoint(g)::geography, ST_EndPoint(g)::geography, $3,
            $4::jsonb, $5, $6::jsonb, $7, $8, $9, 'Tellwind', 'drawn', $10::jsonb, $11 FROM l
     RETURNING id::text`,
    [boatId, lineJson(coordinates), hash, ...placeParams(coordinates, places), old?.start_kept ?? false, old?.end_kept ?? false, throughJson(coordinates, through), temporary],
  )
  return { id: rows[0]!.id, outcome: 'added' }
}

/**
 * Stores a route drawn on the map; the same line as a stored route is that route (`unchanged`). `copyOf`: drawn from
 * this route of the boat ("Save as new route"), whose typed names stay with ends that have not moved.
 */
export async function drawRoute(
  pool: Pool,
  boatId: string,
  coordinates: ParsedRoute['coordinates'],
  opts: { geocoder?: Geocoder | undefined; copyOf?: string | undefined; through?: number[][] | undefined } = {},
): Promise<{ outcome: SaveOutcome; route: PlannedRouteDto }> {
  const { copyOf } = opts
  if (copyOf !== undefined && !(await getRoute(pool, boatId, copyOf))) throw new HttpError(404, 'not_found', 'Unknown route')
  const ends = await endsOfDrawn(pool, opts.geocoder, boatId, coordinates)
  const saved = await withTrackLock(pool, boatId, (client) => storeDrawn(client, boatId, coordinates, ends, opts))
  const route = await getRoute(pool, boatId, saved.id)
  if (!route) throw new HttpError(404, 'not_found', 'Unknown route') // deleted in the same moment
  return { outcome: saved.outcome, route }
}

interface EndsKept {
  start_place: Place | null
  end_place: Place | null
  start_kept: boolean
  end_kept: boolean
}

/**
 * A route's line changed on the map. `updatedAt`: the version it was drawn from; 409 `changed` when the route is another
 * one meanwhile (another device, the boat). From now on no newer file updates it (`external_key`): importing the old
 * file again must not undo the change. A typed name goes when its end moved away. False: no such route.
 */
export async function changeLine(
  pool: Pool,
  boatId: string,
  routeId: string,
  coordinates: ParsedRoute['coordinates'],
  updatedAt: string,
  opts: { geocoder?: Geocoder | undefined; through?: number[][] | undefined } = {},
): Promise<boolean> {
  const before = await getRoute(pool, boatId, routeId)
  if (!before) return false
  const [ends] = await lookUpEnds(pool, opts.geocoder, boatId, [drawn(coordinates)])
  const hash = hashOf(coordinates)
  return withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<{ on_board: boolean; updated_at: Date; geom_hash: string }>(
      'SELECT signalk_provider IS NOT NULL AS on_board, updated_at, geom_hash FROM planned_routes WHERE boat_id = $1 AND id = $2 FOR UPDATE',
      [boatId, routeId],
    )
    const route = rows[0]
    if (!route) return false
    if (route.on_board) throw new HttpError(409, 'on_board', 'The route is stored on board; save the change as a new route')
    if (route.updated_at.getTime() !== Date.parse(updatedAt)) throw new HttpError(409, 'changed', 'The route has changed meanwhile')
    await keep(client, routeId)
    if (route.geom_hash === hash) {
      // the same line, but perhaps other points to pass
      await client.query('UPDATE planned_routes SET through = $2::jsonb, updated_at = now() WHERE id = $1 AND through IS DISTINCT FROM $2::jsonb', [routeId, throughJson(coordinates, opts.through)])
      return true
    }
    const same = await client.query('SELECT 1 FROM planned_routes WHERE boat_id = $1 AND geom_hash = $2', [boatId, hash])
    if (same.rowCount) throw new HttpError(409, 'same_line', 'Another route has this line already')
    const kept = (await client.query<EndsKept>(ENDS_KEPT, [routeId, ...endParams(coordinates)])).rows[0]!
    await client.query('UPDATE planned_routes SET start_place_edited = $2, end_place_edited = $3, external_key = NULL WHERE id = $1', [routeId, kept.start_kept, kept.end_kept])
    await replaceLine(client, routeId, coordinates, hash, ends!, opts.through)
    return true
  })
}

export interface RouteUpdate {
  /** A place sets the name (kept from now on); null returns to automatic reverse geocoding. */
  startPlace?: Place | null
  endPlace?: Place | null
  /** Keeps a temporary route; a change of a name does so too. */
  temporary?: false
}

/** Returns false if the boat has no such route. */
export async function updateRoute(pool: Pool, boatId: string, routeId: string, update: RouteUpdate): Promise<boolean> {
  if (!ID.test(routeId)) return false
  const sets: string[] = []
  const params: unknown[] = [boatId, routeId]
  for (const side of ['start', 'end'] as const) {
    const value = update[`${side}Place`]
    if (value === undefined) continue
    if (value === null) sets.push(`${side}_place = NULL, ${side}_place_key = NULL, ${side}_place_edited = false`)
    else {
      params.push(JSON.stringify(value))
      sets.push(`${side}_place = $${params.length}, ${side}_place_edited = true`)
    }
  }
  if (!sets.length && update.temporary === undefined) throw new HttpError(400, 'bad_request', 'startPlace, endPlace or temporary required')
  sets.push('temporary = false')
  const { rowCount } = await pool.query(`UPDATE planned_routes SET ${sets.join(', ')}, updated_at = now() WHERE boat_id = $1 AND id = $2`, params)
  return (rowCount ?? 0) > 0
}

/**
 * Also ends the destination it may be. Returns false if the boat has no such route. It is remembered as deleted, so the
 * boat can't bring it back and deletes it too (0.26), unless the boat deleted it (`onBoard`). `unused`: only a temporary route that
 * is no destination, looked at again under the lock: somebody may just have kept or chosen it.
 */
export async function deleteRoute(pool: Pool, boatId: string, routeId: string, opts: { onBoard?: boolean; unused?: boolean } = {}): Promise<boolean> {
  if (!ID.test(routeId)) return false
  return withTrackLock(pool, boatId, async (client) => {
    if (opts.unused) {
      const still = await client.query(
        'SELECT 1 FROM planned_routes r WHERE id = $1 AND temporary AND NOT EXISTS (SELECT 1 FROM boat_destinations d WHERE d.route_id = r.id AND d.ended_at IS NULL) FOR UPDATE',
        [routeId],
      )
      if (!still.rowCount) return false
    }
    await endDestinationOf(client, boatId, routeId)
    if (!opts.onBoard) {
      await client.query(
        `INSERT INTO route_deletions (boat_id, signalk_id, signalk_provider)
         SELECT boat_id, signalk_id, signalk_provider FROM planned_routes WHERE boat_id = $1 AND id = $2
         ON CONFLICT (boat_id, signalk_id) DO UPDATE SET signalk_provider = EXCLUDED.signalk_provider, deleted_at = now(), confirmed_at = NULL`,
        [boatId, routeId],
      )
    }
    const { rowCount } = await client.query('DELETE FROM planned_routes WHERE boat_id = $1 AND id = $2', [boatId, routeId])
    return (rowCount ?? 0) > 0
  })
}
