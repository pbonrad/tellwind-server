import type { Position, RouteRatingWarning } from '../api/schema.gen.ts'
import type { ExpectedBoat, MapBadge } from '../map/BoatMap.tsx'
import { sliceLine } from '../map/geometry.ts'
import { alertShort, type MergedAlert } from './AlertsList.tsx'

/**
 * A passage on its map, whatever made it (out of planned/ in 0.20, so a track shares it with a route): the line by
 * level, an alert's stretches, the alerts a moment lies in, their mark on a badge and the sample nearest a point.
 * `points`: the samples the level and alerts were worked out over, in order along the way (a route's points, a
 * track's timeline); `reverse`: a route sailed from its end (the line is drawn start to end).
 */

/** What a passage's tab gives the page's map (a route's weather since 0.18, a track's tabs since 0.20). */
export interface PassageMap {
  expected: ExpectedBoat | null
  /** The line by how demanding each stretch is (0.18); null: the line as it is. */
  levels: LevelStretch[] | null
  /** The stretches of the alert hovered or tapped, else of those the moment shown lies in (`useAlertMarks`). */
  marked: MarkedStretch[] | null
  /** What the map is to show, a new object per tap on an alert: all of its stretches (2026-12-27). */
  look?: { line: number[][] } | null
  /** The chosen topic's markers along the line (0.18). */
  badges: MapBadge[] | null
  /** The mouse on the line (2026-12-18): the moment there shows, as on the chart; `reach` in m (0.20). */
  onHover: ((at: (Position & { reach?: number }) | null) => void) | null
  /** The moment shown (a route's, 0.21): the one pointed at, else the departure; the wind overlay shows its hour. */
  at?: string | null
}

/** Nothing on the map: the tab is not shown, or has nothing yet. */
export const NO_PASSAGE_MAP: PassageMap = { expected: null, levels: null, marked: null, badges: null, onHover: null }

/** A stretch of the route in one colour: its level (1 … 5), 0 where the forecast does not reach. */
export interface LevelStretch {
  type: 'Feature'
  /** `ahead`: the way still ahead of a boat under way (0.28), dashed as that way always is. */
  properties: { level: number; ahead?: boolean }
  geometry: { type: 'LineString'; coordinates: number[][] }
}

/**
 * The route line by how demanding each stretch is (0.18, owner's decision: for every topic the same): each point's
 * level from half way to the point before to half way to the next, along the route's own line; neighbours of the
 * same level joined. Empty without points.
 */
export function levelStretches(answer: { points: Array<{ along: number; level: number | null }>; reverse: boolean }, line: number[][], length: number): LevelStretch[] {
  const { points } = answer
  const forward = (along: number) => (answer.reverse ? length - along : along)
  const runs: Array<{ level: number; from: number; to: number }> = []
  points.forEach((p, i) => {
    const before = i > 0 ? (points[i - 1]!.along + p.along) / 2 : p.along
    const after = i < points.length - 1 ? (points[i + 1]!.along + p.along) / 2 : p.along
    const level = p.level ?? 0
    const last = runs.at(-1)
    if (last && last.level === level) last.to = after
    else runs.push({ level, from: before, to: after })
  })
  return runs
    .filter((r) => r.to > r.from)
    .map((r) => ({ type: 'Feature', properties: { level: r.level }, geometry: { type: 'LineString', coordinates: sliceLine(line, length, forward(r.from), forward(r.to)) } }))
}

/** An alert's stretch on the map (2026-12-17). */
export interface MarkedStretch {
  type: 'Feature'
  properties: Record<string, never>
  geometry: { type: 'LineString'; coordinates: number[][] }
}

/**
 * The stretch of one alert run on the route's own line (2026-12-17, owner's wish: shown while hovering or after a
 * tap on the alert): from half way to the point before its first point to half way after its last, as the level
 * colours split the line, so a run at one point is still seen. Empty without points.
 */
export function alertStretch(
  answer: { points: Array<{ along: number }>; reverse: boolean },
  w: Pick<RouteRatingWarning, 'fromAlong' | 'toAlong'>,
  line: number[][],
  length: number,
): MarkedStretch[] {
  const span = alertSpan(answer, w)
  if (!span) return []
  const forward = (a: number) => (answer.reverse ? length - a : a)
  return [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: sliceLine(line, length, forward(span.from), forward(span.to)) } }]
}

/** The part of the passage (m from the departure) `alertStretch` marks for a run, null where it marks none. */
export function alertSpan(answer: { points: Array<{ along: number }> }, w: Pick<RouteRatingWarning, 'fromAlong' | 'toAlong'>): { from: number; to: number } | null {
  const along = answer.points.map((p) => p.along)
  if (!along.length) return null
  const i = along.findIndex((a) => a >= w.fromAlong - 0.5)
  const first = i < 0 ? along.length - 1 : i
  let last = along.findLastIndex((a) => a <= w.toAlong + 0.5)
  if (last < first) last = first
  const from = first > 0 ? (along[first - 1]! + along[first]!) / 2 : along[first]!
  const to = last < along.length - 1 ? (along[last]! + along[last + 1]!) / 2 : along[last]!
  return to > from ? { from, to } : null
}

/**
 * The listed alerts (`AlertsList`'s, merged) whose stretch holds a moment under way (2026-12-18, owner's wish: the
 * moment shown says it is in an alert), each with the runs that hold it; none before departure or after arrival.
 */
export function alertsAt(answer: { points: Array<{ along: number }> }, alerts: MergedAlert[], sample: { phase: string; along: number }): Array<{ alert: MergedAlert; runs: RouteRatingWarning[] }> {
  if (sample.phase !== 'passage') return []
  return alerts.flatMap((alert) => {
    const runs = alert.runs.filter((r) => {
      const span = alertSpan(answer, r)
      return span !== null && sample.along >= span.from && sample.along <= span.to
    })
    return runs.length ? [{ alert, runs }] : []
  })
}

/**
 * The alerts a badge's moment lies in, in a few words for screen readers; null in none. No mark on the map's badges
 * since 2026-12-19 (owner's decision: the highlighted stretch and the lit alert row say it; 2026-12-18 they had the
 * alert list's marks).
 */
export function alertLabel(alerts: MergedAlert[]): ExpectedBoat['alert'] {
  return alerts.length ? { label: alerts.map(alertShort).join(', ') } : null
}

/** The passage's sample nearest `along` (m from the departure), null without any. */
export function sampleAlong(timeline: Array<{ phase: string; along: number }>, along: number): number | null {
  let best: number | null = null
  timeline.forEach((s, i) => {
    if (s.phase === 'passage' && (best === null || Math.abs(s.along - along) < Math.abs(timeline[best]!.along - along))) best = i
  })
  return best
}

