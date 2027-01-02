import { describe, expect, it } from 'vitest'
import { distances } from '../src/geo/line.ts'
import { emptyGrid } from '../src/routing/grid.ts'
import { Router } from '../src/routing/router.ts'
import { kinks, type SuggestedRoute } from '../src/routing/route.ts'
import { KINK, LASTS, THROUGH_RED } from '../src/routing/rules.ts'
import { Search } from '../src/routing/search.ts'
import { Steps } from '../src/routing/steps.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** Needless zigzags are taken out of a finished line (owner, 2027-01-02), on 256 × 256 cells of 46 m, 10 m deep. */
describe('a line without the kinks it can do without', () => {
  const sea = () => {
    const grid = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
    grid.depth.fill(1000)
    return grid
  }
  const grid = sea()
  const at = (x: number, y: number) => grid.placeAt(x, y)
  // east, 4 cells to the south within 6, east again
  const KINKED = [at(40, 120), at(120, 120), at(126, 124), at(220, 124)]
  const straightened = async (line: [number, number][], shapes: Shape[] = []) => {
    const ends: [number, number] = [grid.cellAt(...line[0]!), grid.cellAt(...line.at(-1)!)]
    const router = new Router(sea(), 1.9)
    const opts = { draft: 1.9, seamap: async (ids: { x: number; y: number }[]) => ids.map((t) => vectorTile(shapes, 14, t.x, t.y)) }
    const search = new Search(router, opts as never, (cells) => cells.map((c) => grid.placeOf(c)), ends, null, [], null, new Set())
    await search.findChannels(line[0]!, line.at(-1)!)
    const found: SuggestedRoute = { kind: 'recommended', line, length: distances(line).at(-1)!, clearOfRocks: null, prohibited: false, forced: false, passed: null }
    return (await new Steps(search, ends, THROUGH_RED, LASTS[0]!).straighter(found)).line
  }

  it('finds them: there and back within a short way, not a bend', () => {
    expect(kinks(KINKED)).toEqual([1])
    expect(kinks([at(40, 120), at(120, 120), at(126, 124), at(132, 140)])).toEqual([])
    expect(kinks([at(40, 120), at(120, 120), at(160, 150), at(220, 150)])).toEqual([])
  })

  it('takes them out in open water, hardly longer', async () => {
    const line = await straightened(KINKED)
    expect(kinks(line)).toEqual([])
    expect([line[0], line.at(-1)]).toEqual([KINKED[0], KINKED.at(-1)])
    expect(distances(line).at(-1)!).toBeLessThan(distances(KINKED).at(-1)! + KINK.longer)
  })

  it('never to the other side of a mark (ZHD 4 off Willemstad), nor over land', async () => {
    // just inside the two corners, on the outer side of each
    const marks: Shape[] = ([['port', 119, 120.3], ['starboard', 127, 123.7]] as const).map(([side, x, y]) => ({ layer: 'seamark', type: 1, points: [at(x, y)], properties: { type: 'buoy_lateral', category: side } }))
    expect(await straightened(KINKED, marks)).toEqual(KINKED)
    // a bank narrower than a cell along either side
    const bank = (from: number, to: number, y: number): Shape => ({ layer: 'land', type: 3, points: [at(from, y), at(to, y), at(to, y + 0.2), at(from, y + 0.2)], properties: {} })
    expect(await straightened(KINKED, [bank(50, 118, 120.6), bank(128, 210, 123.3)])).toEqual(KINKED)
  })
})
