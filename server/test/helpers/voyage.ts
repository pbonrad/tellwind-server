import { destination, type LatLon } from '../../src/tracks/geo.ts'
import type { TrackPoint } from '../../src/tracks/detect.ts'
import { KNOT } from '../../src/tracks/params.ts'

/** Lie still for `stay` minutes (optionally with GPS jitter), or sail `sail` minutes. */
export type Leg = { stay: number; jitter?: number } | { sail: number; knots: number; bearing: number } | { gap: number }

export interface VoyageRecord {
  ts: string
  values: Record<string, unknown>
}

export const KIEL: LatLon = { lat: 54.3233, lon: 10.1394 }

/**
 * Snapshots every `interval` minutes from `start`, as the plugin would record them.
 * `gap` legs advance the clock without snapshots (plugin/Signal K off), keeping the position.
 * Returns the records and the end position and time.
 */
export function voyage(
  start: string,
  legs: Leg[],
  opts: { from?: LatLon; interval?: number } = {},
): { records: VoyageRecord[]; end: LatLon; endTs: number } {
  const interval = opts.interval ?? 5
  let pos = opts.from ?? KIEL
  let t = Date.parse(start)
  const records: VoyageRecord[] = []
  const push = (p: LatLon, sog: number) =>
    records.push({
      ts: new Date(t).toISOString(),
      values: { 'navigation.position': { latitude: p.lat, longitude: p.lon }, 'navigation.speedOverGround': sog },
    })
  push(pos, 0)
  let n = 0
  for (const leg of legs) {
    if ('gap' in leg) {
      t += leg.gap * 60_000
      continue
    }
    const steps = Math.round(('stay' in leg ? leg.stay : leg.sail) / interval)
    for (let i = 0; i < steps; i++) {
      t += interval * 60_000
      if ('stay' in leg) {
        // deterministic jitter around the anchored position
        const j = leg.jitter ?? 0
        const p = j ? destination(pos, (n++ * 137) % 360, j) : pos
        push(p, j ? 0.1 : 0)
      } else {
        pos = destination(pos, leg.bearing, leg.knots * KNOT * interval * 60)
        push(pos, leg.knots * KNOT)
      }
    }
  }
  return { records, end: pos, endTs: t }
}

export function toPoints(records: VoyageRecord[]): TrackPoint[] {
  return records.map((r) => {
    const p = r.values['navigation.position'] as { latitude: number; longitude: number }
    return { ts: Date.parse(r.ts), lat: p.latitude, lon: p.longitude, sog: r.values['navigation.speedOverGround'] as number }
  })
}
