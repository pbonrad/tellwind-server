import { KNOT } from '../tracks/params.ts'
import type { RatingDto, RatingSetByDto, RatingWarningDto, RatingWarningKind } from '../weather/rating.ts'

/** What was told about the passage under way (`boat_alerts.passage`). */
export interface PassageState {
  routeId: string
  reverse: boolean
  /** The highest level told on it. */
  level: number
  /** Every alert told on it: each once, so a forecast going back and forth stays quiet. */
  kinds: RatingWarningKind[]
  /** The strongest wind and gusts told on it (m/s); missing in a state stored before they were kept. */
  peaks?: Peaks
}

type Peaks = Partial<Record<'wind' | 'gusts', number>>

/** Wind or gusts this much above those told are news at the same level too (m/s; owner's decision 2026-12-24). */
export const STRONGER_BY = 8 * KNOT

/**
 * The alerts worth a notification under way (owner's decision 2026-12-19). Not rain, nor the sailing notes (upwind,
 * little wind): those are in the outlook only.
 */
const TOLD: ReadonlySet<RatingWarningKind> = new Set(['wind', 'sea', 'gusts', 'thunder', 'windAgainstTide', 'shortChop', 'visibility', 'darkArrival'])
// in the twilight after sunset it is still light enough to come in
const told = (w: RatingWarningDto) => TOLD.has(w.kind) && !(w.kind === 'darkArrival' && w.afterDusk === false)

export type PassageNews =
  | { kind: 'outlook'; warnings: RatingWarningDto[] }
  /**
   * `raised`: the level is above every one told before; `warnings`: first those that set it (raised), then wind or gusts
   * much stronger than told, then the new alerts.
   */
  | { kind: 'worse'; raised: boolean; warnings: RatingWarningDto[] }

/** The strongest wind and gusts among the alerts. */
function peaksOf(warnings: RatingWarningDto[]): Peaks {
  const out: Peaks = {}
  for (const { kind, peak } of warnings) if ((kind === 'wind' || kind === 'gusts') && peak !== null) out[kind] = Math.max(out[kind] ?? 0, peak)
  return out
}

/** Whether an alert is about what set the level. */
function sets(by: RatingSetByDto | null, { kind }: RatingWarningDto): boolean {
  if (!by) return false
  return (kind === 'wind' && by.wind !== null) || (kind === 'gusts' && by.gust !== null) || (kind === 'sea' && by.waveHeight !== null) || kind === by.broken
}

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
  const peaks = peaksOf(matters)
  if (!prev || prev.routeId !== routeId || prev.reverse !== reverse) {
    return { state: { routeId, reverse, level: rating.level, kinds, peaks }, news: { kind: 'outlook', warnings: rating.warnings } }
  }
  const raised = rating.level > prev.level
  const fresh = matters.filter((w) => !prev.kinds.includes(w.kind))
  // told without its peak (a state stored before peaks were kept): today's counts as told
  const before: Peaks = { ...peaks, ...prev.peaks }
  const stronger = matters.filter(({ kind }) => (kind === 'wind' || kind === 'gusts') && peaks[kind]! - before[kind]! >= STRONGER_BY - 1e-6)
  const setters = raised ? matters.filter((w) => sets(rating.setBy, w)) : []
  const reasons = raised && !setters.length ? matters.filter((w) => w.counts) : setters
  const warnings = [...new Set([...reasons, ...stronger, ...fresh])]
  // only what is told now moves the peaks: a wind rising a little at every look is told once it adds up
  const toldPeaks: Peaks = { ...before }
  for (const [kind, peak] of Object.entries(peaksOf(warnings)) as Array<[keyof Peaks, number]>) toldPeaks[kind] = Math.max(toldPeaks[kind] ?? 0, peak)
  const state: PassageState = {
    routeId,
    reverse,
    level: Math.max(prev.level, rating.level),
    kinds: [...new Set([...prev.kinds, ...kinds])],
    peaks: toldPeaks,
  }
  if (!raised && !warnings.length) return { state, news: null }
  return { state, news: { kind: 'worse', raised, warnings } }
}
