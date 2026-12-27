import type { Window } from '../registers/hours.ts'
import type { OnTheWayDto } from '../seamap/on-the-way.ts'
import type { LatLon } from '../tracks/geo.ts'
import type { PassedStop, Stop } from './pace.ts'

/**
 * The time a planned route's locks and bridges take (owner's decisions 2026-12-27): added to the sailing time, for slowing down, the
 * locking or opening and getting going again. Counted are locks that do not stand open and bridges that have to open for this boat.
 * Rough: queues and closures are not in it.
 */

/** A lock with the bridges at it (s): 21 passages in sailed tracks lost 17 min in the middle, half of them 11 to 30. The Dutch register mostly says 30. */
export const LOCK_S = 20 * 60
/** A bridge by itself (s): the Dutch register's usual passage time; hardly any in the sailed tracks. */
export const BRIDGE_S = 10 * 60
/** Bridges this near a lock (m) are in its time, and those this near the first of a group open together. */
export const TOGETHER_M = 500

/** A lock or bridge on the way as the API gives it (`RouteStop`): `depart` (ms) and `at` (s after it) say when the boat gets there. */
export interface StopDto {
  kind: Stop['kind']
  along: number
  ts: string
  seconds: number
  wait: number
  closed: { until: string | null } | null
  heldBy: string | null
  onCall: string[]
  ids: string[]
}
export const stopDto = (s: PassedStop, depart: number, at: number): StopDto => ({
  kind: s.kind, along: s.along, ts: new Date(depart + at * 1000).toISOString(), seconds: s.seconds, wait: s.wait,
  closed: s.closed && { until: s.closed.until === null ? null : new Date(s.closed.until).toISOString() }, heldBy: s.heldBy, onCall: s.onCall, ids: s.ids,
})

/** Where they are: a boat under way there is not sailing at its usual speed. */
export const stopPlaces = (way: Pick<OnTheWayDto, 'locks' | 'bridges'>, stops: Stop[]): LatLon[] => {
  const ids = new Set(stops.flatMap((s) => s.ids))
  return [...way.locks, ...way.bridges].filter((x) => ids.has(x.id)).map((x) => ({ lat: x.position.latitude, lon: x.position.longitude }))
}

/** `length`: the route's; `from`: where the boat sets out, in the direction sailed (m); `windows`: when they are worked, by id (registers/hours.ts). */
export function stopsOf(way: Pick<OnTheWayDto, 'locks' | 'bridges'>, length: number, opts: { reverse: boolean; from?: number; windows?: Map<string, Window[][]> }, now = Date.now()): Stop[] {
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
  // what is out of service says so by itself, whatever its times
  const out = new Set([...way.locks, ...way.bridges].filter((x) => x.closure && Date.parse(x.closure.from) <= now).map((x) => x.id))
  return stops
    .filter((s) => s.along > 0)
    .sort((a, b) => a.along - b.along)
    .map((s) => {
      const hours = s.ids.filter((id) => !out.has(id)).flatMap((id) => (opts.windows?.get(id) ?? []).map((windows) => ({ id, windows })))
      return hours.length ? { ...s, hours } : s
    })
}
