import type { TrackPoint } from '../../src/tracks/detect.ts'
import type { VoyageRecord } from '../../src/sim/voyage.ts'

// The generator lives in src/sim (shared with the simulator).
export { KIEL, voyage, type Leg, type VoyageRecord } from '../../src/sim/voyage.ts'

export function toPoints(records: VoyageRecord[]): TrackPoint[] {
  return records.map((r) => {
    const p = r.values['navigation.position'] as { latitude: number; longitude: number }
    return { ts: Date.parse(r.ts), lat: p.latitude, lon: p.longitude, sog: r.values['navigation.speedOverGround'] as number }
  })
}
