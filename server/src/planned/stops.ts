import type { OnTheWayDto } from '../seamap/on-the-way.ts'
import type { LatLon } from '../tracks/geo.ts'
import type { Stop } from './pace.ts'

/**
 * The time a planned route's locks and bridges take (owner's decisions 2026-12-27): added to the sailing time, for slowing down, the
 * locking or opening and getting going again. Counted are locks that do not stand open and bridges that have to open for this boat.
 * Rough: queues, opening times and closures are not in it.
 */

/** A lock with the bridges at it (s): 21 passages in sailed tracks lost 17 min in the middle, half of them 11 to 30. The Dutch register mostly says 30. */
export const LOCK_S = 20 * 60
/** A bridge by itself (s): the Dutch register's usual passage time; hardly any in the sailed tracks. */
export const BRIDGE_S = 10 * 60
/** Bridges this near a lock (m) are in its time, and those this near the first of a group open together. */
export const TOGETHER_M = 500

/** Where they are: a boat under way there is not sailing at its usual speed. */
export const stopPlaces = (way: Pick<OnTheWayDto, 'locks' | 'bridges'>, stops: Stop[]): LatLon[] => {
  const ids = new Set(stops.flatMap((s) => s.ids))
  return [...way.locks, ...way.bridges].filter((x) => ids.has(x.id)).map((x) => ({ lat: x.position.latitude, lon: x.position.longitude }))
}

/** `length`: the route's; `from`: where the boat sets out, in the direction sailed (m). */
export function stopsOf(way: Pick<OnTheWayDto, 'locks' | 'bridges'>, length: number, opts: { reverse: boolean; from?: number }): Stop[] {
  const along = (distance: number) => (opts.reverse ? length - distance : distance) - (opts.from ?? 0)
  const placed = <T extends { id: string; distance: number }>(list: T[]) => list.map((x) => ({ id: x.id, along: along(x.distance) })).sort((a, b) => a.along - b.along)
  // the ones behind the boat too: a bridge at the lock it has just left is not one by itself
  const stops: Stop[] = placed(way.locks.filter((l) => !l.open && !l.unused)).map((l) => ({ along: l.along, kind: 'lock', seconds: LOCK_S, ids: [l.id] }))
  let group: Stop | null = null
  for (const b of placed(way.bridges.filter((x) => x.verdict === 'mustOpen'))) {
    const lock = stops.find((s) => s.kind === 'lock' && Math.abs(s.along - b.along) <= TOGETHER_M)
    if (lock) lock.ids.push(b.id)
    else if (group && b.along - group.along <= TOGETHER_M) group.ids.push(b.id)
    else stops.push((group = { along: b.along, kind: 'bridge', seconds: BRIDGE_S, ids: [b.id] }))
  }
  return stops.filter((s) => s.along > 0).sort((a, b) => a.along - b.along)
}
