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
      // the A7 bridge opens (a bascule span, a closed clearance): its own picture; the fixed one the arch
      ['bridgeOpening', A7],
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

  it('a bridge with fixed spans and one that opens: the opening span speaks for it (icon and pop-up agree)', () => {
    // the Schellingwouderbrug (Amsterdam), as the Seamap tiles have it: fixed spans first, the opening span later
    const span = (osm_id: number, lon: number, extra: Record<string, string>) => ({ layer: 'seamark' as const, properties: { osm_id, type: 'bridge', name: 'Schellingwouderbrug', ...extra }, geometry: point(lon, 52.378) })
    const badges = badgeFeatures([
      span(1, 4.9656, { category: 'fixed', 'seamark:bridge:clearance_height': '6.6' }),
      span(2, 4.9666, { category: 'fixed', 'seamark:bridge:clearance_height': '9.3' }),
      span(3, 4.9672, { category: 'opening', 'seamark:bridge:clearance_height_closed': '8.6', vhf: '18' }),
      span(4, 4.9678, { category: 'fixed', 'seamark:bridge:clearance_height': '6.6' }),
    ])
    expect(badges).toHaveLength(1)
    expect(badges[0]!.properties).toMatchObject({ badge: 'bridgeOpening', badge_key: 'bridge:3', category: 'opening', vhf: '18' })
  })

  it('a seamark on a bridge named otherwise is the same bridge: the one that opens speaks for it', () => {
    // Sonderborg, as the Seamap tiles have it from zoom 12: the road's way says nothing about opening, the seamark node on
    // it does; two badges at one spot, and zoomed out only the way's (a fixed bridge) was left
    const badges = badgeFeatures([
      { layer: 'seamark', properties: { osm_id: 293658770, type: 'bridge', name: 'Kong Christian D. X\'s Bro', 'seamark:landmark:category': 'bascule', highway: 'tertiary' }, geometry: { type: 'LineString', coordinates: [[9.78270, 54.91097], [9.78324, 54.91103], [9.78420, 54.91112]] } },
      { layer: 'seamark', properties: { osm_id: 11159242267, type: 'bridge', name: 'Kong Christian X\'s Bro', category: 'opening', 'seamark:bridge:clearance_height_closed': '5' }, geometry: point(9.783025, 54.911) },
      // Alssundbroen, 1.5 km away: a bridge of its own
      { layer: 'seamark', properties: { osm_id: 11162532571, type: 'bridge', name: 'Alssundbroen', category: 'fixed', 'seamark:bridge:clearance_height': '33' }, geometry: point(9.76635, 54.92221) },
    ])
    expect(badges.map((b) => [b.properties.badge, b.properties.name])).toEqual([
      ['bridgeOpening', 'Kong Christian X\'s Bro'],
      ['bridge', 'Alssundbroen'],
    ])
    expect(badges[0]!.properties.badge_key).toBe('bridge:11159242267')
  })

  it('none beside the route’s own bridge and lock markers', () => {
    // the route's marker for the A7 bridge (at the span nearest its line); its lock marker on the chambers
    const bridgeOnly = badgeFeatures(inputs, [{ latitude: 53.0712, longitude: 5.3373 }])
    expect(bridgeOnly.map((b) => b.properties.name ?? null)).toEqual([null, 'Grote Lorentzsluis'])
    const both = badgeFeatures(inputs, [{ latitude: 53.0712, longitude: 5.3373 }, { latitude: 53.0701, longitude: 5.3389 }])
    expect(both.map((b) => b.properties.badge)).toEqual(['bridge'])
  })
})
