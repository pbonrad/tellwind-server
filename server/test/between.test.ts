import { describe, expect, it } from 'vitest'
import { distances } from '../src/geo/line.ts'
import { NETWORK } from '../src/routing/rules.ts'
import { ontoRoads } from '../src/routing/network.ts'
import { betweenMarks, linked, namedLegs, numberedLegs, wingsOf } from '../src/seamap/between.ts'
import type { Lateral } from '../src/seamap/channels.ts'

/** Fairways from their marks and the network of them (owner, 2027-01-02), on open water. */
const O = [10.5, 54.8] as const
const [KX, KY] = [111_320 * Math.cos((O[1] * Math.PI) / 180), 111_320]
const at = (x: number, y: number): [number, number] => [O[0] + x / KX, O[1] + y / KY]
const metres = ([lon, lat]: number[]) => [Math.round((lon! - O[0]) * KX), Math.round((lat! - O[1]) * KY)]
const red = (x: number, y: number, more: Partial<Lateral> = {}): Lateral => ({ side: 'port', place: at(x, y), ...more })
const green = (x: number, y: number, more: Partial<Lateral> = {}): Lateral => ({ side: 'starboard', place: at(x, y), ...more })
const sea = () => false
const near = (v: number, to: number, by = 15) => expect(Math.abs(v - to), `${v} is not near ${to}`).toBeLessThanOrEqual(by)

describe('fairways from their marks', () => {
  it('pairs: one line down the middle', () => {
    const marks = [0, 500, 1000, 1500].flatMap((x) => [red(x, 100), green(x, -100)])
    const [way, ...more] = linked(betweenMarks(marks, sea))
    expect(more).toEqual([])
    for (const p of way!.line) near(metres(p)[1]!, 0)
    near(distances(way!.line).at(-1)!, 1500)
  })

  it('marks by turns, and none from one side alone', () => {
    const marks = [red(0, 100), green(200, -100), red(400, 100), green(600, -100), red(800, 100)]
    expect(linked(betweenMarks(marks, sea))).toHaveLength(1)
    expect(betweenMarks(marks.filter((m) => m.side === 'port'), sea)).toEqual([])
  })

  it('leads on from its last pair, not towards a stray mark far to the side (Marstal)', () => {
    const marks = [...[0, 500, 1000].flatMap((x) => [red(x, 40), green(x, -40)]), green(1400, -600)]
    const [way] = linked(betweenMarks(marks, sea))
    for (const { from, to } of way!.ends) {
      near(metres(from)[1]!, 0)
      near(metres(to)[1]!, 0)
    }
    expect(Math.max(...way!.ends.map(({ to }) => metres(to)[0]!))).toBe(1000)
  })

  it('none across land', () => {
    const marks = [0, 500].flatMap((x) => [red(x, 100), green(x, -100)])
    expect(betweenMarks(marks, (lon) => Math.abs(metres([lon, O[1]])[0]! - 250) < 60)).toEqual([])
  })

  it('by name from the first number to the last, however far apart; the same letters far away are another one', () => {
    const named = (number: number) => ({ names: [{ of: 'VL', number }] })
    const marks = [red(0, 100, named(2)), green(0, -100, named(1)), red(3000, 100, named(4)), green(3000, -100, named(3)), red(60_000, 100, named(6)), green(60_000, -100, named(5))]
    const legs = namedLegs(marks, sea)
    expect(new Set(legs.map((l) => l.of))).toEqual(new Set(['VL']))
    const long = legs.filter((l) => distances([l.a, l.b])[1]! > 2000)
    expect(long).toHaveLength(1)
    near(metres(long[0]!.a)[1]!, 0)
    near(metres(long[0]!.b)[0]!, 3000)
  })

  it('numbered pairs over a gap (the Gironde), not past other marks between them (Stralsund to Vitte)', () => {
    const number = (number: number) => ({ series: { of: '', number } })
    const marks = [red(0, 200, number(18)), green(0, -200, number(19)), red(4000, 200, number(20)), green(4000, -200, number(21))]
    expect(numberedLegs(marks, sea)).toHaveLength(1)
    expect(numberedLegs([...marks, green(2000, -500)], sea)).toEqual([])
  })
})

describe('a line laid onto the network', () => {
  const marks = [0, 500, 1000, 1500, 2000, 2500, 3000].flatMap((x) => [red(x, 100), green(x, -100)])
  const all = linked(betweenMarks(marks, sea), Infinity)
  const rows = all.flatMap((c) => c.edges.map(([a, b]) => [a.place, b.place] as [[number, number], [number, number]]))
  const lay = (line: [number, number][], costOf = (_: [number, number]) => 1) => ontoRoads(line, all, rows, wingsOf(marks), costOf, () => false, NETWORK)

  it('runs between the marks instead of beside them', () => {
    const line = lay([at(-800, -350), at(3800, -350)])!
    for (const x of [500, 1500, 2500]) {
      const k = line.findIndex((p) => metres(p)[0]! >= x), [a, b] = [metres(line[k - 1]!), metres(line[k]!)]
      near(a[1]! + ((b[1]! - a[1]!) * (x - a[0]!)) / (b[0]! - a[0]! || 1), 0, 40)
    }
    expect(line[0]).toEqual(at(-800, -350))
    expect(metres(line.at(-1)!)).toEqual([3800, -350])
  })

  it('stays as it was where the fairway cannot be reached, or lies too far away', () => {
    expect(lay([at(-800, -350), at(3800, -350)], (p) => (metres(p)[1]! > -300 ? 0 : 1))).toBeNull()
    expect(lay([at(-800, -4000), at(3800, -4000)])).toBeNull()
  })
})
