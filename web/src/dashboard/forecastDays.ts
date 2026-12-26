import type { ForecastStep, WeatherNow } from '../api/schema.gen.ts'
import { dayKey } from '../format/time.ts'

/** The forecast's data side: its days, the rain in each 3 hours of a day, and the small curves' paths. */

export const HOUR = 3_600_000
/** A forecast step's length: rain, gusts and the chance of rain are those of the 3 hours up to it. */
const STEP = 3 * HOUR

export const maxOf = (values: Array<number | null>) => {
  const v = values.filter((x): x is number => x !== null)
  return v.length ? Math.max(...v) : null
}
export const minOf = (values: Array<number | null>) => {
  const v = values.filter((x): x is number => x !== null)
  return v.length ? Math.min(...v) : null
}

/** Rain and snow of a step's 3 hours (mm). */
export const rainOf = (s: ForecastStep) => (s.rain3h === null && s.snow3h === null ? null : (s.rain3h ?? 0) + (s.snow3h ?? 0))

/** The weather now as a step, before the forecast's first. */
export function nowStep(current: WeatherNow['current'], now: Date): ForecastStep {
  return {
    ts: now.toISOString(),
    temperature: current.temperature,
    windSpeed: current.windSpeed,
    windDirection: current.windDirection,
    windGust: current.windGust,
    pressure: current.pressure,
    humidity: current.humidity,
    clouds: current.clouds,
    precipitation: null,
    rain3h: null,
    snow3h: null,
    conditionId: current.conditionId,
    condition: current.condition,
    description: current.description,
    icon: current.icon,
    waveHeight: current.waves?.height ?? null,
    waveDirection: current.waves?.direction ?? null,
    wavePeriod: current.waves?.period ?? null,
  }
}

/** The local time of day in hours (13.5 = half past one). */
function localHour(ts: string | number | Date, timeZone?: string): number {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(ts)).split(':')
  return Number(h) + Number(m) / 60
}

/** The local midnight a time's day starts at (an hour off on the two days the clocks change). */
export const dayStart = (ts: string, timeZone?: string) => Date.parse(ts) - localHour(ts, timeZone) * HOUR

export interface RainCell {
  amount: number | null
  chance: number | null
  now: boolean
}
export interface Day {
  key: string
  /** Its first step; today: now. */
  ts: string
  today: boolean
  steps: ForecastStep[]
  /** Its eight 3-hour parts from midnight; null where nothing is forecast. */
  rain: RainCell[]
}

/**
 * Today with its past (`earlier`, all steps up to now) and the weather now, then the days ahead; the last one is often a few hours only
 * and is left out. Rain counts for the day it falls on, not for the step it is reported at (the evening's rain comes
 * with the step at midnight).
 */
export function forecastDays(ahead: ForecastStep[], present: ForecastStep | null, now: Date, timeZone?: string, earlier: ForecastStep[] = []): Day[] {
  const today = dayKey(now, timeZone)
  const days = new Map<string, Day>()
  const begun = [...earlier.filter((s) => dayKey(s.ts, timeZone) === today), ...(present ? [present] : [])]
  const add = (key: string, ts: string, steps: ForecastStep[]) =>
    days.set(key, { key, ts, today: key === today, steps, rain: Array.from({ length: 8 }, () => ({ amount: null, chance: null, now: false })) })
  if (begun.length) add(today, now.toISOString(), begun)
  for (const s of ahead) {
    const key = dayKey(s.ts, timeZone)
    const day = days.get(key)
    if (day) day.steps.push(s)
    else add(key, key === today ? now.toISOString() : s.ts, [s])
  }
  const cell = (at: number) => days.get(dayKey(new Date(at), timeZone))?.rain[Math.floor(localHour(at, timeZone) / 3)]
  const pour = (s: ForecastStep, at: number, chance: number | null) => {
    const c = cell(at)
    if (!c) return
    c.amount = maxOf([c.amount, rainOf(s)]) === null ? null : (c.amount ?? 0) + (rainOf(s) ?? 0)
    c.chance = maxOf([c.chance, chance])
  }
  // what has fallen counts for the amount; a chance is only one while it is still ahead
  for (const s of earlier) pour(s, Date.parse(s.ts) - STEP / 2, null)
  for (const s of ahead) pour(s, Math.max(Date.parse(s.ts) - STEP / 2, now.getTime()), s.precipitation)
  const current = cell(now.getTime())
  if (current) current.now = true
  return [...days.values()].filter((d) => d.today || d.steps.length >= 4)
}

/** One step around midday stands for the day's weather (icon, words); today one still ahead, like the chance of rain beside it. */
export const middayOf = (day: Day, timeZone?: string): ForecastStep => {
  const off = (s: ForecastStep) => Math.abs(localHour(s.ts, timeZone) - 13)
  const left = day.steps.filter((s) => s.ts >= day.ts)
  return (left.length ? left : day.steps).reduce((best, s) => (off(s) < off(best) ? s : best))
}

/** A point of a small curve: x in % of its box, the value (and gust) in SI. */
export interface CurvePoint {
  x: number
  value: number | null
  gust: number | null
}
const n = (v: number) => Number(v.toFixed(2))
const path = (points: Array<[number, number]>) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${n(x)} ${n(y)}`).join('')

export function linePath(points: CurvePoint[], top: number): string {
  return path(points.filter((p) => p.value !== null).map((p) => [p.x, 100 - (p.value! / top) * 100]))
}
/** The band from the wind up to its gusts; '' without gusts. */
export function bandPath(points: CurvePoint[], top: number): string {
  const both = points.filter((p) => p.value !== null && p.gust !== null)
  if (both.length < 2) return ''
  const y = (v: number) => 100 - (v / top) * 100
  return `${path([...both.map((p): [number, number] => [p.x, y(Math.max(p.gust!, p.value!))]), ...[...both].reverse().map((p): [number, number] => [p.x, y(p.value!)])])}Z`
}

/** Blue in the cold, teal, yellow, orange in the heat, as in Apple Weather; only decorates the bar between two numbers. */
const COLORS: Array<[celsius: number, rgb: [number, number, number]]> = [
  [-5, [59, 120, 216]],
  [8, [66, 176, 178]],
  [18, [240, 184, 60]],
  [30, [230, 92, 40]],
]
export function temperatureColor(kelvin: number): string {
  const c = Math.min(30, Math.max(-5, kelvin - 273.15))
  const i = Math.max(1, COLORS.findIndex(([at]) => c <= at))
  const [from, a] = COLORS[i - 1]!
  const [to, b] = COLORS[i]!
  return `rgb(${a.map((v, k) => Math.round(v + ((b[k]! - v) * (c - from)) / (to - from))).join(' ')})`
}
