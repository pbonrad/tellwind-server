import { destination } from '../tracks/geo.ts'
import { noise } from './instruments.ts'
import type { VoyageRecord } from './voyage.ts'

/**
 * Simulated GPS glitches: `count` snapshots (reproducibly chosen from `seed`, never the first or
 * last few) get a position 6–15 km away in a random direction; all other values stay as they are.
 * Returns the indexes changed.
 */
export function injectGlitches(records: VoyageRecord[], count: number, seed: number): number[] {
  const margin = 3
  const candidates = records.length - 2 * margin
  if (count <= 0 || candidates <= 0) return []
  const chosen = new Set<number>()
  for (let k = 0; chosen.size < Math.min(count, candidates) && k < count * 50; k++) {
    const i = margin + Math.floor(((noise(seed, k * 1000, 20) + 1) / 2) * candidates)
    if (!chosen.has(i - 1) && !chosen.has(i + 1)) chosen.add(i) // separate glitches
  }
  for (const i of chosen) {
    const r = records[i]!
    const p = r.values['navigation.position'] as { latitude: number; longitude: number }
    const bearing = ((noise(seed, i * 1000, 21) + 1) / 2) * 360
    const distance = 6000 + ((noise(seed, i * 1000, 22) + 1) / 2) * 9000
    const to = destination({ lat: p.latitude, lon: p.longitude }, bearing, distance)
    r.values = { ...r.values, 'navigation.position': { latitude: Number(to.lat.toFixed(7)), longitude: Number(to.lon.toFixed(7)) } }
  }
  return [...chosen].sort((a, b) => a - b)
}
