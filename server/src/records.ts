/**
 * Upload contract 2.0.0 (contract/ingest.yaml): a record summarises one interval
 * `(ts − intervalSeconds, ts]`. Values per Signal K path:
 * - linear (speeds, depths, attitude, batteries): `{avg, min, max, n}`
 * - angles (headings, COG, wind angles and direction): `{mean, spread, n}` (circular mean, spread 0…1)
 * - `navigation.position`: the latest fix at the end of the interval, `{latitude, longitude}`
 * - `null`: no valid second in the interval
 * Every reader of record values goes through these helpers.
 */
export const SCHEMA_VERSION = 2

export interface Linear {
  avg: number
  min: number
  max: number
  n: number
}
export interface Circular {
  mean: number
  spread: number
  n: number
}
export interface Position {
  latitude: number
  longitude: number
}
export type RecordValue = Linear | Circular | Position | null

export interface IntervalRecord {
  /** End of the interval, ISO 8601 UTC. */
  ts: string
  intervalSeconds: number
  samples: number
  /** Keyed by Signal K path, as uploaded (unknown keys included). */
  values: Record<string, unknown>
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export const isLinear = (v: unknown): v is Linear => obj(v) && num(v.avg) && num(v.min) && num(v.max)
export const isCircular = (v: unknown): v is Circular => obj(v) && num(v.mean) && num(v.spread)
export const isPosition = (v: unknown): v is Position => obj(v) && num(v.latitude) && num(v.longitude)

/** The representative number of a value: a linear avg or a circular mean; null otherwise. */
export function central(v: unknown): number | null {
  if (isLinear(v)) return v.avg
  if (isCircular(v)) return v.mean
  return null
}

/** Linear avg / min / max, null when the value isn't linear. */
export const avgOf = (v: unknown): number | null => (isLinear(v) ? v.avg : null)
export const minOf = (v: unknown): number | null => (isLinear(v) ? v.min : null)
export const maxOf = (v: unknown): number | null => (isLinear(v) ? v.max : null)
/** Circular mean, null when the value isn't an angle summary. */
export const meanOf = (v: unknown): number | null => (isCircular(v) ? v.mean : null)
export const positionOf = (v: unknown): Position | null => (isPosition(v) ? { latitude: v.latitude, longitude: v.longitude } : null)
