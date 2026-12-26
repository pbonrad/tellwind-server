import type { TideCurve } from '../api/schema.gen.ts'
import { overlaps, type Rect } from './badgePlacement.ts'

/** A tide gauge's day (0.36.0), pure: reading the curve, its axis and which symbols fit on the map. */

/** The height at a time (ms), between two of the curve's; null outside it. */
export function heightAt(curve: TideCurve, t: number): number | null {
  const k = (t - Date.parse(curve.start)) / (curve.stepSeconds * 1000)
  const i = Math.floor(k)
  const [a, b] = [curve.heights[i], curve.heights[k > i ? i + 1 : i]]
  return a === undefined || b === undefined ? null : a + (b - a) * (k - i)
}

/** The next high or low water after a time (ms); the water rises until a high one. */
export const nextTurn = (curve: TideCurve, t: number) => curve.turns.find((x) => Date.parse(x.ts) > t)

/** Lines across the chart, in the unit shown: from 0, or a line below the lowest value, to one above the highest; six at most. */
export function axisTicks(low: number, high: number): number[] {
  const step = [0.5, 1, 2, 5, 10, 20, 50].find((s) => (high - Math.min(0, low)) / s <= 4.6) ?? 100
  const from = Math.min(0, Math.floor(low / step))
  return Array.from({ length: Math.ceil(high / step) - from + 1 }, (_, i) => (from + i) * step)
}

/** Local midnight `days` after the day of a time. */
export function midnight(t: number, days = 0): number {
  const d = new Date(t)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
}

/** The same time of day, `days` later. */
export function daysLater(t: number, days: number): number {
  const d = new Date(t)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

interface Pixel {
  x: number
  y: number
}

/** The symbol's size and how far it stands beside a pin or a bridge's button (px). */
export const SYMBOL = { width: 26, height: 33 }
const BESIDE = 30
const PIN_MIDDLE = 14
/** A pin this near (px) still marks the gauge's harbour. */
const NEAR_PIN = 60
/** Where else a symbol goes when a badge is on its place (px). */
const ASIDE = [[-BESIDE, 0], [BESIDE, 0], [0, -36], [0, 36]] as const

const besidePin = (p: Pixel): [Pixel, Pixel] => [{ x: p.x - BESIDE, y: p.y - PIN_MIDDLE }, { x: p.x + BESIDE, y: p.y - PIN_MIDDLE }]
const rectAt = (p: Pixel): Rect => ({ x0: p.x - SYMBOL.width / 2, y0: p.y - SYMBOL.height / 2, x1: p.x + SYMBOL.width / 2, y1: p.y + SYMBOL.height / 2 })
const pinRect = (p: Pixel): Rect => ({ x0: p.x - 11, y0: p.y - 28, x1: p.x + 11, y1: p.y })

/**
 * Where each symbol goes (px off its place), null for one with no room beside another until the map is zoomed in. One at a pin
 * (its tip at the harbour) moves to its left. Where one of the route's wind badges is (`badges`), it goes beside a pin or a little
 * aside, else it is left out. `first`: never left out (its panel is open).
 */
export function placeSymbols(gauges: (Pixel & { id: string })[], pins: Pixel[], first: string | null = null, badges: Rect[] = []): Map<string, [number, number] | null> {
  const out = new Map<string, [number, number] | null>()
  const taken: Pixel[] = []
  for (const g of [...gauges].sort((a, b) => Number(b.id === first) - Number(a.id === first))) {
    const pin = pins.find((p) => Math.abs(g.x - p.x) < BESIDE && Math.abs(g.y - (p.y - PIN_MIDDLE)) < SYMBOL.height)
    const own = pin ? besidePin(pin)[0] : g
    const free = (at: Pixel) => !taken.some((o) => Math.abs(o.x - at.x) < SYMBOL.width + 2 && Math.abs(o.y - at.y) < SYMBOL.height + 2)
    const offBadges = (at: Pixel) => !badges.some((b) => overlaps(rectAt(at), b))
    const offPins = (at: Pixel) => !pins.some((p) => overlaps(rectAt(at), pinRect(p)))
    let at: Pixel | undefined = own
    if (!free(own)) at = undefined
    else if (!offBadges(own)) {
      const near = pins.filter((p) => Math.hypot(g.x - p.x, g.y - (p.y - PIN_MIDDLE)) < NEAR_PIN).flatMap(besidePin)
      at = [...near, ...ASIDE.map(([x, y]) => ({ x: g.x + x, y: g.y + y }))].find((c) => free(c) && offBadges(c) && offPins(c)) ?? (g.id === first ? own : undefined)
    }
    if (at) taken.push(at)
    out.set(g.id, at ? [Math.round(at.x - g.x), Math.round(at.y - g.y)] : null)
  }
  return out
}
