import { distances } from '../src/geo/line.ts'
import { describe, expect, it } from 'vitest'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { againstOthers, againstSeries, pairsBeside, passedBehind } from '../src/routing/sides.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import { seriesOf, type Lateral } from '../src/seamap/channels.ts'
import { LAND } from '../src/seascape/tiles.ts'
import { vectorTile } from './helpers/shapes.ts'

/** Single red and green marks (owner, 2027-01-01: out of Cork, behind two red ones and a green one), on 256 × 256 cells of 46 m, 10 m deep. */
const water = (): Grid => {
  const grid = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
  grid.depth.fill(1000)
  return grid
}
type Mark = ['port' | 'starboard', number, number, Lateral['at']?]
/** The fairway leads south between x 124 and 136; they stand by turns, so that none are a pair. */
const MARKS: Mark[] = [['port', 124, 108], ['starboard', 136, 122], ['port', 124, 136]]

describe('the side of single marks', () => {
  const grid = water()
  const at = (x: number, y: number) => grid.placeOf(y * grid.width + x)
  const laterals = (marks: Mark[]): Lateral[] => marks.map(([side, x, y, where]) => ({ side, place: at(x, y), ...(where ? { at: where } : {}) }))
  const behind = (x: number, marks = MARKS, channel?: () => boolean) => passedBehind([at(x, 30), at(x, 220)], laterals(marks), channel).map(({ mark }) => grid.positionOf(...mark.place).y | 0)

  it('behind the red ones, behind the green one, or between them', () => {
    expect(behind(119)).toEqual([108, 136])
    expect(behind(141)).toEqual([122])
    expect(behind(130)).toEqual([])
  })

  it('not further off than the fairway is wide, in a channel of its own, nor at a harbour or where channels part', () => {
    expect(behind(95)).toEqual([])
    expect(behind(119, MARKS, () => true)).toEqual([])
    expect(behind(119, MARKS.map(([side, x, y]) => [side, x, y, 'harbour']))).toEqual([])
    expect(behind(119, MARKS.map(([side, x, y]) => [side, x, y, 'junction']))).toEqual([])
  })

  it('not where the fairway is crossed beside a mark, without one of the other colour, or with another one as near on the line\'s side', () => {
    expect(passedBehind([at(60, 112), at(200, 112)], laterals(MARKS))).toEqual([])
    expect(behind(119, MARKS.filter(([side]) => side === 'port'))).toEqual([])
    expect(behind(119, [...MARKS, ['starboard', 112, 108], ['starboard', 112, 136]])).toEqual([])
  })

  it('the marks of a small harbour beside the fairway do not say where it lies (Birkholm, owner, 2027-01-01)', () => {
    const fairway: Mark[] = [['port', 124, 108], ['starboard', 112, 122]]
    // the line is between them, the harbour on the other side of the red one
    expect(behind(122, fairway)).toEqual([])
    expect(behind(122, [...fairway, ['starboard', 129, 108], ['port', 130, 108]])).toEqual([])
    expect(behind(122, [...fairway, ['starboard', 129, 108]])).toEqual([108])
  })

  const suggested = async (marks: Mark[], draw: (grid: Grid) => void = () => {}, more: Parameters<typeof vectorTile>[0] = [], ends = [at(119, 30), at(119, 220)] as const) => {
    const sea = water()
    draw(sea)
    const shapes = marks.map(([category, x, y]) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(x, y)], properties: { type: 'buoy_lateral', category } }))
    const found = await suggestOn(sea, ...ends, { draft: 1.9, seamap: async (ids) => ids.map((t) => vectorTile([...shapes, ...more], 14, t.x, t.y)) })
    return 'routes' in found ? found.routes[0]!.line : []
  }

  it('a suggested route passes them on the right side where that is hardly longer, as long as there is water', async () => {
    const line = await suggested(MARKS)
    expect(line.length).toBeGreaterThan(2)
    expect(passedBehind(line, laterals(MARKS))).toEqual([])
    // the same one back (owner, 2026-12-28: a route is sailed both ways)
    expect((await suggested(MARKS, () => {}, [], [at(119, 220), at(119, 30)])).toReversed()).toEqual(line)
    // the same way without marks is straight
    expect(await suggested([])).toHaveLength(2)
    // in a fairway so narrow that further out soon no longer counts: the right side or as it was, never further out
    const narrow: Mark[] = [['port', 124, 108], ['starboard', 128, 122], ['port', 124, 136]]
    for (const p of await suggested(narrow)) expect(grid.positionOf(...p).x).toBeGreaterThan(118.5)
    // land where the fairway should be: behind them, as there is no other way
    const beside = await suggested(MARKS, ({ depth, width }) => {
      for (let y = 60; y < 200; y++) depth.fill(LAND, y * width + 125, y * width + 256)
    })
    expect(passedBehind(beside, laterals(MARKS)).length).toBeGreaterThan(0)
  })

  it('out of a row of gates between two of its pairs (Warnemünde, owner, 2027-01-01)', async () => {
    // straight the line leaves it to the west, close past a red one; the fairway is followed past it (2027-01-02)
    const gates: Mark[] = [84, 108].flatMap((y): Mark[] => [['port', 124, y], ['starboard', 128, y]])
    const ends = [at(126, 92), at(98, 220)] as const
    expect(passedBehind([...ends], laterals(gates)).length).toBe(1)
    expect(passedBehind(await suggested(gates, () => {}, [], ends), laterals(gates)).length).toBe(0)
  })

  it('through every pair of its fairway, also one a little aside; not through those of another one or of a harbour beside it (Stralsund to Vitte, owner, 2027-01-02)', async () => {
    const pair = (x: number, y: number): Mark[] => [['port', x - 1.5, y], ['starboard', x + 1.5, y]].map(([side, px, py]) => [side, Math.round(px as number), py] as Mark)
    const row = [...pair(120, 70), ...pair(120, 95), ...pair(124, 120), ...pair(120, 145), ...pair(120, 170)]
    const straight = [at(120, 30), at(120, 220)]
    const beside = (line: [number, number][], marks: Mark[]) => pairsBeside(line, laterals(marks)).beside.map(({ middle }) => grid.positionOf(...middle).y | 0)
    expect(beside(straight, row)).toEqual([120])
    expect(pairsBeside(straight, laterals(row)).through).toBe(4)
    // across to the east: the entrance of a harbour
    expect(beside(straight, [...pair(120, 70), ...pair(120, 95), ['port', 124, 118], ['starboard', 124, 122]])).toEqual([])
    // nothing to follow: no other pair it goes through
    expect(beside(straight, pair(124, 120))).toEqual([])
    const line = await suggested(row, () => {}, [], [at(120, 30), at(120, 220)])
    expect(pairsBeside(line, laterals(row))).toEqual({ beside: [], through: 5 })
    // further aside, and no straight way there from the pair before: round the shoal between them
    const aside = [...pair(120, 70), ...pair(120, 95), ...pair(126, 120), ...pair(120, 145), ...pair(120, 170)]
    const round = await suggested(aside, ({ depth, width }) => {
      for (let y = 104; y < 114; y++) depth.fill(LAND, y * width + 122, y * width + 125)
    }, [], [at(120, 30), at(120, 220)])
    expect(pairsBeside(round, laterals(aside))).toEqual({ beside: [], through: 5 })
  })

  it('outside of them on a way for pleasure craft: a recommended track, or a lane with its own buoys (owner, 2027-01-01)', async () => {
    const off = async (more: Parameters<typeof vectorTile>[0]) => passedBehind(await suggested(MARKS, () => {}, more), laterals(MARKS)).length
    expect(await off([])).toBe(0)
    expect(await off([{ layer: 'seamark', type: 2, points: [at(119, 60), at(119, 190)], properties: { type: 'recommended_track' } }])).toBe(2)
    expect(await off([93, 108, 122, 136, 151].map((y) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(118, y)], properties: { type: 'buoy_lateral', category: 'danger_right' } })))).toBe(2)
  })

  describe('a mark passed on the other side than those before and after it (D 1 off Norderney, Warden in the Needles Channel, 2027-01-01)', () => {
    // out along y 128 to the east: red on the right (south), green on the left (north), but one green one south of the line with red ones along the channel from it, not across
    const LINE = [at(20, 128), at(235, 128)]
    const OTHERS: Mark[] = [['port', 70, 136], ['starboard', 90, 120], ['starboard', 170, 120], ['port', 190, 136]]
    const found = (marks: Mark[], line = LINE) => againstOthers(line, laterals(marks)).map(({ mark }) => grid.positionOf(...mark.place).x | 0)

    it('is found where all others agree, in both directions', () => {
      expect(found([...OTHERS, ['starboard', 130, 132]])).toEqual([130])
      expect(found([...OTHERS, ['starboard', 130, 132]], [...LINE].reverse())).toEqual([130])
      expect(found([...OTHERS, ['starboard', 130, 124]])).toEqual([])
    })

    it('is put on its right side by a suggested route, not only passed nearer to it', async () => {
      const marks: Mark[] = [...OTHERS, ['starboard', 130, 132]]
      expect(found(marks, await suggested(OTHERS, () => {}, [], [at(20, 128), at(235, 128)]))).toEqual([130])
      expect(found(marks, await suggested(marks, () => {}, [], [at(20, 128), at(235, 128)]))).toEqual([])
      const line = await suggested(marks, () => {}, [], [at(20, 128), at(235, 128)])
      const k = line.findIndex((p) => grid.positionOf(...p).x >= 130)
      const [a, b] = [grid.positionOf(...line[k - 1]!), grid.positionOf(...line[k]!)]
      expect(a.y + ((b.y - a.y) * (130 - a.x)) / (b.x - a.x)).toBeGreaterThan(132)
    })

    it('is not where the marks change sides for good, as from one channel into the next, or with too few to tell', () => {
      expect(found([['port', 70, 136], ['starboard', 90, 120], ['starboard', 130, 132], ['starboard', 170, 136], ['port', 190, 120]])).toEqual([])
      expect(found([['starboard', 90, 120], ['starboard', 130, 132], ['starboard', 170, 120]])).toEqual([])
    })

    it('is not where one of the other colour stands across: the line is between the two', () => {
      expect(found([...OTHERS, ['starboard', 130, 132], ['port', 130, 118]])).not.toContain(130)
    })
  })

  describe('the marks of the fairway it follows, by their names (owner, 2027-01-02)', () => {
    type Named = ['port' | 'starboard', number, number, string]
    const named = (marks: Named[]): Lateral[] => marks.map(([side, x, y, name]) => ({ side, place: at(x, y), ...(seriesOf(name) && { series: seriesOf(name)! }) }))
    const LINE = [at(20, 128), at(235, 128)]
    // in from the west: green on the right (south), red on the left (north), the numbers go up
    const FAIRWAY: Named[] = [['starboard', 60, 131, 'BO 1'], ['port', 80, 125, 'BO 2'], ['starboard', 100, 131, 'BO 3'], ['starboard', 140, 131, 'BO 5'], ['port', 160, 125, 'BO 6']]
    const found = (marks: Named[], gate = false, line = LINE) => againstSeries(line, named(marks), () => false, () => gate).map(({ mark }) => mark.series!.number)

    it('one on the wrong side is found, in both directions, those of another fairway beside it are not', () => {
      const wrong: Named[] = [...FAIRWAY, ['port', 120, 130, 'BO 4']]
      expect(found(FAIRWAY)).toEqual([])
      expect(found(wrong)).toEqual([4])
      expect(found(wrong, false, [...LINE].reverse())).toEqual([4])
      expect(found([...FAIRWAY, ['port', 120, 130, 'KW 4']])).toEqual([])
      expect(found([...FAIRWAY, ['port', 120, 130, '']])).toEqual([])
    })

    it('in a gate only one alone, or right beside the line: others the line leaves behind for good', () => {
      const off = (y: number): Named[] => [...FAIRWAY.slice(0, 4), ['port', 120, y, 'BO 4'], ['port', 160, y, 'BO 6']]
      expect(found(off(130), true)).toEqual([])
      // the last one passed: there it has left the fairway
      expect(found(off(130))).toEqual([4])
      expect(found([...FAIRWAY, ['port', 120, 130, 'BO 4']], true)).toEqual([4])
      expect(found(off(129), true)).toEqual([4, 6])
    })

    it('reads the letters and the number of a name', () => {
      expect(seriesOf('BO 12')).toEqual({ of: 'BO', number: 12 })
      expect(seriesOf('D1')).toEqual({ of: 'D', number: 1 })
      expect(seriesOf('No 7')).toEqual({ of: '', number: 7 })
      expect(seriesOf('13a')).toEqual({ of: '', number: 13.01 })
      for (const name of ['VM 92-AQ 1', 'Warden', '970.200R', '', null, undefined]) expect(seriesOf(name), String(name)).toBeNull()
    })

    it('a suggested route that passes one just behind goes past its other side', async () => {
      const sea = water()
      const marks: Named[] = [...FAIRWAY, ['port', 120, 129, 'BO 4']]
      const shapes = marks.map(([category, x, y, name]) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(x, y)], properties: { type: 'buoy_lateral', category, name } }))
      const result = await suggestOn(sea, at(20, 128), at(235, 128), { draft: 1.9, seamap: async (ids) => ids.map((t) => vectorTile(shapes, 14, t.x, t.y)) })
      const line = 'routes' in result ? result.routes[0]!.line : []
      expect(againstSeries([at(20, 128), at(235, 128)], named(marks)).length).toBe(1)
      expect(againstSeries(line, named(marks))).toEqual([])
      // no detour for it
      expect(distances(line).at(-1)!).toBeLessThan(distances([line[0]!, line.at(-1)!])[1]! * 1.005)
    })
  })
})
