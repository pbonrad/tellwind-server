import type { Pool } from '../db.ts'
import { directed, ROUTE_COLUMNS, type RouteRow } from '../planned/line.ts'
import { samePlace } from '../planned/sail-to.ts'
import type { Place } from '../tracks/geocode.ts'

/**
 * "Now bound for …" (owner's decision 2027-01-01): another destination while under way. Only another place is news, not another route there, and
 * only once it has stood for two minutes: a slip corrected at once stays quiet.
 */
export const SETTLE_MS = 2 * 60_000

export interface BoundPlace {
  place: Place | null
  position: { latitude: number; longitude: number }
}

/** What was told on this passage (`boat_alerts.bound`); `place` null: under way without a destination. */
export interface BoundState {
  place: BoundPlace | null
}

const same = (a: BoundPlace, b: BoundPlace) => samePlace({ ...a, home: false }, { ...b, home: false })

/**
 * Pure. `told` null: the passage has just begun ("departed" names the destination), so it is only recorded. Without a destination now nothing is said, and what
 * was told is kept: set again it is no news. `waiting`: it changed a moment ago.
 */
export function boundNews(told: BoundState | null, now: (BoundPlace & { setAt: Date }) | null, at: Date): { state: BoundState; news: boolean; waiting: boolean } {
  const place = now && { place: now.place, position: now.position }
  if (!told) return { state: { place }, news: false, waiting: false }
  if (!now || (told.place && same(told.place, now))) return { state: told, news: false, waiting: false }
  const waiting = at.getTime() - now.setAt.getTime() < SETTLE_MS
  return waiting ? { state: told, news: false, waiting } : { state: { place }, news: true, waiting }
}

/** The open destination's end and when it was set. */
export async function boundNow(pool: Pool, boatId: string): Promise<(BoundPlace & { setAt: Date }) | null> {
  const { rows } = await pool.query<RouteRow & { reverse: boolean; set_at: Date }>(
    `SELECT ${ROUTE_COLUMNS}, d.reverse, d.set_at FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id JOIN boats b ON b.id = d.boat_id
      WHERE d.boat_id = $1 AND d.ended_at IS NULL`,
    [boatId],
  )
  if (!rows[0]) return null
  const { place, position } = directed(rows[0], rows[0].reverse).to
  return { place, position, setAt: rows[0].set_at }
}
