import { PLANNING_SPEED, planningSpeedOf } from '../boats/details.ts'
import type { Pool } from '../db.ts'
import type { Place } from '../tracks/geocode.ts'
import type { RatingDto } from '../weather/rating.ts'
import { wayAhead, type WayAhead } from './destination.ts'
import { closedAt, routeClock } from './pace.ts'
import { getRoute } from './routes.ts'
import { DEFAULT_PLANNING_SPEED, passage, routePoints, type PassageOptions, type RouteForecasts, type RoutePoint } from './weather.ts'

/**
 * The passage still ahead as `passage` takes it (0.28): from the boat's last fix at its own speed and with the locks and bridges ahead, as the ETA; the
 * planning speed when that is unknown or below 1 kn. The dashboard's Ahead view and the passage notifications both
 * use it, so they say the same.
 */
export function aheadOptions(way: WayAhead, points: RoutePoint[], firstHour: Date, planningSpeed: number | null): PassageOptions {
  const speed = Math.min(PLANNING_SPEED.max, way.speed ?? planningSpeed ?? DEFAULT_PLANNING_SPEED)
  // off the route's line the boat first sails back to it, so the arrival is the ETA's
  const back = Math.max(0, way.remaining - ((points.at(-1)?.along ?? 0) - way.along))
  // a fix from before the forecast's first hour: still that hour's weather (up to half an hour, see `passage`)
  const depart = new Date(Math.max(way.asOf.getTime() + (back / speed) * 1000, firstHour.getTime() - 29 * 60_000))
  // the ETA's speed has the present current in it: no current here, but the locks and bridges
  const clock = routeClock(points, null, { speed, reverse: way.reverse, from: way.along, stops: way.stops })
  return { depart, speed, reverse: way.reverse, from: way.along, clock }
}

export interface PassageAhead {
  routeId: string
  reverse: boolean
  /** The destination's name; null where unknown. */
  place: Place | null
  position: { latitude: number; longitude: number }
  /** null: a lock or bridge is not worked when the boat gets there, for longer than it waits (0.37). */
  arrive: Date | null
  rating: RatingDto
}

/** The passage ahead, rated, for the notifications; null while there is none. Throws when the forecast fails. */
export async function passageAhead(pool: Pool, forecasts: RouteForecasts, boatId: string, now: Date): Promise<PassageAhead | null> {
  const way = await wayAhead(pool, boatId, now)
  if (typeof way === 'string') return null
  const route = await getRoute(pool, boatId, way.routeId)
  if (!route) return null
  const { rows } = await pool.query<{ details: Record<string, unknown> | null }>('SELECT details FROM boats WHERE id = $1', [boatId])
  const points = routePoints(route.geometry.coordinates, route.distance)
  const { series } = await forecasts.forecast(points)
  const first = series.times[0]
  if (!first) throw new Error('empty forecast')
  const p = passage(points, series, { ...aheadOptions(way, points, first, planningSpeedOf(rows[0]?.details ?? {})), rateOnly: true })
  return { routeId: way.routeId, reverse: way.reverse, place: way.place, position: way.position, arrive: closedAt(p.pace) ? null : p.arrive, rating: p.rating }
}
