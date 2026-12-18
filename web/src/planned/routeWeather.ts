import type { RouteRatingWarning, RouteWeather, RouteWeatherPoint } from '../api/schema.gen.ts'
import { sliceLine } from '../map/geometry.ts'
import type { MergedAlert } from '../weather/AlertsList.tsx'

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
  answer: Pick<RouteWeather, 'points' | 'reverse'>,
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
export function alertSpan(answer: Pick<RouteWeather, 'points'>, w: Pick<RouteRatingWarning, 'fromAlong' | 'toAlong'>): { from: number; to: number } | null {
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
export function alertsAt(answer: Pick<RouteWeather, 'points'>, alerts: MergedAlert[], sample: { phase: string; along: number }): Array<{ alert: MergedAlert; runs: RouteRatingWarning[] }> {
  if (sample.phase !== 'passage') return []
  return alerts.flatMap((alert) => {
    const runs = alert.runs.filter((r) => {
      const span = alertSpan(answer, r)
      return span !== null && sample.along >= span.from && sample.along <= span.to
    })
    return runs.length ? [{ alert, runs }] : []
  })
}

/** The forecast stops before the boat gets there: the time of the first point without weather, else null. */
export const forecastStopsAt = (points: RouteWeatherPoint[]): string | null => points.find((p) => p.weather === null)?.ts ?? null
