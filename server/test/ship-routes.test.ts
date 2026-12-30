import { describe, expect, it } from 'vitest'
import { sameWater, shipRouteAt, shipRoutes, withOfficial, type ShipRoutes, type Stretch } from '../src/seamap/ship-routes.ts'

/** What ships' lanes really are (2026-12-30), on made-up water: lanes run north and south, a route goes east along 53° N; 0.01° of longitude is some 670 m. */
type Place = [number, number]
const upright = (lon: number): Place[] => [[lon, 52.8], [lon, 53.2]]
const box = (west: number, east: number, south = 52.8, north = 53.2): Place[][] => [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
const official = (o: Partial<ShipRoutes>): ShipRoutes => ({ edges: [], zones: [], areas: [], deep: [], ...o })
const edge = (type: 'scheme' | 'shipping', line: Place[], name: string | null = null) => ({ type, name, line })
/** Between 4.0° and 4.1° E, its lane in the middle. */
const at = (o: Partial<ShipRoutes>) => shipRouteAt({ middle: [4.05, 53], line: [[4, 53], [4.1, 53]] }, [upright(4.05)], official(o))

describe('what lanes are', () => {
  it('a clearway by its two edges, or by the one there is', () => {
    const clearway = { type: 'shipping', name: null }
    expect(at({ edges: [edge('shipping', upright(4.001)), edge('shipping', upright(4.099))] })).toEqual(clearway)
    expect(at({ edges: [edge('shipping', upright(4.099))] })).toEqual(clearway)
  })

  it('a clearway by the name both edges share, or the only edge has, never one of two', () => {
    const name = (...edges: [lon: number, name: string | null][]) => at({ edges: edges.map(([lon, n]) => edge('shipping', upright(lon), n)) })
    expect(name([4, 'near IJmuiden'], [4.1, 'near IJmuiden'])).toEqual({ type: 'shipping', name: 'near IJmuiden' })
    expect(name([4, 'near IJmuiden']).name).toBe('near IJmuiden')
    expect(name([4, 'near IJmuiden'], [4.001, 'near Rijnveld'], [4.1, 'near IJmuiden']).name).toBe('near IJmuiden')
    expect(name([4, 'near IJmuiden'], [4.1, 'near Rijnveld'])).toEqual({ type: 'shipping', name: null })
    expect(name([4, 'near IJmuiden'], [4.1, null]).name).toBeNull()
    expect(name([4, 'near IJmuiden'], [4.001, 'near Rijnveld']).name).toBeNull()
  })

  it('not known where the ends disagree, nothing is near, or a line only crosses there', () => {
    const unknown = { type: null, name: null }
    expect(at({ edges: [edge('shipping', upright(4)), edge('scheme', upright(4.1))] })).toEqual(unknown)
    expect(at({ edges: [edge('shipping', upright(4)), edge('scheme', upright(4)), edge('shipping', upright(4.1)), edge('scheme', upright(4.1))] })).toEqual(unknown)
    expect(at({ edges: [edge('shipping', upright(3.98)), edge('shipping', upright(4.12))] })).toEqual(unknown)
    expect(at({ edges: [edge('shipping', [[3.9, 53.001], [4.2, 53.001]])] })).toEqual(unknown)
    // it ends before the route gets there
    expect(at({ edges: [edge('shipping', [[4, 53.004], [4, 53.2]])] })).toEqual(unknown)
    expect(at({})).toEqual(unknown)
  })

  it('a scheme by the zone it goes through, with its name; none where several meet', () => {
    const zone = (name: string | null, west: number) => ({ name, rings: box(west, west + 0.01) })
    expect(at({ zones: [zone('Off Texel', 4.04)], edges: [edge('shipping', upright(4))] })).toEqual({ type: 'scheme', name: 'Off Texel' })
    expect(at({ zones: [zone('Off Texel', 4.02), zone('Maas North', 4.06)] })).toEqual({ type: 'scheme', name: null })
    expect(at({ zones: [zone(null, 4.04)] })).toEqual({ type: 'scheme', name: null })
    expect(at({ edges: [edge('scheme', upright(4))] })).toEqual({ type: 'scheme', name: null })
  })

  it('a scheme by its areas where most of the stretch lies in them', () => {
    const area = (name: string | null, west: number, east: number, type: 'scheme' | 'shipping' = 'scheme') => ({ type, name, rings: box(west, east) })
    expect(at({ areas: [area('Off Casquets', 4, 4.04), area('Off Casquets', 4.06, 4.1)], edges: [edge('shipping', upright(4)), edge('shipping', upright(4.1))] })).toEqual({ type: 'scheme', name: 'Off Casquets' })
    expect(at({ areas: [area('Off Casquets', 4, 4.04)] })).toEqual({ type: null, name: null })
    expect(at({ areas: [area('Off Casquets', 4, 4.09), area('Sunk East', 4.095, 4.2)] })).toEqual({ type: 'scheme', name: 'Off Casquets' })
    // two-way routes
    expect(at({ areas: [area(null, 4, 4.1, 'shipping')] })).toEqual({ type: 'shipping', name: null })
    expect(at({ areas: [area('Long Sand Head', 4, 4.1, 'shipping')] })).toEqual({ type: 'shipping', name: 'Long Sand Head' })
    expect(at({ areas: [area('Off Casquets', 4, 4.05), area('Sunk East', 4.05, 4.2)] })).toEqual({ type: 'scheme', name: null })
  })

  it('one lane of a scheme between its zone and a clearway is the scheme', () => {
    expect(at({ zones: [{ name: 'IJmuiden West Outer', rings: box(3.98, 3.999) }], edges: [edge('shipping', upright(4.1))] })).toEqual({ type: 'scheme', name: 'IJmuiden West Outer' })
  })

  it('a clearway beside a scheme is an entry of its own, one not known goes with either', () => {
    expect([sameWater('scheme', 'shipping'), sameWater('scheme', 'scheme'), sameWater(null, 'shipping'), sameWater('scheme', null)]).toEqual([false, true, true, true])
  })
})

describe('deep-water routes', () => {
  const line: Place[] = [[3, 53], [5, 53]]
  const degree = 67_114
  const lane = (west: number, east: number): Stretch => ({ type: 'shipping', name: null, from: (west - 3) * degree, to: (east - 3) * degree, middle: [(west + east) / 2, 53], line: [[west, 53], [east, 53]] })
  const found = (lanes: Stretch[], deep: Place[][][], l = line) => withOfficial(l, lanes, official({ deep: deep.map((rings) => ({ name: null, rings })) })).map((s) => [s.type, Math.round((s.from / degree + 3) * 100) / 100, Math.round((s.to / degree + 3) * 100) / 100])

  it('are entries between the lanes, in order along the route, also where there are no lanes', () => {
    expect(found([lane(3.1, 3.2), lane(4.5, 4.6)], [box(4, 4.1)])).toEqual([['shipping', 3.1, 3.2], ['deep', 4, 4.1], ['shipping', 4.5, 4.6]])
    expect(found([], [box(4, 4.1)])).toEqual([['deep', 4, 4.1]])
    expect(found([], [box(4, 4.1, 53.1, 53.3)])).toEqual([])
  })

  it('parts that touch, or listed twice, are one', () => {
    expect(found([], [box(4, 4.1), box(4.1, 4.2), box(4, 4.1)])).toEqual([['deep', 4, 4.2]])
    expect(found([], [box(4, 4.1), box(4.2, 4.3)])).toHaveLength(2)
  })

  it('have a name where all their parts have the same', () => {
    const names = (...parts: [string | null, number, number][]) => withOfficial(line, [], official({ deep: parts.map(([name, west, east]) => ({ name, rings: box(west, east) })) })).map((s) => s.name)
    expect(names(['Brown Ridge', 4, 4.1], ['Brown Ridge', 4.1, 4.2], ['Friesland', 4.5, 4.6])).toEqual(['Brown Ridge', 'Friesland'])
    expect(names(['Brown Ridge', 4, 4.1], ['Friesland', 4.1, 4.2])).toEqual([null])
  })

  it('go before a lane in the same water', () => {
    expect(found([lane(4, 4.1)], [box(3.999, 4.101)])).toEqual([['deep', 4, 4.1]])
    expect(found([lane(3.9, 4.3)], [box(4, 4.1)])).toEqual([['shipping', 3.9, 4], ['deep', 4, 4.1], ['shipping', 4.1, 4.3]])
  })

  it('and schemes without a lane on the map, never one beside a lane', () => {
    const areas = [{ type: 'scheme' as const, name: 'Corsica Channel', rings: box(4, 4.04) }, { type: 'scheme' as const, name: 'Corsica Channel', rings: box(4.04, 4.1) }]
    const schemes = (lanes: Stretch[]) => withOfficial(line, lanes, official({ areas })).map((s) => [s.type, s.name])
    expect(schemes([])).toEqual([['scheme', 'Corsica Channel']])
    expect(schemes([lane(4.05, 4.2)])).toEqual([['shipping', null]])
    const twoWay = { type: 'shipping' as const, name: null, rings: box(4.3, 4.4) }
    expect(withOfficial(line, [], official({ areas: [...areas, twoWay] })).map((s) => s.type)).toEqual(['scheme', 'shipping'])
  })

  it('a route that starts, or turns, in one', () => {
    expect(found([], [box(2.9, 3.1)])).toEqual([['deep', 3, 3.1]])
    expect(found([], [box(4, 4.2)], [[3, 53], [4.1, 53], [5, 53]])).toEqual([['deep', 4, 4.2]])
  })
})

describe('the official data in the image', () => {
  it('knows the two deep-water routes from IJmuiden to Lowestoft, and what lies beside lanes', () => {
    const line: Place[] = [[3.06346, 52.42407], [2.95089, 52.42609], [2.83547, 52.4624], [2.73258, 52.46436], [2.59873, 52.46326], [1.79956, 52.44357]]
    const deep = withOfficial(line, [])
    expect(deep.map((d) => [d.type, Math.round((d.to - d.from) / 185.2) / 10])).toEqual([['deep', 4.8], ['deep', 4.9]])
    expect(deep.map((d) => d.name)).toEqual(['from North Hinder to Off Brown Ridge', 'from North Hinder to Indefatigable Bank'])
    const { edges, zones, areas } = shipRoutes()
    expect(edges.length).toBeGreaterThan(50)
    expect(new Set(edges.map((e) => e.type))).toEqual(new Set(['scheme', 'shipping']))
    expect(zones.map((z) => z.name)).toContain('Off Texel')
    expect(edges.map((e) => e.name)).toContain('near IJmuiden')
    const names = areas.map((a) => a.name)
    for (const name of ['Dover Strait', 'Off Casquets', 'Off Ushant', 'Corsica Channel']) expect(names).toContain(name)
  })
})
