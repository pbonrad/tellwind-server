import type { Circular, Linear } from './records.ts'

/**
 * Summaries as the plugin builds them (contract/ingest.yaml, schemaVersion 2), for producers of
 * records on the server side: the simulator and imports. A sample carries a weight in seconds;
 * `n` is the number of seconds that counted.
 */

export interface Weighted {
  value: number
  /** Seconds this sample stands for. */
  seconds: number
}

/** Angles (rad) recorded by the plugin as circular summaries; everything else numeric is linear. */
export const CIRCULAR_PATHS = new Set([
  'navigation.headingTrue',
  'navigation.headingMagnetic',
  'navigation.courseOverGroundTrue',
  'environment.wind.angleApparent',
  'environment.wind.angleTrueWater',
  'environment.wind.directionTrue',
])
/** Signed angles (−π…π, negative = port); the other angles are 0…2π. */
export const SIGNED_ANGLES = new Set(['environment.wind.angleApparent', 'environment.wind.angleTrueWater'])

/** COG is noise when barely moving: the plugin skips COG seconds below this SOG (m/s). */
export const COG_MIN_SOG = 0.15

const round = (v: number, digits: number) => Number(v.toFixed(digits))
const TAU = 2 * Math.PI

/** `{avg, min, max, n}`; null without samples. The avg is weighted by seconds. */
export function summariseLinear(samples: Weighted[], digits = 4): Linear | null {
  const valid = samples.filter((s) => Number.isFinite(s.value) && s.seconds > 0)
  if (!valid.length) return null
  const n = valid.reduce((a, s) => a + s.seconds, 0)
  const avg = valid.reduce((a, s) => a + s.value * s.seconds, 0) / n
  let min = Infinity
  let max = -Infinity
  for (const s of valid) {
    min = Math.min(min, s.value)
    max = Math.max(max, s.value)
  }
  return { avg: round(avg, digits), min: round(min, digits), max: round(max, digits), n: Math.round(n) }
}

/**
 * `{mean, spread, n}`: circular mean (atan2 of the summed sines and cosines, weighted by seconds),
 * spread = 1 − mean resultant length (0 = steady, 1 = no prevailing direction). `signed` gives
 * the mean in −π…π (wind angles), else 0…2π.
 */
export function summariseCircular(samples: Weighted[], signed: boolean): Circular | null {
  const valid = samples.filter((s) => Number.isFinite(s.value) && s.seconds > 0)
  if (!valid.length) return null
  let x = 0
  let y = 0
  let n = 0
  for (const s of valid) {
    x += Math.cos(s.value) * s.seconds
    y += Math.sin(s.value) * s.seconds
    n += s.seconds
  }
  let mean = round(Math.atan2(y, x), 4) // −π…π
  if (!signed && mean < 0) mean = round(mean + TAU, 4)
  if (!signed && mean >= round(TAU, 4)) mean = 0 // a hair below 0° rounds to 360°: that is 0°
  const r = Math.hypot(x, y) / n
  return { mean: mean + 0, spread: round(Math.min(1, Math.max(0, 1 - r)), 4), n: Math.round(n) }
}

/**
 * Summarises instant values (one map per sample, Signal K paths → number | position | null) into
 * the values of one record: linear or circular per path, position = the last fix, null when no
 * sample had a value. COG samples below COG_MIN_SOG are skipped, like the plugin does.
 */
export function summariseSamples(samples: Array<{ seconds: number; values: Record<string, unknown> }>): Record<string, unknown> {
  const paths = new Set(samples.flatMap((s) => Object.keys(s.values)))
  const out: Record<string, unknown> = {}
  for (const path of paths) {
    if (path === 'navigation.position') {
      let last: unknown = null
      for (const s of samples) if (s.values[path]) last = s.values[path]
      out[path] = last
      continue
    }
    const weighted: Weighted[] = []
    for (const s of samples) {
      const v = s.values[path]
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      if (path === 'navigation.courseOverGroundTrue') {
        const sog = s.values['navigation.speedOverGround']
        if (typeof sog !== 'number' || sog < COG_MIN_SOG) continue
      }
      weighted.push({ value: v, seconds: s.seconds })
    }
    out[path] = CIRCULAR_PATHS.has(path) ? summariseCircular(weighted, SIGNED_ANGLES.has(path)) : summariseLinear(weighted)
  }
  return out
}
