import { CIRCULAR_PATHS } from '../../src/aggregate.ts'
import { avgOf, type IntervalRecord } from '../../src/records.ts'
import type { TrackPoint } from '../../src/tracks/detect.ts'
import type { VoyageRecord } from '../../src/sim/voyage.ts'

// The generator lives in src/sim (shared with the simulator).
export { KIEL, voyage, type Leg, type VoyageRecord } from '../../src/sim/voyage.ts'

export function toPoints(records: VoyageRecord[]): TrackPoint[] {
  return records.map((r) => {
    const p = r.values['navigation.position'] as { latitude: number; longitude: number }
    return { ts: Date.parse(r.ts), lat: p.latitude, lon: p.longitude, sog: avgOf(r.values['navigation.speedOverGround']) }
  })
}

/**
 * Plain test values in v2 shapes: a number becomes a steady summary (avg = min = max, or the
 * mean of an angle with spread 0) over the whole interval; positions and null stay as they are.
 */
export function v2Values(values: Record<string, unknown>, seconds = 300): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      typeof v !== 'number'
        ? v
        : CIRCULAR_PATHS.has(k)
          ? { mean: v, spread: 0, n: seconds }
          : { avg: v, min: v, max: v, n: seconds },
    ]),
  )
}

/** A record (schemaVersion 2) ending at `ts` with plain test values (see `v2Values`). */
export function rec(ts: string, values: Record<string, unknown>, seconds = 300): IntervalRecord {
  return { ts, intervalSeconds: seconds, samples: seconds, values: v2Values(values, seconds) }
}
