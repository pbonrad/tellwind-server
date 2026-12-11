import type { MultiLineString, Position, RouteWeather, RouteWeatherFlags, RouteWeatherPoint } from '../api/schema.gen.ts'
import { bearingBetween, distanceBetween } from '../map/geometry.ts'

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

export const isMarked = (f: RouteWeatherFlags) => f.gusts || f.thunder || f.againstCurrent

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

/** The point at `d` (m from the start) along the line. */
function pointAt(line: number[][], cum: number[], d: number): number[] {
  const found = cum.findIndex((c) => c >= d)
  if (found < 0) return line.at(-1)!
  const i = Math.max(1, found)
  const [a, b] = [line[i - 1]!, line[i]!]
  const span = cum[i]! - cum[i - 1]!
  const f = span > 0 ? (d - cum[i - 1]!) / span : 0
  return [a[0]! + f * (b[0]! - a[0]!), a[1]! + f * (b[1]! - a[1]!)]
}

/** The part of a line from `from` to `to` (m from its start), following its bends. */
export function sliceLine(line: number[][], length: number, from: number, to: number): number[][] {
  const cum = cumulative(line, length)
  const [a, b] = [Math.max(0, Math.min(from, to)), Math.min(length, Math.max(from, to))]
  const inner = line.filter((_, i) => cum[i]! > a && cum[i]! < b)
  return [pointAt(line, cum, a), ...inner, pointAt(line, cum, b)]
}

/**
 * The stretches of the route around marked points (gusts, thunder, wind against current): from half way to the
 * point before to half way to the next, along the route's own line. Null when nothing is marked.
 */
export function markedStretches(answer: Pick<RouteWeather, 'points' | 'distance' | 'reverse'>, line: number[][], length: number): MultiLineString | null {
  const { points } = answer
  // `along` counts from the departure; the line runs from the route's start
  const forward = (p: RouteWeatherPoint) => (answer.reverse ? length - p.along : p.along)
  const parts: number[][][] = []
  points.forEach((p, i) => {
    if (!isMarked(p.flags)) return
    const before = i > 0 ? (points[i - 1]!.along + p.along) / 2 : p.along
    const after = i < points.length - 1 ? (points[i + 1]!.along + p.along) / 2 : p.along
    if (after - before <= 0) return
    const fwd = (along: number) => forward({ ...p, along })
    parts.push(sliceLine(line, length, fwd(before), fwd(after)))
  })
  return parts.length ? { type: 'MultiLineString', coordinates: parts } : null
}

/** The outlined boat at a table row: its position, heading for the next point. */
export function expectedAt(points: RouteWeatherPoint[], i: number): { position: Position; direction: number | null } | null {
  const p = points[i]
  if (!p) return null
  const [a, b] = i < points.length - 1 ? [p, points[i + 1]!] : [points[i - 1] ?? p, p]
  const direction = a === b ? null : bearingBetween(a.position.latitude, a.position.longitude, b.position.latitude, b.position.longitude)
  return { position: p.position, direction }
}

/** The passage's extremes (owner's wish): lowest and highest wind, highest gust and waves, from each point's weather
 * when the boat passes it (so not the hours before or after); null without any weather. */
export interface PassageExtremes {
  windMin: number | null
  windMax: number | null
  gustMax: number | null
  waveMax: number | null
}
export function passageExtremes(points: RouteWeatherPoint[]): PassageExtremes | null {
  const weather = points.flatMap((p) => (p.weather ? [p.weather] : []))
  if (!weather.length) return null
  const values = (pick: (w: (typeof weather)[number]) => number | null) => weather.map(pick).filter((v): v is number => v !== null)
  const [wind, gusts, waves] = [values((w) => w.windSpeed), values((w) => w.windGust), values((w) => w.waveHeight)]
  return {
    windMin: wind.length ? Math.min(...wind) : null,
    windMax: wind.length ? Math.max(...wind) : null,
    gustMax: gusts.length ? Math.max(...gusts) : null,
    waveMax: waves.length ? Math.max(...waves) : null,
  }
}

/** The forecast stops before the boat gets there: the time of the first point without weather, else null. */
export const forecastStopsAt = (points: RouteWeatherPoint[]): string | null => points.find((p) => p.weather === null)?.ts ?? null

/**
 * The table's rows: the first point of each forecast hour (more would repeat the same values), the arrival, and
 * any point whose marks differ from the row before. Indexes into `points`.
 */
export function tableRows(points: RouteWeatherPoint[]): number[] {
  const rows: number[] = []
  const key = (p: RouteWeatherPoint) => `${p.flags.gusts}${p.flags.thunder}${p.flags.againstCurrent}`
  points.forEach((p, i) => {
    const last = rows.length ? points[rows.at(-1)!]! : undefined
    if (!last || i === points.length - 1 || (p.weather?.ts ?? null) !== (last.weather?.ts ?? null) || key(p) !== key(last)) rows.push(i)
  })
  return rows
}
