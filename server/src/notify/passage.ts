import type { RatingDto, RatingWarningDto, RatingWarningKind } from '../weather/rating.ts'

/** What was told about the passage under way (`boat_alerts.passage`). */
export interface PassageState {
  routeId: string
  reverse: boolean
  /** The highest level told on it. */
  level: number
  /** Every alert told on it: each once, so a forecast going back and forth stays quiet. */
  kinds: RatingWarningKind[]
}

/**
 * The alerts worth a notification under way (owner's decision 2026-12-19). Not rain, nor the sailing notes (upwind,
 * little wind): those are in the outlook only.
 */
const TOLD: ReadonlySet<RatingWarningKind> = new Set(['wind', 'sea', 'gusts', 'thunder', 'windAgainstTide', 'shortChop', 'visibility', 'darkArrival'])
// in the twilight after sunset it is still light enough to come in
const told = (w: RatingWarningDto) => TOLD.has(w.kind) && !(w.kind === 'darkArrival' && w.afterDusk === false)

export type PassageNews =
  | { kind: 'outlook'; warnings: RatingWarningDto[] }
  /** `raised`: the level is above every one told before; `warnings`: the new alerts, else (raised) those that set it. */
  | { kind: 'worse'; raised: boolean; warnings: RatingWarningDto[] }

/**
 * What to tell about the passage ahead after what was told before (none, or for another destination: the outlook), and
 * the state to keep. Pure. Only worse is news: easing never is.
 */
export function passageNews(
  prev: PassageState | null,
  now: { routeId: string; reverse: boolean; rating: RatingDto & { level: number } },
): { state: PassageState; news: PassageNews | null } {
  const { routeId, reverse, rating } = now
  const matters = rating.warnings.filter(told)
  const kinds = [...new Set(matters.map((w) => w.kind))]
  if (!prev || prev.routeId !== routeId || prev.reverse !== reverse) {
    return { state: { routeId, reverse, level: rating.level, kinds }, news: { kind: 'outlook', warnings: rating.warnings } }
  }
  const raised = rating.level > prev.level
  const fresh = matters.filter((w) => !prev.kinds.includes(w.kind))
  const state = { routeId, reverse, level: Math.max(prev.level, rating.level), kinds: [...new Set([...prev.kinds, ...kinds])] }
  if (!raised && !fresh.length) return { state, news: null }
  return { state, news: { kind: 'worse', raised, warnings: fresh.length ? fresh : matters.filter((w) => w.counts) } }
}
