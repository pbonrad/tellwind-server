import { describe, expect, it } from 'vitest'
import { tilesAlong } from '../src/geo/tiles.ts'
import { fairwaysAlong } from '../src/seamap/named-fairways.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** Named fairways along a route (owner, 2027-01-02: "e.g. Boontjes"). */
describe('fairways along a route', () => {
  const LAT = 53.1
  const M = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180))
  const area = (name: string | null, from: number, to: number, type = 'fairway'): Shape => ({
    layer: 'seamark', type: 3, properties: { 'seamark:type': type, ...(name ? { name } : {}) },
    points: [[5.3 + from * M, LAT - 0.002], [5.3 + to * M, LAT - 0.002], [5.3 + to * M, LAT + 0.002], [5.3 + from * M, LAT + 0.002]],
  })
  const LINE: [number, number][] = [[5.3, LAT], [5.3 + 12_000 * M, LAT]]
  const along = (shapes: Shape[]) => fairwaysAlong(LINE, tilesAlong(LINE, 100, 14).map((t) => vectorTile(shapes, 14, t.x, t.y))).map((f) => [f.name, Math.round(f.from / 100), Math.round(f.length / 100)])

  it('by name, in order, with how much of the route lies in each', () => {
    expect(along([area('Doove Balg', 1000, 4000), area('Boontjes', 4000, 9000)])).toEqual([['Doove Balg', 10, 30], ['Boontjes', 40, 50]])
  })

  it('a gap is left out of the length; far apart it is listed twice', () => {
    expect(along([area('IJsselmeer', 1000, 2000), area('IJsselmeer', 3000, 4000)])).toEqual([['IJsselmeer', 10, 20]])
    expect(along([area('IJsselmeer', 1000, 2000), area('IJsselmeer', 6000, 7000)])).toEqual([['IJsselmeer', 10, 10], ['IJsselmeer', 60, 10]])
  })

  it('none without a name, for a short piece, or for another area', () => {
    expect(along([area(null, 1000, 4000), area('Boontjes', 5000, 5300), area('Waddenzee', 6000, 9000, 'restricted_area')])).toEqual([])
  })
})
