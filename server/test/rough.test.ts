import { describe, expect, it } from 'vitest'
import { distances } from '../src/geo/line.ts'
import { mercatorX, mercatorY } from '../src/geo/tiles.ts'
import { MAX_CELLS } from '../src/routing/grid.ts'
import { overviewOf, roughWay, spotsOn, type Overview } from '../src/routing/rough.ts'
import { SCHEME } from '../src/routing/rules.ts'
import { LAND } from '../src/seascape/tiles.ts'
import { planLong } from '../src/routing/rough.ts'
import { Schemes } from '../src/routing/schemes.ts'

/** The rough way over a passage too long for one search, on waters made by hand: cells of about 370 m off the Dutch coast, 40 m deep. */
type Place = [number, number]
const WORLD = 2 ** 8 * 256
const X0 = Math.floor(mercatorX(2, WORLD))
const Y0 = Math.floor(mercatorY(55, WORLD))
const [W, H] = [700, 400]

/** `land` and `shallow`: boxes in cells, [x0, y0, x1, y1]. */
function water({ land = [], shallow = [] }: { land?: number[][]; shallow?: number[][] } = {}): Overview {
  const depth = new Int16Array(W * H).fill(4000)
  const fill = (boxes: number[][], d: number) => {
    for (const [x0, y0, x1, y1] of boxes) for (let y = y0!; y < y1!; y++) for (let x = x0!; x < x1!; x++) depth[y * W + x] = d
  }
  fill(shallow, 50)
  fill(land, LAND)
  return overviewOf(X0, Y0, W, H, depth, null)
}
const inCells = (g: Overview, line: Place[]) => line.map((p) => g.at(p))
const most = MAX_CELLS * 0.4

describe('the rough way over a long passage', () => {
  it('straight over open water, with no corner that is not needed', () => {
    const g = water()
    const [from, to] = [g.place(40.5, 100.5), g.place(640.5, 290.5)]
    const line = roughWay(g, from, to, 1.9)!
    expect(distances(line).at(-1)! / distances([from, to])[1]!).toBeLessThan(1.002)
    expect(line.length).toBeLessThan(6)
  })

  it('round an island and past a bank, and none across a dam', () => {
    const g = water({ land: [[300, 100, 340, 260]], shallow: [[300, 260, 340, 280]] })
    const line = roughWay(g, g.place(40.5, 200.5), g.place(640.5, 200.5), 1.9)!
    expect(inCells(g, line).some(([x, y]) => x > 290 && x < 350 && (y > 279 || y < 100))).toBe(true)
    const dam = water({ land: [[300, 0, 303, H]] })
    expect(roughWay(dam, dam.place(40.5, 200.5), dam.place(640.5, 200.5), 1.9)).toBeNull()
  })

  it('an end in a harbour that is land here starts in the water beside it, not in a pond', () => {
    const g = water({ land: [[0, 150, 60, 250]] })
    g.depth[200 * W + 41] = 300
    const line = roughWay(g, g.place(40.5, 200.5), g.place(640.5, 200.5), 1.9)!
    expect(g.at(line[0]!)[0]).toBeGreaterThan(38)
    expect(distances([line[0]!, g.place(40.5, 200.5)])[1]).toBeLessThan(14_816)
    expect(inCells(g, line)[0]).not.toEqual([41.5, 200.5])
  })

  it('round a traffic separation scheme where that is hardly longer, else across it', () => {
    const lanes = (top: number, bottom: number) => {
      const g = water()
      const at = (x: number, y: number) => g.place(x, y)
      const line = (x: number, down: boolean): Place[] => (down ? [at(x, top), at(x, bottom)] : [at(x, bottom), at(x, top)])
      const box: Place[] = [at(348, top), at(352, top), at(352, bottom), at(348, bottom), at(348, top)]
      const grid = { width: W, height: H, cellM: g.metres[H >> 1]!, positionOf: (lon: number, lat: number) => ({ x: g.at([lon, lat])[0], y: g.at([lon, lat])[1] }), cellAt: (lon: number, lat: number) => Math.floor(g.at([lon, lat])[1]) * W + Math.floor(g.at([lon, lat])[0]) }
      g.schemes = Schemes.on(grid as never, { lanes: [line(344, true), line(356, false)], zones: [[box]], edges: [box, line(340, true), line(360, true)] })
      return g
    }
    const short = lanes(180, 215)
    const round = roughWay(short, short.place(40.5, 200.5), short.place(640.5, 200.5), 1.9)!
    expect(short.schemes!.crossedBy(round)).toEqual([])
    expect(distances(round).at(-1)! - distances([round[0]!, round.at(-1)!])[1]!).toBeLessThan(SCHEME.longer)
    const long = lanes(5, 395)
    expect(long.schemes!.crossedBy(roughWay(long, long.place(40.5, 200.5), long.place(640.5, 200.5), 1.9)!)).toHaveLength(1)
  })
})

describe('where a long passage is split', () => {
  const passage = (g: Overview): [Place[], Place, Place] => {
    const [from, to] = [g.place(40.5, 200.5), g.place(640.5, 200.5)]
    return [roughWay(g, from, to, 1.9)!, from, to]
  }

  it('in as few parts as fit, about alike', async () => {
    const g = water()
    const [line, from, to] = passage(g)
    const spots = (await spotsOn(g, line, from, to, { most: MAX_CELLS * 0.2 }))!
    expect(spots.length).toBeGreaterThan(0)
    const lengths = [from, ...spots, to].slice(1).map((p, k) => distances([[from, ...spots, to][k]!, p])[1]!)
    expect(Math.max(...lengths) / Math.min(...lengths)).toBeLessThan(1.4)
    expect((await spotsOn(g, line, from, to, { most: MAX_CELLS }))!.length).toBeLessThan(spots.length)
  })

  it('never in shallow water, near land, in a lane or where something is in the way', async () => {
    const g = water({ shallow: [[250, 0, 330, 400]] })
    const [line, from, to] = passage(g)
    const refused: Place[] = []
    const spots = (await spotsOn(g, line, from, to, {
      most: MAX_CELLS * 0.2,
      lanes: [{ from: 0, to: 40_000 }],
      unfit: async (p) => {
        const wrong = g.at(p)[0] > 400 && g.at(p)[0] < 430
        if (wrong) refused.push(p)
        return wrong
      },
    }))!
    for (const p of spots) {
      const x = g.at(p)[0]
      expect(x < 246 || x > 334).toBe(true)
      expect(x > 400 && x < 430).toBe(false)
      expect(distances([line[0]!, p])[1]!).toBeGreaterThan(40_000)
    }
  })

  it('none where no water is good enough', async () => {
    const g = water({ shallow: [[60, 0, 620, 400]] })
    expect(await spotsOn(g, ...passage(g), { most })).toBeNull()
  })

  it('beyond the longest passage nothing is fetched', async () => {
    const tiles = new Proxy({}, { get: () => () => Promise.reject(new Error('fetched')) }) as never
    expect(await planLong([0, 40], [0, 50], { tiles, draft: 1.9 })).toBeNull()
  })
})
