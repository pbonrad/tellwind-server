import { describe, expect, it } from 'vitest'
import { badgeFeatures, type BadgeInput } from '../src/map/SeamarkBadges.tsx'
import { seamarkInfo } from '../src/map/seamarks.ts'

const point = (lon: number, lat: number) => ({ type: 'Point', coordinates: [lon, lat] })
const square = (lon: number, lat: number, d = 0.0005) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] })

// Kornwerderzand (as in the test tiles): the A7 bridge is one point per span; the Lorentzsluizen are chambers in `water`
const A7 = 'Kornwerderzand, brug in de A-7'
const inputs: BadgeInput[] = [
  { layer: 'seamark', properties: { osm_id: 11, type: 'bridge', name: A7, 'seamark:bridge:clearance_height_closed': '5.15', vhf: '18' }, geometry: point(5.3371, 53.0711) },
  { layer: 'seamark', properties: { osm_id: 12, type: 'bridge', name: A7, category: 'bascule' }, geometry: point(5.3375, 53.0713) },
  // the same object cut by two tiles
  { layer: 'seamark', properties: { osm_id: 13, type: 'bridge', category: 'fixed' }, geometry: { type: 'LineString', coordinates: [[5.30, 53.05], [5.3002, 53.0502]] } },
  { layer: 'seamark', properties: { osm_id: 13, type: 'bridge', category: 'fixed' }, geometry: { type: 'LineString', coordinates: [[5.3002, 53.0502], [5.3004, 53.0504]] } },
  { layer: 'water', properties: { water: 'lock', name: 'Grote Lorentzsluis' }, geometry: square(5.3385, 53.0702) },
  { layer: 'water', properties: { water: 'lock' }, geometry: square(5.3392, 53.0700) },
  // not a bridge or lock
  { layer: 'water', properties: { water: 'canal' }, geometry: square(5.35, 53.07) },
  { layer: 'seamark', properties: { osm_id: 14, type: 'mooring' }, geometry: point(5.34, 53.07) },
]

describe('bridge and lock badges', () => {
  it('one badge per bridge (its spans together) and per lock (its chambers together)', () => {
    const badges = badgeFeatures(inputs)
    expect(badges.map((b) => [b.properties.badge, b.properties.name ?? null])).toEqual([
      ['bridge', A7],
      ['bridge', null],
      ['lock', 'Grote Lorentzsluis'],
    ])
    // the span with the most details speaks for the bridge; its key is the bridge's own (one pop-up entry)
    const a7 = badges[0]!
    expect(a7.properties.badge_key).toBe('bridge:11')
    expect(seamarkInfo(a7.properties, 'Point').key).toBe('bridge:11')
    // a lock chamber from the water layer is a lock to the pop-up
    const lock = seamarkInfo(badges[2]!.properties, 'Point', badges[2]!.geometry.coordinates)
    expect(lock.title).toBe('Grote Lorentzsluis')
    expect(lock.kind).toBe('Lock')
  })

  it('none beside the route’s own bridge and lock markers', () => {
    // the route's marker for the A7 bridge (at the span nearest its line); its lock marker on the chambers
    const bridgeOnly = badgeFeatures(inputs, [{ latitude: 53.0712, longitude: 5.3373 }])
    expect(bridgeOnly.map((b) => b.properties.name ?? null)).toEqual([null, 'Grote Lorentzsluis'])
    const both = badgeFeatures(inputs, [{ latitude: 53.0712, longitude: 5.3373 }, { latitude: 53.0701, longitude: 5.3389 }])
    expect(both.map((b) => b.properties.badge)).toEqual(['bridge'])
  })
})
