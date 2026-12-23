import { getCurrentTrack, getLatest, type LatestDto, type TrackDto } from '../api/queries.ts'
import type { Pool, PoolClient } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { LatLon } from '../tracks/geo.ts'
import type { Place } from '../tracks/geocode.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { DEFAULT_TRACK_PARAMS, HOME_RADIUS, type TrackParams } from '../tracks/params.ts'
import { getBoatStatus, type BoatStatus } from '../tracks/status.ts'
import { arrivalRadius, etaAt, locate, MIN_SPEED, NEAR_ROUTE, type OnRoute } from './progress.ts'

/**
 * The destination (release 0.15): an end of one of the boat's planned routes, chosen by owner or crew,
 * never by Tellwind itself. Set while moored it is the next destination; it stays until the boat has
 * arrived, or it is replaced or removed. Stopping elsewhere on the way keeps it.
 */
export interface SharedDestinationDto {
  place: Place | null
  position: { latitude: number; longitude: number }
  /** The boat's home harbour. */
  home: boolean
  /** Along the route (m); null more than 5 nm off the route, and while the boat is offline under way. */
  distance: number | null
  /** Only under way, on the route and at 1 kn or more. */
  eta: string | null
  /** The way still ahead, from the boat; only under way and on the route. */
  line: { type: 'LineString'; coordinates: number[][] } | null
  /** The fix that distance, ETA and line start from. */
  asOf: string | null
}

export interface DestinationDto extends SharedDestinationDto {
  routeId: string
  reverse: boolean
  /** How far along the route the boat is (m, in the direction sailed); null whenever `distance` is. */
  along: number | null
  setAt: string
}

export interface DestinationProposalDto {
  routeId: string
  reverse: boolean
  creator: string | null
  /** The end the boat would sail to, and the other one. */
  place: Place | null
  position: { latitude: number; longitude: number }
  home: boolean
  from: { place: Place | null; position: { latitude: number; longitude: number } }
  /** From the boat along the route (m); the whole route's length when the boat is not near it any more. */
  distance: number
  /** It is the destination now. */
  current: boolean
}

/** Why a route cannot be the destination. */
export type DestinationProblem = 'several_routes' | 'no_position' | 'not_near' | 'there'

const PROBLEMS: Record<DestinationProblem, string> = {
  several_routes: 'The file has several routes',
  no_position: 'The boat has reported no position',
  not_near: 'The route does not pass near the boat',
  there: 'The boat is there already',
}

/** Where the boat is and, under way, where its track started and how far it has sailed. */
interface Whereabouts {
  boat: LatLon & { ts: Date }
  track: { start: LatLon; sailed: number } | null
}

const at = (p: { latitude: number; longitude: number }): LatLon => ({ lat: p.latitude, lon: p.longitude })

async function whereabouts(pool: Pool, boatId: string, now = new Date()): Promise<Whereabouts | null> {
  const [status, latest] = await Promise.all([getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now), getLatest(pool, boatId)])
  if (!latest?.position) return null
  const track = status.moving ? await getCurrentTrack(pool, boatId, now) : null
  return {
    boat: { ...at(latest.position), ts: new Date(latest.position.ts) },
    // offline under way the track counts as finished after a while: it is still the one the boat is on
    track: track && track.end.ts === latest.position.ts ? { start: at(track.start.position), sailed: track.distance } : null,
  }
}

/** The boat on a route: expected where its track joined the route, plus what it has sailed since. */
function locateBoat(line: number[][], length: number, boat: LatLon, track: Whereabouts['track']): OnRoute {
  return locate(line, boat, track ? locate(line, track.start, 0, length).along + track.sailed : 0, length)
}

/** How far along a route (m, in the direction sailed) the boat is; null without a position or away from the route. */
export async function alongRoute(pool: Pool, boatId: string, routeId: string, reverse: boolean): Promise<number | null> {
  const w = await whereabouts(pool, boatId)
  if (!w) return null
  const { rows } = await pool.query<RouteRow>(`SELECT ${ROUTE_COLUMNS} FROM planned_routes r JOIN boats b ON b.id = r.boat_id WHERE r.boat_id = $1 AND r.id = $2`, [boatId, routeId])
  if (!rows[0]) return null
  const here = locateBoat(directed(rows[0], reverse).line, rows[0].distance_m, w.boat, w.track)
  return here.offset <= NEAR_ROUTE ? here.along : null
}

/** Whether the boat can take the route to its end from where it is, or started from. */
function check(line: number[][], length: number, w: Whereabouts): { problem: DestinationProblem | null; distance: number } {
  const here = locateBoat(line, length, w.boat, w.track)
  const near = here.offset <= NEAR_ROUTE
  if (!near && !(w.track && locate(line, w.track.start, 0, length).offset <= NEAR_ROUTE)) return { problem: 'not_near', distance: length }
  if (near && here.remaining <= arrivalRadius(length)) return { problem: 'there', distance: here.remaining }
  return { problem: null, distance: near ? here.remaining : length }
}

interface RouteRow {
  id: string
  creator: string | null
  distance_m: number
  line: { coordinates: number[][] }
  start_place: Place | null
  end_place: Place | null
  shome: boolean
  ehome: boolean
}

/** Lines simplified to about 10 m: they go out with every live update. */
const ROUTE_COLUMNS = `r.id::text, r.creator, r.distance_m, r.start_place, r.end_place,
  ST_AsGeoJSON(COALESCE(ST_Simplify(r.geom::geometry, 0.0001, true), r.geom::geometry), 6)::json AS line,
  COALESCE(ST_DWithin(r.start_position, b.home_position, ${HOME_RADIUS}), false) AS shome,
  COALESCE(ST_DWithin(r.end_position, b.home_position, ${HOME_RADIUS}), false) AS ehome`

/** A route in the direction sailed. */
function directed(r: RouteRow, reverse: boolean) {
  const line = reverse ? [...r.line.coordinates].reverse() : r.line.coordinates
  const end = ([longitude, latitude]: number[], place: Place | null, home: boolean) => ({ place, position: { latitude: latitude!, longitude: longitude! }, home })
  const [start, finish] = [end(r.line.coordinates[0]!, r.start_place, r.shome), end(r.line.coordinates[r.line.coordinates.length - 1]!, r.end_place, r.ehome)]
  return { line, from: reverse ? finish : start, to: reverse ? start : finish }
}

/** Both directions of every route the boat can take from where it is (or started from), newest route first. */
export async function proposeDestinations(pool: Pool, boatId: string, now = new Date()): Promise<DestinationProposalDto[]> {
  const w = await whereabouts(pool, boatId, now)
  if (!w) return []
  const start = w.track?.start ?? w.boat
  const { rows } = await pool.query<RouteRow & { bound: boolean | null }>(
    `SELECT ${ROUTE_COLUMNS}, d.reverse AS bound FROM planned_routes r JOIN boats b ON b.id = r.boat_id
       LEFT JOIN boat_destinations d ON d.route_id = r.id AND d.ended_at IS NULL
      WHERE r.boat_id = $1 AND (ST_DWithin(r.geom, ST_MakePoint($2, $3)::geography, $6) OR ST_DWithin(r.geom, ST_MakePoint($4, $5)::geography, $6))
      ORDER BY r.created_at DESC, r.id DESC`,
    [boatId, w.boat.lon, w.boat.lat, start.lon, start.lat, NEAR_ROUTE * 1.02], // a little more: check() decides
  )
  return rows.flatMap((r) =>
    [false, true].flatMap((reverse) => {
      const { line, from, to } = directed(r, reverse)
      const { problem, distance } = check(line, r.distance_m, w)
      return problem ? [] : [{ routeId: r.id, reverse, creator: r.creator, ...to, from: { place: from.place, position: from.position }, distance, current: r.bound === reverse }]
    }),
  )
}

/** Whether a file's routes could become the destination (its only route, to its end). For the import's preview. */
export async function checkImport(pool: Pool, boatId: string, routes: Array<{ distance: number; geometry: { coordinates: number[][] } }>): Promise<DestinationProblem | null> {
  if (routes.length !== 1) return 'several_routes'
  const w = await whereabouts(pool, boatId)
  return w ? check(routes[0]!.geometry.coordinates, routes[0]!.distance, w).problem : 'no_position'
}

/** Ends the open destination; its position and name are kept as they are now. */
async function end(db: Pick<PoolClient, 'query'>, boatId: string, outcome: 'arrived' | 'replaced' | 'removed'): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE boat_destinations d SET ended_at = now(), outcome = $2,
            position = CASE WHEN d.reverse THEN r.start_position ELSE r.end_position END,
            place = CASE WHEN d.reverse THEN r.start_place ELSE r.end_place END
       FROM planned_routes r WHERE r.id = d.route_id AND d.boat_id = $1 AND d.ended_at IS NULL`,
    [boatId, outcome],
  )
  return (rowCount ?? 0) > 0
}

/**
 * Makes an end of a route the destination, replacing the one there is. Works offline too (last known
 * position). Returns why not, null when set; undefined when the boat has no such route.
 */
export async function trySetDestination(pool: Pool, boatId: string, routeId: string, reverse: boolean): Promise<DestinationProblem | null | undefined> {
  if (!/^\d{1,18}$/.test(routeId)) return undefined
  const w = await whereabouts(pool, boatId)
  return withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<RouteRow>(
      `SELECT ${ROUTE_COLUMNS} FROM planned_routes r JOIN boats b ON b.id = r.boat_id WHERE r.boat_id = $1 AND r.id = $2`,
      [boatId, routeId],
    )
    const route = rows[0]
    if (!route) return undefined
    const open = await client.query('SELECT 1 FROM boat_destinations WHERE boat_id = $1 AND route_id = $2 AND reverse = $3 AND ended_at IS NULL', [boatId, routeId, reverse])
    if (open.rowCount) return null // it is the destination already: what was sailed towards it still counts
    if (!w) return 'no_position'
    const { problem } = check(directed(route, reverse).line, route.distance_m, w)
    if (problem) return problem
    await end(client, boatId, 'replaced')
    await client.query(
      `INSERT INTO boat_destinations (boat_id, route_id, reverse, position, place, fix_ts)
       SELECT boat_id, id, $3, CASE WHEN $3 THEN start_position ELSE end_position END, CASE WHEN $3 THEN start_place ELSE end_place END, $4
         FROM planned_routes WHERE boat_id = $1 AND id = $2`,
      [boatId, routeId, reverse, w.boat.ts],
    )
    return null
  })
}

/** As above for the API: 409 when it cannot be set, 404 without such a route. */
export async function setDestination(pool: Pool, boatId: string, routeId: string, reverse: boolean): Promise<void> {
  const problem = await trySetDestination(pool, boatId, routeId, reverse)
  if (problem === undefined) throw new HttpError(404, 'not_found', 'Unknown route')
  if (problem) throw new HttpError(409, 'conflict', PROBLEMS[problem])
}

/** Returns false without a destination. */
export const removeDestination = (pool: Pool, boatId: string): Promise<boolean> => withTrackLock(pool, boatId, (client) => end(client, boatId, 'removed'))

/** A deleted route takes the destination along (its row stays as history). In the deleting transaction. */
export async function endDestinationOf(client: PoolClient, boatId: string, routeId: string): Promise<void> {
  const { rowCount } = await client.query('SELECT 1 FROM boat_destinations WHERE boat_id = $1 AND route_id = $2 AND ended_at IS NULL', [boatId, routeId])
  if (rowCount) await end(client, boatId, 'removed')
}

/**
 * The open destination as the dashboard shows it. Under way with the way still ahead and the ETA; while
 * the boat lies still only its name and distance ("Next destination").
 */
export async function getDestination(
  pool: Pool,
  boatId: string,
  status: Pick<BoatStatus, 'state' | 'moving'>,
  position: LatestDto['position'],
  track: TrackDto | null,
): Promise<DestinationDto | null> {
  const { rows } = await pool.query<RouteRow & { reverse: boolean; set_at: Date; fix_ts: Date; sailed: number | null; slat: number | null; slon: number | null }>(
    `SELECT ${ROUTE_COLUMNS}, d.reverse, d.set_at, d.fix_ts, s.sailed, s.slat, s.slon
       FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id JOIN boats b ON b.id = d.boat_id
       LEFT JOIN LATERAL (
         -- every track since it was set, the one it was set on included: stops on the way don't start over
         SELECT sum(t.distance_m) AS sailed,
                (array_agg(ST_Y(t.start_position::geometry) ORDER BY t.start_ts))[1] AS slat,
                (array_agg(ST_X(t.start_position::geometry) ORDER BY t.start_ts))[1] AS slon
           FROM tracks t WHERE t.boat_id = d.boat_id AND (t.end_ts > d.fix_ts OR (t.end_ts = d.fix_ts AND NOT t.ended))) s ON true
      WHERE d.boat_id = $1 AND d.ended_at IS NULL`,
    [boatId],
  )
  const d = rows[0]
  if (!d) return null
  const { line, to } = directed(d, d.reverse)
  const base = { routeId: d.id, reverse: d.reverse, setAt: d.set_at.toISOString(), ...to }
  const none = { ...base, along: null, distance: null, eta: null, line: null, asOf: null }
  if (!position) return none
  const sailed = d.sailed !== null && d.slat !== null && d.slon !== null ? { start: { lat: d.slat, lon: d.slon }, sailed: d.sailed } : null
  const here = locateBoat(line, d.distance_m, at(position), sailed)
  if (here.offset > NEAR_ROUTE) return none
  if (!status.moving) return { ...base, along: here.along, distance: here.remaining, eta: null, line: null, asOf: position.ts }
  const offline = status.state === 'offline'
  const eta = etaAt(new Date(position.ts), here.remaining, await speedUnderWay(pool, boatId, new Date(position.ts), track))
  return {
    ...base,
    along: offline ? null : here.along,
    distance: offline ? null : here.remaining,
    eta: eta?.toISOString() ?? null,
    line: { type: 'LineString', coordinates: here.line.map(([lon, lat]) => [Number(lon!.toFixed(6)), Number(lat!.toFixed(6))]) },
    asOf: position.ts,
  }
}

/** The way still ahead of a boat under way (0.28), for the weather along it. */
export interface WayAhead {
  routeId: string
  reverse: boolean
  /** The destination's name; null where unknown. */
  place: Place | null
  position: { latitude: number; longitude: number }
  /** Where the boat is along the route (m, in the direction sailed). */
  along: number
  /** What is left to sail (m), the way back to the route's line included, as the ETA counts it. */
  remaining: number
  /** The fix it starts from. */
  asOf: Date
  /** The boat's own speed (m/s), as for the ETA; null when unknown or below 1 kn. */
  speed: number | null
}

/** The way ahead to the destination; why there is none otherwise: no destination, or not under way on its route. */
export async function wayAhead(pool: Pool, boatId: string, now = new Date()): Promise<WayAhead | 'no_destination' | 'not_underway'> {
  const [status, latest, track] = await Promise.all([getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now), getLatest(pool, boatId), getCurrentTrack(pool, boatId, now)])
  const d = await getDestination(pool, boatId, status, latest?.position ?? null, track)
  if (!d) return 'no_destination'
  if (!status.moving || d.along === null || d.distance === null || !d.asOf) return 'not_underway'
  const asOf = new Date(d.asOf)
  const speed = await speedUnderWay(pool, boatId, asOf, track)
  return { routeId: d.routeId, reverse: d.reverse, place: d.place, position: d.position, along: d.along, remaining: d.distance, asOf, speed: speed !== null && speed >= MIN_SPEED ? speed : null }
}

const SPEED_WINDOW = 60 * 60 // s
const SPEED_MIN_DATA = 10 * 60 // s

/** Average speed (m/s) of the last hour under way; with less than 10 minutes of it the track's average. */
async function speedUnderWay(pool: Pool, boatId: string, until: Date, track: TrackDto | null): Promise<number | null> {
  if (!track || Date.parse(track.end.ts) < until.getTime()) return null // moving, but no track yet
  const from = new Date(Math.max(until.getTime() - SPEED_WINDOW * 1000, Date.parse(track.start.ts)))
  const { rows } = await pool.query<{ seconds: number | null; speed: number | null }>(
    `SELECT sum(interval_seconds)::float8 AS seconds, sum(sog * interval_seconds) / nullif(sum(interval_seconds), 0) AS speed
       FROM records WHERE boat_id = $1 AND ts > $2 AND ts <= $3 AND sog IS NOT NULL AND NOT position_outlier AND NOT is_hidden(boat_id, ts)`,
    [boatId, from, until],
  )
  const r = rows[0]
  return r?.speed != null && (r.seconds ?? 0) >= SPEED_MIN_DATA ? r.speed : track.avgSpeed
}

/**
 * Worker step after the tracks: ends the destinations of boats that lie still at the route's end. The boat
 * must have been away from it since (a round trip starts where it ends). Returns the boats that arrived.
 */
export async function clearArrived(pool: Pool, params: TrackParams = DEFAULT_TRACK_PARAMS, now = new Date()): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; boat_id: string; length: number }>(
    `SELECT d.id::text, d.boat_id::text, r.distance_m AS length
       FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id WHERE d.ended_at IS NULL`,
  )
  const arrived: string[] = []
  for (const d of rows) {
    if ((await getBoatStatus(pool, d.boat_id, params, now)).moving !== false) continue
    const done = await withTrackLock(pool, d.boat_id, async (client) => {
      const { rowCount } = await client.query(
        `WITH d AS (
           SELECT d.boat_id, d.fix_ts, CASE WHEN d.reverse THEN r.start_position ELSE r.end_position END AS goal
             FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id WHERE d.id = $1 AND d.ended_at IS NULL),
         fixes AS (
           SELECT x.ts, x.ts > d.fix_ts AS later, ST_DWithin(x.position, d.goal, $2) AS there
             FROM d JOIN records x ON x.boat_id = d.boat_id AND x.ts >= d.fix_ts
            WHERE x.position IS NOT NULL AND NOT x.position_outlier AND NOT is_hidden(x.boat_id, x.ts))
         SELECT 1 FROM (SELECT * FROM fixes ORDER BY ts DESC LIMIT 1) newest
          WHERE newest.later AND newest.there AND EXISTS (SELECT 1 FROM fixes WHERE NOT there)`,
        [d.id, arrivalRadius(d.length)],
      )
      return rowCount ? end(client, d.boat_id, 'arrived') : false
    })
    if (done) arrived.push(d.boat_id)
  }
  return arrived
}
