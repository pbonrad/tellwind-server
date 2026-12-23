import { describe, expect, it } from 'vitest'
import { bordersAlong, countryAt } from '../src/geo/countries.ts'

describe('countries (0.23, Natural Earth)', () => {
  it('a point on land, on rivers and lakes, in territorial waters, and none further out', () => {
    expect(countryAt(52.37, 4.9)).toBe('NL') // Amsterdam
    expect(countryAt(52.8, 5.3)).toBe('NL') // IJsselmeer
    expect(countryAt(51.835, 6.25)).toBe('DE') // the Rhine at Emmerich
    expect(countryAt(54.4, 10.2)).toBe('DE') // Kiel fjord
    expect(countryAt(53.65, 6.7)).toBe('DE') // 8 km off Borkum
    expect(countryAt(51.0, 1.45)).toBe('GB') // the Dover Strait, nearer England
    expect(countryAt(52.5, 3.7)).toBeNull() // the North Sea 60 km out
  })

  it('the borders a line crosses, where it enters the next country', () => {
    // Harlingen → Borkum: NL, then open sea, then German waters
    const borkum = bordersAlong([[5.41, 53.17], [5.0, 53.35], [5.5, 53.55], [6.4, 53.6], [6.75, 53.58]])
    expect(borkum.map((b) => `${b.from}→${b.to}`)).toEqual(['NL→DE'])
    expect(borkum[0]!.position.longitude).toBeGreaterThan(6.3)
    expect(borkum[0]!.position.longitude).toBeLessThan(6.75)
    // up the Rhine into Germany
    const rhine = bordersAlong([[6.0, 51.85], [6.25, 51.835], [6.5, 51.75]])
    expect(rhine.map((b) => `${b.from}→${b.to}`)).toEqual(['NL→DE'])
    expect(rhine[0]!.distance).toBeGreaterThan(0)
    // Kiel → Laboe stays in Germany
    expect(bordersAlong([[10.1483, 54.3288], [10.1971, 54.3891], [10.2191, 54.4034]])).toEqual([])
    // across the Channel
    expect(bordersAlong([[1.3, 51.12], [1.85, 50.95]]).map((b) => `${b.from}→${b.to}`)).toEqual(['GB→FR'])
  })

  it('across international waters: where it leaves one country, and where it enters the other', () => {
    // IJmuiden → Lowestoft
    const line = [[4.5, 52.46], [1.8, 52.46]]
    const there = bordersAlong(line)
    expect(there.map((b) => `${b.from}→${b.to}`)).toEqual(['NL→null', 'null→GB'])
    const [leave, enter] = there.map((b) => b.position.longitude) as [number, number]
    // about 12 nm (0.33° here) off either coast, and the server's own waters on either side
    expect(4.55 - leave).toBeGreaterThan(0.25)
    expect(4.55 - leave).toBeLessThan(0.45)
    expect(enter - 1.75).toBeGreaterThan(0.25)
    expect(enter - 1.75).toBeLessThan(0.45)
    expect([leave + 0.02, leave - 0.02, enter + 0.02, enter - 0.02].map((lon) => countryAt(52.46, lon))).toEqual(['NL', null, null, 'GB'])
    // the way back passes the same points
    const back = bordersAlong(line.toReversed())
    expect(back.map((b) => `${b.from}→${b.to}`)).toEqual(['GB→null', 'null→NL'])
    expect(back[0]!.position.longitude).toBeCloseTo(enter, 2)
  })

  it('a short visit to another country between stretches of one is no crossing', () => {
    // along the Dutch coast, out to open sea and back: no border
    expect(bordersAlong([[4.55, 52.45], [3.7, 52.5], [4.5, 52.6]])).toEqual([])
  })
})
