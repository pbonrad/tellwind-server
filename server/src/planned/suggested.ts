import { distances, nearestOn } from '../geo/line.ts'
import type { Passed } from '../routing/canals.ts'
import { closedOn, type SuggestedRoute } from '../routing/suggest.ts'
import type { OnTheWayDto } from '../seamap/on-the-way.ts'
import type { Stop } from './pace.ts'
import { BRIDGE_S, LOCK_S, stopsOf } from './stops.ts'

/** What a suggested route takes, and which of two comes first when one goes through a bridge or lock out of service (owner's decisions 2026-12-27). Pure. */

/** Its stops from "On the way"; without that the search's own counts, each by itself and spread over the way. */
export function suggestedStops(way: Pick<OnTheWayDto, 'locks' | 'bridges'> | null, passed: Passed | null, length: number): Stop[] {
  if (way) return stopsOf(way, length, { reverse: false })
  if (!passed) return []
  const kinds = [...passed.locks.map(() => 'lock' as const), ...passed.bridges.filter((b) => b.verdict === 'mustOpen').map(() => 'bridge' as const)]
  return kinds.map((kind, i) => ({ along: ((i + 1) * length) / (kinds.length + 1), kind, seconds: kind === 'lock' ? LOCK_S : BRIDGE_S, ids: [] }))
}

/** At the planning speed (m/s) with its locks and bridges, without the current: when the boat sets out is not known yet. */
export const secondsTo = (along: number, speed: number, stops: Stop[]): number => along / speed + stops.reduce((sum, s) => (s.along < along ? sum + s.seconds : sum), 0)

/** How far along a line it comes nearest to a place (m). */
function alongTo(line: [number, number][], place: [number, number]): number {
  const along = distances(line)
  let best = { off: Infinity, at: 0 }
  for (let k = 1; k < line.length; k++) {
    const { t, off } = nearestOn(line[k - 1]!, line[k]!, place)
    if (off < best.off) best = { off, at: along[k - 1]! + t * (along[k]! - along[k - 1]!) }
  }
  return best.at
}

/** Whether everything out of service on a route is back before a boat that sets out now gets there. */
export function backInTime(route: Pick<SuggestedRoute, 'line' | 'passed'>, speed: number, stops: Stop[], now: Date): boolean {
  return closedOn(route).every(({ closure, at }) => !!closure?.until && closure.until.getTime() <= now.getTime() + secondsTo(alongTo(route.line, at), speed, stops) * 1000)
}
