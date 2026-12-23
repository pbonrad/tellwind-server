import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bordersAlong, countryAt, nearestCoast } from '../src/geo/countries.ts'

interface Lines {
  features: Array<{ properties: Record<string, string>; geometry: { coordinates: number[][][] } }>
}
const read = (name: string) => JSON.parse(readFileSync(new URL(`../../web/public/${name}.json`, import.meta.url), 'utf8')) as Lines

/** The countries `metres` to either side of the middle of a stretch. */
function sides(a: number[], b: number[], metres: number): Array<string | null> {
  const [x, y] = [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2]
  const k = Math.cos((y * Math.PI) / 180)
  const [dx, dy] = [(b[0]! - a[0]!) * k, b[1]! - a[1]!]
  const s = metres / 111_320 / Math.hypot(dx, dy)
  return [countryAt(y - dx * s, x + (dy * s) / k), countryAt(y + dx * s, x - (dy * s) / k)]
}
const km = (a: number[], b: number[]) => Math.hypot((b[0]! - a[0]!) * Math.cos((a[1]! * Math.PI) / 180), b[1]! - a[1]!) * 111.32

describe('countries at sea (Marine Regions)', () => {
  it('the country whose waters a point lies in, else none', () => {
    expect(countryAt(53.27, 5.25)).toBe('NL') // Waddenzee
    expect(countryAt(51.35, 3.82)).toBe('NL') // Westerschelde
    expect(countryAt(51.4, 3.2)).toBe('BE') // off Zeebrugge
    expect(countryAt(54.88, 9.65)).toBe('DK') // Flensburg Fjord, either side
    expect(countryAt(54.83, 9.65)).toBe('DE')
    expect(countryAt(55.8, 12.65)).toBe('DK') // Øresund, either side
    expect(countryAt(55.8, 12.8)).toBe('SE')
    expect(countryAt(28.3, -16.3)).toBe('ES') // the Canary Islands go by their sovereign
    expect(countryAt(52.6, 3.9)).toBeNull() // 25 nm off the Dutch coast
  })

  it('up the Ems to Emden, NL to DE is one crossing', () => {
    expect(bordersAlong([[6.4, 53.57], [6.86, 53.46], [6.97, 53.35], [7.18, 53.34]]).map((b) => `${b.from}→${b.to}`)).toEqual(['NL→DE'])
  })
})

describe('the lines on the maps are the rule of the server', () => {
  it('sea borders: either country on its side', () => {
    const { features } = read('sea-borders')
    const pairs = features.map((f) => `${f.properties.a}-${f.properties.b}`)
    expect(pairs).toEqual(expect.arrayContaining(['BE-NL', 'DE-DK', 'DE-NL', 'DK-SE', 'FR-GB']))
    let [right, all] = [0, 0]
    for (const f of features) {
      for (const line of f.geometry.coordinates) {
        for (let i = 1; i < line.length; i++) {
          if (km(line[i - 1]!, line[i]!) < 1) continue // corners, where 100 m off is around the bend
          all++
          if (sides(line[i - 1]!, line[i]!, 100).sort().join('-') === `${f.properties.a}-${f.properties.b}`) right++
        }
      }
    }
    expect(all).toBeGreaterThan(300)
    expect(right / all).toBeGreaterThan(0.97) // the rest: river mouths, where that is ashore
  })

  it('outer limits: the country inside, international waters outside', () => {
    const { features } = read('territorial-limits')
    for (const code of ['GB', 'NL', 'DE', 'DK']) {
      const stretches = features.find((f) => f.properties.country === code)!.geometry.coordinates.flatMap((l) => l.slice(1).map((b, i) => [l[i]!, b] as const)).filter(([a, b]) => km(a, b) >= 1)
      expect(stretches.length).toBeGreaterThan(5)
      const right = stretches.filter(([a, b]) => { const s = sides(a, b, 300); return s.includes(null) && s.includes(code) })
      expect(right.length / stretches.length).toBeGreaterThan(0.97)
    }
  })

  it('no sea border ends in open water: the outer limits go on from there', () => {
    const near = read('sea-borders').features.filter((f) => ['DE-DK', 'DK-SE', 'DE-PL', 'DE-NL', 'BE-NL', 'FR-GB'].includes(`${f.properties.a}-${f.properties.b}`)).flatMap((f) => f.geometry.coordinates)
    const limits = read('territorial-limits').features.filter((f) => ['DE', 'DK', 'SE', 'PL', 'NL', 'BE', 'FR', 'GB'].includes(f.properties.country!)).flatMap((f) => f.geometry.coordinates)
    const around = ([x, y]: number[]) => [0, 45, 90, 135, 180, 225, 270, 315].some((d) => countryAt(y! + 0.003 * Math.cos((d * Math.PI) / 180), x! + 0.005 * Math.sin((d * Math.PI) / 180)) === null)
    const loose = near.flatMap((l) => [l[0]!, l.at(-1)!]).filter((p) => around(p) && !nearestCoast(p[1]!, p[0]!, 2 * 1852)) // not where it comes ashore
    expect(loose.length).toBeGreaterThan(8)
    expect(loose.filter((p) => !limits.some((l) => l.some((q) => km(p, q) < 0.3)))).toEqual([])
  })
})
