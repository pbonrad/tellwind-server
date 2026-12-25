import { describe, expect, it } from 'vitest'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { insideShoals } from '../src/routing/shoals.ts'
import type { Cardinal } from '../src/seamap/channels.ts'
import { LAND } from '../src/seascape/tiles.ts'

/** 256 × 256 cells of 46 m, 15 m deep but for the boxes given (x0, y0, x1, y1, cm). */
const water = (...boxes: [number, number, number, number, number][]): Grid => {
  const grid = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
  grid.depth.fill(1500)
  for (const [x0, y0, x1, y1, depth] of boxes) for (let y = y0; y <= y1; y++) grid.depth.fill(depth, y * grid.width + x0, y * grid.width + x1 + 1)
  return grid
}
const mark = (grid: Grid, safe: Cardinal['safe'], x: number, y: number): Cardinal => ({ safe, place: grid.placeOf(y * grid.width + x) })
const cell = (grid: Grid, x: number, y: number) => y * grid.width + x

describe('shoals with cardinal marks around them', () => {
  // rocks 1.8 km apart, just enough water between them, marks 2 km off (Les Minquiers)
  const rocks: [number, number, number, number, number][] = [[80, 100, 85, 105, 0], [125, 100, 130, 105, 0], [100, 135, 105, 140, 0]]
  const around = (grid: Grid) => [mark(grid, 'north', 105, 55), mark(grid, 'south', 105, 185), mark(grid, 'west', 35, 115), mark(grid, 'east', 175, 115)]

  it('avoids all the water between the marks, however deep and far from them', () => {
    const grid = water(...rocks)
    const inside = insideShoals(grid, around(grid))
    expect(inside.has(cell(grid, 105, 115))).toBe(true)
    expect(inside.has(cell(grid, 150, 115))).toBe(true)
    for (const [x, y] of [[105, 50], [105, 190], [30, 115], [180, 115], [160, 60]] as const) expect(inside.has(cell(grid, x, y))).toBe(false)
  })

  it('leaves the way between two shoals open', () => {
    const grid = water([60, 100, 70, 140, 100], [180, 100, 190, 140, 100])
    const marks = [60, 180].flatMap((x) => [mark(grid, 'north', x + 5, 80), mark(grid, 'south', x + 5, 160), mark(grid, 'west', x - 20, 120), mark(grid, 'east', x + 30, 120)])
    const inside = insideShoals(grid, marks)
    expect(inside.has(cell(grid, 80, 120))).toBe(true)
    expect(inside.has(cell(grid, 170, 120))).toBe(true)
    for (let y = 0; y < 256; y++) expect(inside.has(cell(grid, 125, y))).toBe(false)
  })

  it('leaves coasts, and shoals with fewer than three marks, to the single marks', () => {
    const grid = water(...rocks)
    expect(insideShoals(grid, around(grid).slice(0, 2)).size).toBe(0)
    // 60 × 60 cells of land: 7.6 km²
    const coast = water([75, 85, 134, 144, LAND])
    expect(insideShoals(coast, around(coast)).size).toBe(0)
  })
})
