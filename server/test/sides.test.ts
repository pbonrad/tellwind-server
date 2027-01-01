import { describe, expect, it } from 'vitest'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { passedBehind } from '../src/routing/sides.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import type { Lateral } from '../src/seamap/channels.ts'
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
    // the line leaves it to the west, close past a red one
    const gates: Mark[] = [84, 108].flatMap((y): Mark[] => [['port', 124, y], ['starboard', 128, y]])
    const ends = [at(126, 92), at(98, 220)] as const
    expect(passedBehind([...ends], laterals(gates)).length).toBe(1)
    expect(passedBehind(await suggested(gates, () => {}, [], ends), laterals(gates)).length).toBe(1)
  })

  it('outside of them on a way for pleasure craft: a recommended track, or a lane with its own buoys (owner, 2027-01-01)', async () => {
    const off = async (more: Parameters<typeof vectorTile>[0]) => passedBehind(await suggested(MARKS, () => {}, more), laterals(MARKS)).length
    expect(await off([])).toBe(0)
    expect(await off([{ layer: 'seamark', type: 2, points: [at(119, 60), at(119, 190)], properties: { type: 'recommended_track' } }])).toBe(2)
    expect(await off([93, 108, 122, 136, 151].map((y) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(118, y)], properties: { type: 'buoy_lateral', category: 'danger_right' } })))).toBe(2)
  })
})
