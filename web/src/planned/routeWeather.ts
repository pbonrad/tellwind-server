import type { Position, RouteRatingWarning, RouteWeather, RouteWeatherPoint } from '../api/schema.gen.ts'
import { bearingBetween, distanceBetween } from '../map/geometry.ts'
import { topicOfWarning, type Topic } from '../weather/topics.ts'

/** The choices on the route page (not saved). `depart` null = now. */
export interface RouteWeatherChoice {
  reverse: boolean
  depart: string | null
  /** m/s */
  speed: number
}

/** The query of `getRouteWeather` for a choice. */
export function routeWeatherQuery(c: RouteWeatherChoice): {
  reverse: boolean
  speed: number
  depart?: string
} {
  return {
    reverse: c.reverse,
    speed: Math.round(c.speed * 1e4) / 1e4,
    ...(c.depart ? { depart: c.depart } : {}),
  }
}

/** Half an hour either side of an alert's run: its samples are an hour apart. */
const ALERT_PAD_MS = 1_800_000

/**
 * The hours a topic's alerts cover (ms, ± half an hour): the one thing the alert colour marks on the charts, in the
 * table and on the map's badges (0.18, replacing 0.16's marked gusts, thunder and wind against current).
 */
export function alertWindows(warnings: RouteRatingWarning[], topic: Topic): Array<[number, number]> {
  return warnings.filter((w) => topicOfWarning(w.kind) === topic).map((w) => [Date.parse(w.from) - ALERT_PAD_MS, Date.parse(w.to) + ALERT_PAD_MS])
}

/** Whether a time lies in one of the windows. */
export function inWindows(windows: Array<[number, number]>, ts: string): boolean {
  const at = Date.parse(ts)
  return windows.some(([a, b]) => a <= at && at <= b)
}

/** Cumulative distances along a line ([lon, lat]), scaled to `length` (the route's stored length). */
function cumulative(line: number[][], length: number): number[] {
  const cum = [0]
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!]
    cum.push(cum[i - 1]! + distanceBetween(a[1]!, a[0]!, b[1]!, b[0]!))
  }
  const total = cum.at(-1)!
  return total > 0 ? cum.map((d) => (d * length) / total) : cum
}

/** The longitude a fraction `f` of the way from `a` to `b`, the short way round across the 180° meridian (0.18.1). */
export function lonBetween(a: number, b: number, f: number): number {
  // only where it crosses: exact otherwise (a modulo would move 10.15 to 10.149999…)
  const delta = b - a > 180 ? b - a - 360 : b - a < -180 ? b - a + 360 : b - a
  const lon = a + f * delta
  return lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon
}

/** The point at `d` (m from the start) along the line. */
function pointAt(line: number[][], cum: number[], d: number): number[] {
  const found = cum.findIndex((c) => c >= d)
  if (found < 0) return line.at(-1)!
  const i = Math.max(1, found)
  const [a, b] = [line[i - 1]!, line[i]!]
  const span = cum[i]! - cum[i - 1]!
  const f = span > 0 ? (d - cum[i - 1]!) / span : 0
  return [lonBetween(a[0]!, b[0]!, f), a[1]! + f * (b[1]! - a[1]!)]
}

/** The part of a line from `from` to `to` (m from its start), following its bends. */
export function sliceLine(line: number[][], length: number, from: number, to: number): number[][] {
  const cum = cumulative(line, length)
  const [a, b] = [Math.max(0, Math.min(from, to)), Math.min(length, Math.max(from, to))]
  const inner = line.filter((_, i) => cum[i]! > a && cum[i]! < b)
  return [pointAt(line, cum, a), ...inner, pointAt(line, cum, b)]
}

/** A stretch of the route in one colour: its level (1 … 5), 0 where the forecast does not reach. */
export interface LevelStretch {
  type: 'Feature'
  properties: { level: number }
  geometry: { type: 'LineString'; coordinates: number[][] }
}

/**
 * The route line by how demanding each stretch is (0.18, owner's decision: for every topic the same): each point's
 * level from half way to the point before to half way to the next, along the route's own line; neighbours of the
 * same level joined. Empty without points.
 */
export function levelStretches(answer: Pick<RouteWeather, 'points' | 'reverse'>, line: number[][], length: number): LevelStretch[] {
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

/**
 * Where the boat is `along` m from the departure, on the route's own line (0.17: the forecast points lie up to a few
 * nm apart, so a straight line between them cuts corners), heading the way it sails there.
 */
export function positionAlong(reverse: boolean, line: number[][], length: number, along: number): { position: Position; direction: number | null } {
  const cum = cumulative(line, length)
  const d = Math.max(0, Math.min(length, reverse ? length - along : along))
  const [lon, lat] = pointAt(line, cum, d)
  // the segment the point lies on (the first one with any length from there)
  const found = cum.findIndex((c) => c >= d)
  let i = found < 0 ? line.length - 1 : Math.max(1, found)
  while (i < line.length - 1 && cum[i]! - cum[i - 1]! <= 0) i++
  const [a, b] = [line[i - 1]!, line[i]!]
  const bearing = a[0] === b[0] && a[1] === b[1] ? null : bearingBetween(a[1]!, a[0]!, b[1]!, b[0]!)
  const direction = bearing === null ? null : reverse ? (bearing + Math.PI) % (2 * Math.PI) : bearing
  return { position: { latitude: lat!, longitude: lon! }, direction }
}

/** The forecast stops before the boat gets there: the time of the first point without weather, else null. */
export const forecastStopsAt = (points: RouteWeatherPoint[]): string | null => points.find((p) => p.weather === null)?.ts ?? null

/** Hours sailed between two markers at least, and markers at most (0.18, owner's decisions; to be judged on screenshots). */
export const MARKER_HOURS = 2
export const MAX_MARKERS = 12

/**
 * The marker places along the passage (0.18): the table's rows and, later, the map's markers. They depend only on
 * the route, the departure and the speed, never on the topic: the departure, then one every MARKER_HOURS sailed
 * (more apart on a long passage, so there are at most MAX_MARKERS), and the arrival. Indexes into `timeline` (its
 * passage samples, the departure's and the arrival's own included), in order.
 */
export function markerSamples(answer: Pick<RouteWeather, 'depart' | 'arrive' | 'timeline'>): number[] {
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
export function nearestSample(timeline: RouteWeather['timeline'], ts: string): number | null {
  const at = Date.parse(ts)
  let best: number | null = null
  timeline.forEach((s, i) => {
    if (best === null || Math.abs(Date.parse(s.ts) - at) < Math.abs(Date.parse(timeline[best]!.ts) - at)) best = i
  })
  return best
}
