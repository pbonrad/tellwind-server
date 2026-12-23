import type { Place } from '../tracks/geocode.ts'
import { HOME_RADIUS } from '../tracks/params.ts'

/** A planned route as the destination and a trip's legs read it: its line and both ends. */
export interface RouteRow {
  id: string
  creator: string | null
  distance_m: number
  line: { coordinates: number[][] }
  start_place: Place | null
  end_place: Place | null
  shome: boolean
  ehome: boolean
}

/** Of `planned_routes r` and `boats b`. Lines simplified to about 10 m: they go out with every live update. */
export const ROUTE_COLUMNS = `r.id::text, r.creator, r.distance_m, r.start_place, r.end_place,
  ST_AsGeoJSON(COALESCE(ST_Simplify(r.geom::geometry, 0.0001, true), r.geom::geometry), 6)::json AS line,
  COALESCE(ST_DWithin(r.start_position, b.home_position, ${HOME_RADIUS}), false) AS shome,
  COALESCE(ST_DWithin(r.end_position, b.home_position, ${HOME_RADIUS}), false) AS ehome`

/** A route in the direction sailed. */
export function directed(r: RouteRow, reverse: boolean) {
  const line = reverse ? [...r.line.coordinates].reverse() : r.line.coordinates
  const end = ([longitude, latitude]: number[], place: Place | null, home: boolean) => ({ place, position: { latitude: latitude!, longitude: longitude! }, home })
  const [start, finish] = [end(r.line.coordinates[0]!, r.start_place, r.shome), end(r.line.coordinates[r.line.coordinates.length - 1]!, r.end_place, r.ehome)]
  return { line, from: reverse ? finish : start, to: reverse ? start : finish }
}
