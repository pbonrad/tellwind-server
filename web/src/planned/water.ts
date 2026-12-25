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
export function windowsOn(day: Date, windows: WaterWindow[]): Array<{ kind: WaterWindow['kind']; from: number; to: number }> {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const share = (t: number) => Math.min(1, Math.max(0, (t - start) / DAY))
  return windows.map((w) => ({ kind: w.kind, from: share(Date.parse(w.from)), to: share(Date.parse(w.to) + QUARTER) })).filter((w) => w.to > w.from)
}

/** The next departures with enough water, from a time on; else the first ones. */
export function nextEnough(w: RouteWater, after: number): WaterWindow | undefined {
  const enough = w.windows.filter((x) => x.kind === 'enough')
  return enough.find((x) => Date.parse(x.to) >= after) ?? enough[0]
}
