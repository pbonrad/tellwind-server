import { useSyncExternalStore } from 'react'
import type { WindField } from '../api/schema.gen.ts'

/**
 * The wind overlay's data side (release 0.13): reading the server's grid (`getWindField`) at any place,
 * the speed buckets and their colours, and the on/off choice (remembered in this browser).
 */

/** Wind (u, v in m/s) at a place and hour, interpolated between the four grid points around it; null outside or without data. */
export function sampleWind(f: WindField, hour: number, lat: number, lon: number): { u: number; v: number } | null {
  const EPS = 1e-9 // (54.1 - 54) / 0.1 is 1.0000000000000…5
  const rawX = (lon - f.lon0) / f.step
  const rawY = (lat - f.lat0) / f.step
  if (rawX < -EPS || rawY < -EPS || rawX > f.nx - 1 + EPS || rawY > f.ny - 1 + EPS) return null
  const fx = Math.min(Math.max(rawX, 0), f.nx - 1)
  const fy = Math.min(Math.max(rawY, 0), f.ny - 1)
  const us = f.u[hour]
  const vs = f.v[hour]
  if (!us || !vs) return null
  const x0 = Math.min(Math.floor(fx), Math.max(0, f.nx - 2))
  const y0 = Math.min(Math.floor(fy), Math.max(0, f.ny - 2))
  const x1 = Math.min(x0 + 1, f.nx - 1)
  const y1 = Math.min(y0 + 1, f.ny - 1)
  const tx = fx - x0
  const ty = fy - y0
  const at = (arr: Array<number | null>, x: number, y: number) => arr[y * f.nx + x] ?? null
  const mix = (arr: Array<number | null>) => {
    const a = at(arr, x0, y0)
    const b = at(arr, x1, y0)
    const c = at(arr, x0, y1)
    const d = at(arr, x1, y1)
    if (a === null || b === null || c === null || d === null) return null
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
  }
  const u = mix(us)
  const v = mix(vs)
  return u === null || v === null ? null : { u, v }
}

/**
 * Speed buckets (m/s, lower bounds of the 2nd…5th) by Beaufort: light (F0–2), moderate (F3–4), fresh (F5),
 * strong (F6–7), gale (F8+).
 */
export const WIND_BREAKS = [3.4, 8, 10.8, 17.2] as const
/**
 * One hue, light → dark (orange: apart from the blue track line and the blue water; maps are always light).
 * Checked with the dataviz validator as an ordinal ramp on every map's land, parks and water (bright's
 * water #aecfe2 is the darkest): the lightest step clears 2:1 on all of them.
 */
export const WIND_COLORS = ['#e05a1a', '#c24a12', '#a23c0d', '#802f0a', '#5c2106'] as const

export function windBucket(speed: number): number {
  let i = 0
  while (i < WIND_BREAKS.length && speed >= WIND_BREAKS[i]!) i++
  return i
}

/** The hour of `times` that holds `now` (the first when none does). */
export function currentHour(times: string[], now: number): number {
  let best = 0
  for (const [i, t] of times.entries()) if (Date.parse(t) <= now) best = i
  return best
}

const STORAGE_KEY = 'tellwind.windOverlay'
const listeners = new Set<() => void>()

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on'
  } catch {
    return false
  }
}

let on = read()

export function setWindOverlay(value: boolean): void {
  on = value
  try {
    localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off')
  } catch {
    // storage disabled: lasts until the page is left
  }
  for (const l of listeners) l()
}

/** Re-reads storage (tests). */
export function reloadWindOverlay(): void {
  on = read()
  for (const l of listeners) l()
}

export function useWindOverlay(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => on,
    () => false,
  )
}
