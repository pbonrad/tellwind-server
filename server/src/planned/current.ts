import type { ForecastSeries } from '../weather/provider.ts'
import type { Clock, Stop } from './pace.ts'
import type { RoutePoint } from './weather.ts'

/**
 * When to leave to have the current with the boat (0.39, owner's decisions 2026-12-29): every quarter of an hour of the forecast as
 * a departure, by the passage's own clock (`pace.ts`), compared with the fastest one of its tide. Checked against the published
 * departure times for the Wadden Sea: at 5 kn 27 of 31 cost at most 15 min more than the fastest here. A route need not be tidal all
 * the way (Lelystad to Texel): lakes count as without a current, so only its tidal part decides, and the lock before it is
 * where the time matters. Where only Open-Meteo's ocean model knows the current it counts too, marked as less certain (`MOST_OCEAN`; owner,
 * 2026-12-31: the graph and the arrival have it, so has the box; how good it is: docs/history.md). Never part
 * of the ranking (owner's decision 2026-12-27: quicker is not better), only a filter. For planning, not for navigation. Pure.
 */

const HOUR = 3_600_000
export const STEP_MS = HOUR / 4
/** Steps of a tide, high water to high water (12.4 h). */
const TIDE = 50
/** Less than this (s) between the slowest and the fastest departure of every tide: the current is not worth a word. */
export const MATTERS_S = 20 * 60
/** With the current: at most this much slower (s) than the tide's fastest, or half of what the tide makes, if that is less. */
export const FAIR_S = 15 * 60
/** Windows no further apart than this many steps are one: the clock works in steps too. */
const GAP = 2
/** More of the way than this with the ocean model's current: what the current does is "about". */
export const MOST_OCEAN = 0.05
/** A lock nearer to where the boat sets out than this (m) says no more than the departure. */
const LOCK_FROM_M = 2 * 1852

export interface CurrentWindow {
  /** The first and the last departure (ms). */
  from: number
  to: number
}

export interface CurrentTimes {
  /** The first departure looked at (ms); each of `longer` is STEP_MS later than the one before. */
  from: number
  /** s longer than the fastest departure of that tide; null: not known. */
  longer: (number | null)[]
  windows: CurrentWindow[]
}

/** Null where the current makes no difference worth a word, or is not known well enough. */
export function currentTimes(clock: Clock, now: number, end: number): CurrentTimes | null {
  if (!clock.current) return null
  const from = Math.ceil(now / STEP_MS) * STEP_MS
  const seconds: (number | null)[] = []
  for (let t = from; t <= end; t += STEP_MS) {
    const p = clock.leave(t)
    // waiting for a lock to be worked is not the current's doing
    seconds.push(p.known > 0 && t + p.seconds * 1000 <= end ? p.seconds - p.stops.reduce((sum, s) => sum + s.wait, 0) : null)
  }
  const longer: (number | null)[] = seconds.map(() => null)
  const limit: number[] = seconds.map(() => 0)
  let most = 0
  // known without a gap; near its ends a whole tide is still looked at, or "now" would only be compared with a turning tide
  for (let a = 0; a < seconds.length; a++) {
    if (seconds[a] === null) continue
    let b = a
    while (b < seconds.length && seconds[b] !== null) b++
    const run = seconds.slice(a, b) as number[]
    if (run.length >= TIDE) {
      run.forEach((s, i) => {
        const first = Math.min(Math.max(0, i - TIDE / 2), run.length - TIDE)
        const tide = run.slice(first, first + TIDE)
        const least = Math.min(...tide)
        const range = Math.max(...tide) - least
        most = Math.max(most, range)
        longer[a + i] = Math.round(s - least)
        limit[a + i] = Math.min(FAIR_S, range / 2)
      })
    }
    a = b
  }
  if (most < MATTERS_S) return null
  const windows: CurrentWindow[] = []
  longer.forEach((s, i) => {
    if (s === null || s > limit[i]!) return
    const t = from + i * STEP_MS
    const last = windows.at(-1)
    if (last && t - last.to <= (GAP + 1) * STEP_MS) last.to = t
    else windows.push({ from: t, to: t })
  })
  return { from, longer, windows }
}

/** With the current at a departure (ms), and how much longer than the tide's fastest (s); null: not known. */
export function currentAt(c: CurrentTimes, depart: number): { fair: boolean; longer: number } | null {
  const longer = c.longer[Math.max(0, Math.floor((depart - c.from) / STEP_MS))]
  return longer == null ? null : { fair: c.windows.some((w) => depart >= w.from && depart < w.to + STEP_MS), longer }
}

/**
 * The last lock before the current begins, m from where the boat sets out: being there in time is what counts, however fast
 * the lake was. Null without one, where the current begins before it, or where the boat sets out beside it.
 */
export function lockBefore(points: RoutePoint[], series: ForecastSeries, stops: Stop[], opts: { reverse: boolean; from: number }): Stop | null {
  const length = points.at(-1)?.along ?? 0
  const tidal = points
    .filter((_, i) => series.points[i]?.some((h) => h?.waterCurrent?.drift != null && h.waterCurrent.set != null))
    .map((p) => (opts.reverse ? length - p.along : p.along) - opts.from)
    .filter((along) => along >= 0)
  if (!tidal.length) return null
  // the point nearest to the lock may already read the water behind it
  const begins = Math.min(...tidal) + length / Math.max(1, points.length - 1)
  return stops.findLast((s) => s.kind === 'lock' && s.along >= LOCK_FROM_M && s.along <= begins) ?? null
}
