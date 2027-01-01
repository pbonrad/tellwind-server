import type { Pool } from '../db.ts'
import { haversine, type LatLon } from '../tracks/geo.ts'
import type { Geocoder, Place } from '../tracks/geocode.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { HOME_RADIUS } from '../tracks/params.ts'
import { check, refused, setWithin, whereabouts } from './destination.ts'
import { directed, ROUTE_COLUMNS, type RouteRow } from './line.ts'
import type { ParsedRoute } from './parse.ts'
import { locate, NEAR_ROUTE } from './progress.ts'
import { deleteRoute, endsOfDrawn, storeDrawn } from './routes.ts'

/**
 * Another destination under way (owner's decisions 2027-01-01): one list of the places the boat knows, whether a saved route leads there or not
 * (under way one hardly ever does), and a route from the boat made for it, which goes again by itself.
 */

const NM = 1852
/** Two ends this near (m) are one place, and a boat this near is there. */
const SAME_PLACE = 300
/** … and with the same name up to this far (m). */
const SAME_NAME = NM
/** A saved route longer than this many times the straight line is no way there: a round trip's other end. Not below `SHORT` (m). */
const FAR_ROUND = 2
const SHORT = 5 * NM
/** So far (m) the boat may have sailed on while somebody decided; further, the line starts where it is now. */
const MOVED = 0.2 * NM
/** The stretch from the boat to the line's next point is only looked at up to so far (m): each mile asks for more tiles (security review X1, 2027-01-01). */
const LOOKED_AT = 50 * NM
/** A boat not heard from for so long (ms) keeps no temporary route. */
const SILENT = 24 * 3_600_000

interface Position {
  latitude: number
  longitude: number
}

export interface KnownPlaceDto {
  place: Place | null
  position: Position
  /** The boat's home harbour. */
  home: boolean
  /** It is the destination now. */
  current: boolean
  /** The saved route to take there from where the boat is: what is left of it, from the boat; null: one has to be made. */
  route: { routeId: string; reverse: boolean; distance: number; line: { type: 'LineString'; coordinates: number[][] } } | null
}

type End = Pick<KnownPlaceDto, 'place' | 'position' | 'home'>

const at = (p: Position): LatLon => ({ lat: p.latitude, lon: p.longitude })
const metres = (a: Position, b: Position) => haversine(at(a), at(b))

/** Whether two ends are one place: near each other, or of the same name not far away. */
export function samePlace(a: End, b: End): boolean {
  const away = metres(a.position, b.position)
  if (away <= SAME_PLACE || (a.home && b.home)) return true
  return away <= SAME_NAME && !!a.place && a.place.name === b.place?.name && a.place.country === b.place.country
}

/** The home harbour and the ends of all routes, each place once: the destination now first, then the nearest. Empty without a position. */
export async function sailToPlaces(pool: Pool, boatId: string, now = new Date()): Promise<KnownPlaceDto[]> {
  const w = await whereabouts(pool, boatId, now)
  if (!w) return []
  const [{ rows }, home] = await Promise.all([
    pool.query<RouteRow & { bound: boolean | null; temporary: boolean }>(
      `SELECT ${ROUTE_COLUMNS}, r.temporary, d.reverse AS bound FROM planned_routes r JOIN boats b ON b.id = r.boat_id
         LEFT JOIN boat_destinations d ON d.route_id = r.id AND d.ended_at IS NULL
        WHERE r.boat_id = $1 AND (NOT r.temporary OR d.id IS NOT NULL) ORDER BY (d.id IS NULL), r.created_at DESC, r.id DESC`,
      [boatId],
    ),
    pool.query<Position>('SELECT ST_Y(home_position::geometry) AS latitude, ST_X(home_position::geometry) AS longitude FROM boats WHERE id = $1 AND home_position IS NOT NULL', [boatId]),
  ])
  const places: KnownPlaceDto[] = []
  const add = (end: End, current: boolean, route: KnownPlaceDto['route']) => {
    const known = places.find((p) => samePlace(p, end))
    if (!known) return void places.push({ place: end.place, position: end.position, home: end.home, current, route })
    known.place ??= end.place
    known.home ||= end.home
    known.current ||= current
    if (route && (!known.route || route.distance < known.route.distance)) {
      known.route = route
      known.position = end.position
    }
  }
  const here: Position = { latitude: w.boat.lat, longitude: w.boat.lon }
  for (const r of rows) {
    for (const reverse of [false, true]) {
      if (r.temporary && r.bound !== reverse) continue // it starts at sea
      const { line, to } = directed(r, reverse)
      const { problem, here: on } = check(line, r.distance_m, w)
      const fits = !problem && on.offset <= NEAR_ROUTE && on.remaining <= Math.max(SHORT, FAR_ROUND * metres(here, to.position))
      const ahead = on.line.map(([lon, lat]) => [Number(lon!.toFixed(6)), Number(lat!.toFixed(6))])
      add(to, r.bound === reverse, fits ? { routeId: r.id, reverse, distance: on.remaining, line: { type: 'LineString', coordinates: ahead } } : null)
    }
  }
  if (home.rows[0]) add({ place: null, position: home.rows[0], home: true }, false, null)
  const away = new Map(places.map((p) => [p, metres(here, p.position)]))
  return places.filter((p) => p.current || away.get(p)! > (p.home ? HOME_RADIUS : SAME_PLACE)).sort((a, b) => Number(b.current) - Number(a.current) || away.get(a)! - away.get(b)!)
}

/**
 * The line from where the boat is now: it sails on while somebody decides, and would else be sent back to where it was. Only where the
 * stretch to the next point is clear (`isClear`); the line stays as it is otherwise, and the way back to it counts.
 */
async function fromTheBoat(line: ParsedRoute['coordinates'], boat: LatLon, isClear: (line: number[][]) => Promise<boolean>): Promise<ParsedRoute['coordinates']> {
  const [lon, lat] = line[0]!
  const moved = haversine(boat, { lat: lat!, lon: lon! })
  if (moved <= MOVED || moved > NEAR_ROUTE) return line
  const rest = locate(line, boat, 0).line.slice(2) as ParsedRoute['coordinates']
  const start: ParsedRoute['coordinates'][number] = [boat.lon, boat.lat]
  return rest[0] && haversine(boat, { lat: rest[0][1]!, lon: rest[0][0]! }) <= LOOKED_AT && (await isClear([start, rest[0]])) ? [start, ...rest] : line
}

/** Saves the line as a route, temporary unless `keep` (planned while moored: owner, 2027-01-01), and makes its end the destination, both or neither; 409 when it cannot be. Returns the route's id. */
export async function sailTo(
  pool: Pool,
  boatId: string,
  coordinates: ParsedRoute['coordinates'],
  opts: { geocoder?: Geocoder | undefined; through?: number[][] | undefined; keep?: boolean | undefined; isClear: (line: number[][]) => Promise<boolean> },
): Promise<string> {
  const w = await whereabouts(pool, boatId)
  if (!w) throw refused('no_position')
  const line = await fromTheBoat(coordinates, w.boat, opts.isClear)
  // refused before anybody is asked for the names of its ends
  const length = line.reduce((sum, p, i) => (i ? sum + haversine({ lat: line[i - 1]![1]!, lon: line[i - 1]![0]! }, { lat: p[1]!, lon: p[0]! }) : 0), 0)
  const { problem: refusal } = check(line, length, w)
  if (refusal) throw refused(refusal)
  const ends = await endsOfDrawn(pool, opts.geocoder, boatId, line)
  return withTrackLock(pool, boatId, async (client) => {
    const { id } = await storeDrawn(client, boatId, line, ends, { through: opts.through, temporary: !opts.keep })
    const problem = await setWithin(client, boatId, id, false, w)
    if (problem) throw refused(problem)
    return id
  })
}

/**
 * Worker step: deletes the temporary routes that are no destination any more, on board too. Not while the instruments follow one or are
 * about to: the plugin ends a course at the route's end, and can only while it has the route.
 */
export async function dropTemporary(pool: Pool, now = new Date()): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; boat_id: string }>(
    `SELECT r.id::text, r.boat_id::text FROM planned_routes r LEFT JOIN boat_course c ON c.boat_id = r.boat_id
      WHERE r.temporary
        AND NOT EXISTS (SELECT 1 FROM boat_destinations d WHERE d.route_id = r.id AND d.ended_at IS NULL)
        AND NOT coalesce(c.reported_at > $1 AND c.report->'course'->>'routeId' = r.signalk_id::text, false)
        AND NOT coalesce(c.command_at > $2 AND c.command->>'routeId' = r.signalk_id::text, false)`,
    [new Date(now.getTime() - SILENT), new Date(now.getTime() - 5 * 60_000)],
  )
  const dropped: string[] = []
  for (const r of rows) if (await deleteRoute(pool, r.boat_id, r.id, { unused: true })) dropped.push(r.id)
  return dropped
}
