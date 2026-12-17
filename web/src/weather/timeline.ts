import type { RouteRatingWarning } from '../api/schema.gen.ts'
import { isSailingNote, topicOfWarning, type Topic } from './topics.ts'

/**
 * A passage's moments, whatever made them (0.18.1, maintainer review C2: out of planned/, for tracks too in 0.19): the
 * alerts' hours, the marker places and the moment nearest a time.
 */

/** What these helpers read of a timeline sample. */
export interface TimelineSample {
  ts: string
  phase: 'before' | 'passage' | 'after'
}

/** Half an hour either side of an alert's run: its samples are an hour apart. */
const ALERT_PAD_MS = 1_800_000

/**
 * The hours a topic's alerts cover (ms, ± half an hour): the one thing the alert colour marks on the charts, in the
 * table and on the map's badges (0.18, replacing 0.16's marked gusts, thunder and wind against current).
 */
export function alertWindows(warnings: RouteRatingWarning[], topic: Topic, notes = false): Array<[number, number]> {
  return warnings
    .filter((w) => topicOfWarning(w.kind) === topic && isSailingNote(w.kind) === notes)
    .map((w) => [Date.parse(w.from) - ALERT_PAD_MS, Date.parse(w.to) + ALERT_PAD_MS])
}

/** The hours the topic's sailing notes cover (a beat, too little wind; 2026-12-17): shaded calm on the charts only. */
export const noteWindows = (warnings: RouteRatingWarning[], topic: Topic) => alertWindows(warnings, topic, true)

/** Whether a time lies in one of the windows. */
export function inWindows(windows: Array<[number, number]>, ts: string): boolean {
  const at = Date.parse(ts)
  return windows.some(([a, b]) => a <= at && at <= b)
}

/** Hours sailed between two markers at least, and markers at most (0.18, owner's decisions; to be judged on screenshots). */
export const MARKER_HOURS = 2
export const MAX_MARKERS = 12

/**
 * The marker places along the passage (0.18): the table's rows and, later, the map's markers. They depend only on
 * the route, the departure and the speed, never on the topic: the departure, then one every MARKER_HOURS sailed
 * (more apart on a long passage, so there are at most MAX_MARKERS), and the arrival. Indexes into `timeline` (its
 * passage samples, the departure's and the arrival's own included), in order.
 */
export function markerSamples(answer: { depart: string; arrive: string; timeline: TimelineSample[] }): number[] {
  const passage = answer.timeline.flatMap((s, i) => (s.phase === 'passage' ? [i] : []))
  if (!passage.length) return []
  const [depart, arrive] = [Date.parse(answer.depart), Date.parse(answer.arrive)]
  const hours = (arrive - depart) / 3_600_000
  const every = Math.max(MARKER_HOURS, Math.ceil(hours / (MAX_MARKERS - 1)))
  const nearest = (at: number) =>
    passage.reduce((best, i) =>
      Math.abs(Date.parse(answer.timeline[i]!.ts) - at) < Math.abs(Date.parse(answer.timeline[best]!.ts) - at) ? i : best,
    )
  const picks = [passage[0]!]
  // not closer to the arrival than half a step: it has a marker of its own
  for (let k = 1; k * every <= hours - every / 2; k++) picks.push(nearest(depart + k * every * 3_600_000))
  picks.push(passage.at(-1)!)
  return [...new Set(picks)].sort((x, y) => x - y)
}

/** The timeline's sample nearest a time, null without any. */
export function nearestSample(timeline: Array<{ ts: string }>, ts: string): number | null {
  const at = Date.parse(ts)
  let best: number | null = null
  timeline.forEach((s, i) => {
    if (best === null || Math.abs(Date.parse(s.ts) - at) < Math.abs(Date.parse(timeline[best]!.ts) - at)) best = i
  })
  return best
}
