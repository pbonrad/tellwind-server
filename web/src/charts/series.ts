import type { Series } from '../api/schema.gen.ts'

/**
 * Chart data: x in Unix seconds, one y array per series (null = no value, the line breaks). For
 * linear values also `<path>:min` and `<path>:max` (the interval's range, drawn as a band).
 */
export interface ChartData {
  x: number[]
  y: Record<string, (number | null)[]>
  /** Where the boat was at each x ([latitude, longitude]; null in a break or without a fix), when the server sent them. */
  positions?: Array<[number, number] | null>
}

export const minKey = (path: string) => `${path}:min`
export const maxKey = (path: string) => `${path}:max`

/** Pauses longer than this (and longer than 3 time steps) break the line instead of bridging it. */
export const GAP_SECONDS = 15 * 60

/**
 * The server's series → chart data: values converted for display (`convert`, per path: e.g. m/s → kn),
 * and a break (nulls) inserted wherever the boat sent nothing for a while, so an offline night
 * isn't drawn as a straight line.
 */
export function toChartData(series: Series, paths: string[], convert: (v: number, path: string) => number): ChartData {
  const step = series.bucketSeconds
  const gap = Math.max(GAP_SECONDS, 3 * step)
  // each output column and where it comes from: the averages, and min/max where the server sent them
  const sources: Array<[string, Array<number | null> | undefined, string]> = []
  for (const p of paths) {
    sources.push([p, series.values[p], p])
    if (series.min?.[p]) sources.push([minKey(p), series.min[p], p])
    if (series.max?.[p]) sources.push([maxKey(p), series.max[p], p])
  }
  const x: number[] = []
  const y: Record<string, (number | null)[]> = Object.fromEntries(sources.map(([k]) => [k, []]))
  const positions: Array<[number, number] | null> = []
  let prev: number | undefined
  series.ts.forEach((ts, i) => {
    const t = Date.parse(ts) / 1000
    if (prev !== undefined && t - prev > gap) {
      x.push(prev + 1)
      for (const [k] of sources) y[k]!.push(null)
      positions.push(null)
    }
    x.push(t)
    const p = series.positions?.[i]
    positions.push(p && p.length === 2 ? [p[0]!, p[1]!] : null)
    for (const [k, values, path] of sources) {
      const v = values?.[i]
      y[k]!.push(v === null || v === undefined || !Number.isFinite(v) ? null : convert(v, path))
    }
    prev = t
  })
  return series.positions ? { x, y, positions } : { x, y }
}

/** True when a series has at least one value (series without any are left out of the chart). */
export const hasValues = (values: (number | null)[] | undefined) => !!values?.some((v) => v !== null)

export type RangeKey = 'track' | '6h' | '24h'

/**
 * The time window of a range. `track`: the shown track (to now while under way); `6h` / `24h`:
 * back from now, or from the newest snapshot when that lies ahead (the simulator's fast clock).
 */
export function rangeWindow(
  range: RangeKey,
  now: Date,
  newest: string | null | undefined,
  track: { start: string; end: string; underway: boolean } | null,
): { from: Date; to: Date } {
  const latest = newest ? Math.max(now.getTime(), Date.parse(newest)) : now.getTime()
  if (range === 'track' && track) {
    const from = Date.parse(track.start)
    const to = track.underway ? Math.max(latest, Date.parse(track.end)) : Date.parse(track.end)
    return { from: new Date(from), to: new Date(to + 1000) } // `to` is exclusive
  }
  const hours = range === '24h' ? 24 : 6
  return { from: new Date(latest - hours * 3_600_000), to: new Date(latest + 1000) }
}
