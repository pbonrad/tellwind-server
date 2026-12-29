import type { CurrentPlace } from '../api/schema.gen.ts'
import { overlaps, type Rect } from './badgePlacement.ts'

/** The current arrows (owner's decisions 2026-12-27), pure: reading a place's day, how full an arrow is and which fit on the map. */

/** Values a fixed time apart from `start` on. */
export interface Steps {
  start: string
  stepSeconds: number
}
/** m/s towards the east and the north. */
export type Flow = [east: number, north: number]

const KNOT = 1852 / 3600
/** Weaker than this is slack water: a dash, no arrow. */
export const SLACK = 0.2 * KNOT
const MINUTES_10 = 600_000

export const speedOf = (f: Flow) => Math.hypot(f[0], f[1])
/** Where it flows to (rad, true). */
export const directionOf = (f: Flow) => (Math.atan2(f[0], f[1]) + 2 * Math.PI) % (2 * Math.PI)

/** The flow at a time (ms), between two values; null outside them or where one is missing. */
export function flowAt(steps: Steps, place: CurrentPlace, t: number): Flow | null {
  const k = (t - Date.parse(steps.start)) / (steps.stepSeconds * 1000)
  const i = Math.floor(k)
  const at = (n: number): Flow | null => {
    const [e, v] = [place.east[n], place.north[n]]
    return e == null || v == null ? null : [e, v]
  }
  const a = at(i)
  const b = k > i ? at(i + 1) : a
  return a && b && [a[0] + (b[0] - a[0]) * (k - i), a[1] + (b[1] - a[1]) * (k - i)]
}

/** By the tide alone: outside the hours of the forecast. */
export const tideOnly = (place: CurrentPlace, t: number) => !place.forecast || t < Date.parse(place.forecast.from) || t > Date.parse(place.forecast.to)

/**
 * This tide at a time: its strongest current and when, and when it turns (null: not within the values). A tide lasts as long as the
 * water keeps running more or less the way it does.
 */
export function tideAt(steps: Steps, place: CurrentPlace, t: number): { strongest: number; at: number; turns: number | null } | null {
  const now = flowAt(steps, place, t)
  if (!now) return null
  let best = { strongest: speedOf(now), at: t }
  let turns: number | null = null
  for (const way of [-1, 1]) {
    for (let at = t + way * MINUTES_10; ; at += way * MINUTES_10) {
      const f = flowAt(steps, place, at)
      if (!f) break
      if (f[0] * now[0] + f[1] * now[1] <= 0) {
        if (way > 0) turns = at
        break
      }
      if (speedOf(f) > best.strongest) best = { strongest: speedOf(f), at }
    }
  }
  return { ...best, turns }
}

/** The day's current along the way it runs strongest: that way positive, the other way negative. */
export function alongDay(steps: Steps, place: CurrentPlace, from: number, to: number): { main: number; values: { t: number; v: number | null }[] } {
  const all = place.east.map((_, i) => {
    const t = Date.parse(steps.start) + i * steps.stepSeconds * 1000
    return { t, f: flowAt(steps, place, t) }
  }).filter((p) => p.t >= from && p.t <= to)
  const most = all.reduce<Flow>((a, p) => (p.f && speedOf(p.f) > speedOf(a) ? p.f : a), [0, 0])
  return { main: directionOf(most), values: all.map(({ t, f }) => ({ t, v: f && speedOf(f) * (f[0] * most[0] + f[1] * most[1] < 0 ? -1 : 1) })) }
}

interface Pixel {
  x: number
  y: number
}
/** An arrow with its speed beside it (px from the place), whichever way it points. */
const REACH = { left: 20, right: 66, up: 20, down: 20 }
/** Arrows are at least so far apart (px): zoomed out they all say nearly the same, close up the current changes within a short way. */
const APART = { far: 125, close: 100 }
/** Up to the first zoom `far`, from the second on `close`, in between evenly. */
const APART_ZOOM = [10, 11] as const
/** `narrow`: a phone's map has room for few, so always `close`. */
export const apartAt = (zoom: number, narrow = false) => narrow ? APART.close : APART.far - (APART.far - APART.close) * Math.min(1, Math.max(0, (zoom - APART_ZOOM[0]) / (APART_ZOOM[1] - APART_ZOOM[0])))
export const arrowRect = (p: Pixel): Rect => ({ x0: p.x - REACH.left, y0: p.y - REACH.up, x1: p.x + REACH.right, y1: p.y + REACH.down })

/** Which arrows are shown: the first ones first (the strongest), `apart` px from each other, clear of what else is on the map and of its lines, on water. `first`: always (its panel is open). */
export function arrowsThatFit(arrows: (Pixel & { id: string })[], size: { width: number; height: number }, apart: number, taken: Rect[], onLine: (r: Rect) => boolean, first: string | null = null, onWater: (p: Pixel) => boolean = () => true): Set<string> {
  const shown: Pixel[] = []
  const ids = new Set<string>()
  for (const a of [...arrows].sort((x, y) => Number(y.id === first) - Number(x.id === first))) {
    const r = arrowRect(a)
    if (a.id !== first) {
      if (shown.some((o) => Math.hypot(o.x - a.x, o.y - a.y) < apart)) continue
      // those outside count for the distance, so that moving the map changes nothing in it
      const outside = r.x1 < 0 || r.y1 < 0 || r.x0 > size.width || r.y0 > size.height
      if (!outside && (taken.some((o) => overlaps(o, r)) || onLine(r) || !onWater(a))) continue
    }
    shown.push(a)
    ids.add(a.id)
  }
  return ids
}
