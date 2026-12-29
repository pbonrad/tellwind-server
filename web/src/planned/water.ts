import type { RouteWater } from '../api/schema.gen.ts'

/** Departures are a quarter of an hour apart, as the server's `STEP_MS`. */
export const QUARTER = 900_000
const DAY = 86_400_000

export type WaterKind = 'enough' | 'tight' | 'shallow'
export type WaterWindow = RouteWater['windows'][number]

/** The water at a departure; null: past the week looked at, or not known. As the server's `waterAt`, but "now" counts as its first quarter. */
export function waterAt(w: RouteWater | undefined, depart: number): WaterKind | null {
  if (w?.status !== 'ready' || w.always || depart > Date.parse(w.to)) return null
  const at = Math.max(depart, Date.parse(w.from))
  return w.windows.find((x) => at >= Date.parse(x.from) && at < Date.parse(x.to) + QUARTER)?.kind ?? 'shallow'
}

/** The same whenever the boat leaves (deep water, a lake, also one too shallow): the departure makes no difference. */
export const alwaysAlike = (w: RouteWater): boolean => !!w.always || (w.windows.length === 1 && w.windows[0]!.from === w.from && w.windows[0]!.to === w.to)

/** The windows on one local day, as shares of it (0..1). `day`: any time on it. */
export function windowsOn(day: Date, windows: WaterPart[]): Array<{ kind: WaterPart['kind']; from: number; to: number }> {
  return windowsFrom(new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime(), windows)
}

/** The same for the 24 hours from `start` (ms). */
export function windowsFrom<K extends string>(start: number, windows: Array<{ kind: K; from: string; to: string }>): Array<{ kind: K; from: number; to: number }> {
  const share = (t: number) => Math.min(1, Math.max(0, (t - start) / DAY))
  return windows.map((w) => ({ kind: w.kind, from: share(Date.parse(w.from)), to: share(Date.parse(w.to) + QUARTER) })).filter((w) => w.to > w.from)
}

/**
 * Where the card's 24 hours begin (ms) for a departure: the hour it is now, never the past (owner, 2026-12-27: at 23:00 the
 * day was no use); a later departure is on the next 24 hours, and so on, so that the bar stands still while the time is stepped.
 */
export function barStart(w: Pick<RouteWater, 'from'>, at: number): number {
  // the first departure looked at is the quarter after now
  const first = new Date(Date.parse(w.from) - QUARTER + 1).setMinutes(0, 0, 0)
  return first + Math.max(0, Math.floor((at - first) / DAY)) * DAY
}

/** What the best departures make do with where none has enough, as the server's `settlesFor`. */
export const settlesFor = (w: Pick<RouteWater, 'windows' | 'most'>): 'tight' | 'most' | null =>
  w.windows.length ? (w.windows.some((x) => x.kind === 'enough') ? null : 'tight') : w.most.length ? 'most' : null

/** A part of the day's bar: departures with enough, just enough, or (where there is neither all week) the most water. */
export interface WaterPart {
  kind: WaterWindow['kind'] | 'most'
  from: string
  to: string
}
export const partsOf = (w: RouteWater): WaterPart[] => [...w.windows, ...w.most.map(({ from, to }) => ({ kind: 'most' as const, from, to }))]

/** The next departures with enough water, from a time on; else the first ones. Just enough where there is no better all week. */
export function nextEnough(w: RouteWater, after: number): WaterWindow | undefined {
  const kind = settlesFor(w) ?? 'enough'
  const enough = w.windows.filter((x) => x.kind === kind)
  return enough.find((x) => Date.parse(x.to) >= after) ?? enough[0]
}

/** The next departures with the most water where there is never enough; undefined while the chosen one is among them. */
export function nextMost(w: RouteWater, at: number): RouteWater['most'][number] | undefined {
  const next = w.most.find((x) => at < Date.parse(x.to) + QUARTER) ?? w.most[0]
  return next && at >= Date.parse(next.from) && at < Date.parse(next.to) + QUARTER ? undefined : next
}
