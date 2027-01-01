import type { Closure } from '../registers/register.ts'
import type { Passed } from './canals.ts'

/** One suggested route, and what is said of it. */
export interface SuggestedRoute {
  /** round and short: the way round something out of service, and the one through it; or round a coarse survey's slope beside land, and over it. */
  kind: 'recommended' | 'shortest' | 'round' | 'short'
  line: [number, number][]
  /** m */
  length: number
  /** Mapped rocks: how far it keeps from them (m; 0: no clear way), null: they could not be looked up. */
  clearOfRocks: number | null
  /** It goes through an area with entry prohibited: there was no way else. */
  prohibited: boolean
  /** Through one the places asked for do not lie in themselves, as the last resort: another search may know a way round. */
  forced?: boolean
  /** Canals, locks and bridges on it; null: they could not be looked up. */
  passed: Passed | null
}

/** What closes the way: a bridge too low, or a lock not worked for boats passing through or too narrow. */
export interface Blocker {
  kind: 'bridge' | 'lock'
  name: string | null
  clearance: number | null
  /** Out of service now; null: for good. */
  closure: Closure | null
  /** [lon, lat] */
  at: [number, number]
}

/** Why the first route is so long: what closes the shorter way, and how much further round it is (m). */
export interface Detour {
  longer: number
  blockers: Blocker[]
}

/** What on a route is closed: out of service now, or (when looked for) closed for good. */
export function closedOn({ passed }: Pick<SuggestedRoute, 'passed'>): Blocker[] {
  if (!passed) return []
  return [
    ...passed.bridges.filter((b) => b.verdict === 'tooLow' || b.closure).map(({ name, clearance, closure, at }) => ({ kind: 'bridge' as const, name, clearance, closure, at })),
    ...passed.closedLocks.map(({ name, closure, at }) => ({ kind: 'lock' as const, name, clearance: null, closure, at })),
  ]
}

/** By how much a line changes its course, all corners together (degrees). */
export function turning(line: [number, number][]): number {
  const across = Math.cos((line[0]![1] * Math.PI) / 180)
  const courses = line.slice(1).map((b, k) => Math.atan2((b[0] - line[k]![0]) * across, b[1] - line[k]![1]))
  return courses.slice(1).reduce((sum, c, k) => sum + Math.abs(Math.atan2(Math.sin(c - courses[k]!), Math.cos(c - courses[k]!))), 0) * (180 / Math.PI)
}

/** Routes one after the other as one. */
export function together(routes: SuggestedRoute[]): SuggestedRoute {
  const passed = routes.map((r) => r.passed).filter((p) => p !== null)
  const clear = routes.map((r) => r.clearOfRocks).filter((c) => c !== null)
  return {
    kind: 'recommended',
    line: routes.flatMap((r, k) => (k ? r.line.slice(1) : r.line)),
    length: routes.reduce((sum, r) => sum + r.length, 0),
    clearOfRocks: clear.length < routes.length ? null : Math.min(...clear),
    prohibited: routes.some((r) => r.prohibited),
    forced: routes.some((r) => r.forced),
    passed:
      passed.length < routes.length
        ? null
        : {
            canals: passed.reduce((sum, p) => sum + p.canals, 0),
            narrow: passed.reduce((sum, p) => sum + p.narrow, 0),
            locks: passed.flatMap((p) => p.locks),
            bridges: passed.flatMap((p) => p.bridges),
            closedLocks: passed.flatMap((p) => p.closedLocks),
          },
  }
}
