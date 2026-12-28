import { describe, expect, it } from 'vitest'
import { distances } from '../src/geo/line.ts'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { Schemes } from '../src/routing/schemes.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import { lanesAlong, schemesIn } from '../src/seamap/schemes.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** Traffic separation schemes (0.38) on made-up water of 256 × 256 cells of 46 m, 10 m deep. */
const TILE = { x: 1055, y: 668 }
const sea = (): Grid => {
  const grid = emptyGrid({ ...TILE, columns: 1, rows: 1 })
  grid.depth.fill(1000)
  return grid
}
const at = (grid: Grid, [x, y]: [number, number]) => grid.placeAt(x, y)

/** Two lanes north and south with a zone between, down to `end`: traffic keeps to the right, so northbound is the eastern one. */
const lanes = (grid: Grid, end: number) => {
  const shape = (type: 2 | 3, kind: string, ...points: [number, number][]): Shape => ({ layer: 'seamark', type, points: points.map((p) => at(grid, p)), properties: { type: kind } })
  return [
    vectorTile(
      [
        shape(2, 'separation_lane', [140, end], [140, 1]),
        shape(2, 'separation_lane', [110, 1], [110, end]),
        shape(3, 'separation_zone', [122, 1], [128, 1], [128, end], [122, end]),
        shape(2, 'separation_boundary', [95, 1], [95, end]),
        shape(2, 'separation_boundary', [155, 1], [155, end]),
      ],
      11,
      TILE.x,
      TILE.y,
    ),
  ]
}
const go = async (grid: Grid, tiles: ReturnType<typeof lanes>, from: [number, number], to: [number, number]) => {
  const found = await suggestOn(grid, at(grid, from), at(grid, to), { draft: 1.9 }, tiles)
  if (!('routes' in found)) throw new Error(found.status)
  return { found, line: found.routes[0]!.line, schemes: Schemes.on(grid, schemesIn(tiles, 11)) }
}

describe('traffic separation schemes', () => {
  it('are crossed right across, in one go, by a route that would cut them slantwise', async () => {
    const grid = sea()
    const { line, schemes } = await go(grid, lanes(grid, 255), [20, 40], [235, 215])
    const crossed = schemes!.lanesOn(line)
    expect(crossed).toHaveLength(2)
    for (const { angle } of crossed) expect(Math.abs(angle - 90)).toBeLessThan(28)
    expect(line.slice(1, -1).filter((p) => schemes!.inside(p))).toEqual([])
  })

  it('are gone round, with room to spare, where that is hardly longer', async () => {
    const grid = sea()
    const { line, schemes } = await go(grid, lanes(grid, 140), [20, 128], [235, 128])
    expect(schemes!.crossedBy(line)).toEqual([])
    // a margin of a nautical mile (40 cells) is dearer, a little: here most of it would be a long way round
    expect([145, 175, 190].map((y) => schemes!.extra(y * grid.width + 125, 1, 0) > 0)).toEqual([true, true, false])
  })

  it('are crossed where the way round is long', async () => {
    const grid = sea()
    const { line, schemes } = await go(grid, lanes(grid, 235), [20, 60], [235, 60])
    expect(schemes!.lanesOn(line).map((l) => Math.round(l.angle / 10))).toEqual([9, 9])
  })

  it('tell with the traffic from against it, whatever way a route goes', () => {
    const grid = sea()
    const schemes = Schemes.on(grid, schemesIn(lanes(grid, 255), 11))!
    const north = [at(grid, [140, 200]), at(grid, [140, 50])]
    expect(schemes.lanesOn(north)[0]!.angle).toBeLessThan(2)
    expect(schemes.lanesOn(north.toReversed())[0]!.angle).toBeGreaterThan(178)
    const cell = 100 * grid.width + 140
    expect(schemes.extra(cell, 0, 1)).toBeGreaterThan(schemes.extra(cell, 0, -1))
    expect(schemes.extra(cell, 1, 0)).toBeCloseTo(0, 2)
    // worked out from its end: the boat goes the other way
    const back = Schemes.on(grid, schemesIn(lanes(grid, 255), 11), true)!
    expect(back.extra(cell, 0, 1)).toBe(schemes.extra(cell, 0, -1))
  })

  it('do not count a lane with nothing beside it, as on inland water', async () => {
    const grid = sea()
    const alone = [vectorTile([{ layer: 'seamark', type: 2, points: [at(grid, [128, 250]), at(grid, [128, 5])], properties: { type: 'separation_lane' } }], 11, TILE.x, TILE.y)]
    const { line, schemes } = await go(grid, alone, [20, 40], [235, 215])
    expect(schemes).toBeNull()
    expect(line).toHaveLength(2)
  })

  it('are one entry of "On the way" for each scheme, from the first boundary to the last', () => {
    const grid = sea()
    const tiles = lanes(grid, 200)
    const straight = [at(grid, [20, 100]), at(grid, [235, 100])]
    const found = lanesAlong(straight, tiles, 11)
    expect(found).toHaveLength(1)
    const cells = (m: number) => (m / distances(straight).at(-1)!) * 215
    expect(cells(found[0]!.from)).toBeCloseTo(75, -1)
    expect(cells(found[0]!.to - found[0]!.from)).toBeGreaterThan(56)
    expect(cells(found[0]!.to - found[0]!.from)).toBeLessThan(64)
    // along a lane without ever crossing its line
    expect(lanesAlong([at(grid, [145, 150]), at(grid, [145, 50])], tiles, 11)).toHaveLength(1)
    expect(lanesAlong([at(grid, [20, 230]), at(grid, [235, 230])], tiles, 11)).toEqual([])
    expect(lanesAlong([at(grid, [165, 200]), at(grid, [165, 20])], tiles, 11)).toEqual([])
  })
})
