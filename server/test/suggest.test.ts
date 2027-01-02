import { describe, expect, it } from 'vitest'
import { areaAround, deepestAround, DOUBTFUL, emptyGrid, type Grid } from '../src/routing/grid.ts'
import { atHighWater } from '../src/routing/highwater.ts'
import { Router } from '../src/routing/router.ts'
import { RECOMMENDED } from '../src/routing/rules.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import { fairwayCells } from '../src/seamap/fairway-areas.ts'
import { tileSource } from '../src/seamap/tiles.ts'
import { DRYING, LAND, UNKNOWN } from '../src/seascape/tiles.ts'
import { distances, nearestOn } from '../src/geo/line.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** Suggested routes (0.33) on made-up waters of 256 × 256 cells of 46 m, 10 m deep unless drawn otherwise. */
const water = (draw: (set: (x0: number, y0: number, x1: number, y1: number, depth: number) => void) => void): Grid => {
  const grid = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
  grid.depth.fill(1000)
  draw((x0, y0, x1, y1, depth) => {
    for (let y = y0; y <= y1; y++) grid.depth.fill(depth, y * grid.width + x0, y * grid.width + x1 + 1)
  })
  return grid
}
const at = (grid: Grid, x: number, y: number) => grid.placeOf(y * grid.width + x)
const go = async (grid: Grid, from: [number, number] = [20, 128], to: [number, number] = [235, 128], more: Partial<Parameters<typeof suggestOn>[3]> = {}) => {
  const found = await suggestOn(grid, at(grid, ...from), at(grid, ...to), { draft: 1.9, ...more })
  return { ...found, routes: 'routes' in found ? found.routes : [] }
}
/** The depths of the cells a line passes. */
const depthsOf = (grid: Grid, line: number[][]) => {
  const out = new Set<number>()
  for (let k = 1; k < line.length; k++) {
    for (let t = 0; t <= 2000; t++) {
      const [a, b] = [line[k - 1]!, line[k]!]
      out.add(grid.depth[grid.cellAt(a[0]! + ((b[0]! - a[0]!) * t) / 2000, a[1]! + ((b[1]! - a[1]!) * t) / 2000)]!)
    }
  }
  return [...out].sort((a, b) => a - b)
}

/** How much of a line lies in water of one depth, in cells. */
const through = (grid: Grid, line: number[][], depth: number) => {
  const length = distances(line).at(-1)! / grid.cellM
  let inside = 0
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1]!, line[k]!]
    const leg = distances([a, b])[1]! / grid.cellM
    for (let t = 0; t < 2000; t++) if (grid.depth[grid.cellAt(a[0]! + ((b[0]! - a[0]!) * t) / 2000, a[1]! + ((b[1]! - a[1]!) * t) / 2000)] === depth) inside += leg / 2000
  }
  return Math.min(inside, length)
}

describe('suggested routes (0.33)', () => {
  it('says the way so far from start to end, whichever way it is asked, and finds the same with or without (owner, 2026-12-31)', async () => {
    const grid = water((set) => set(100, 60, 140, 200, LAND))
    for (const [from, to] of [[[20, 128], [235, 128]], [[235, 128], [20, 128]]] as [number, number][][]) {
      const lines: number[][][] = []
      const found = await go(grid, from, to, { sofar: (line) => void lines.push(line) })
      expect(lines.length).toBeGreaterThan(0)
      for (const line of lines) expect([line[0], line.at(-1)]).toEqual([at(grid, ...from!), at(grid, ...to!)])
      expect(found).toEqual(await go(grid, from, to))
    }
  })

  it('stays in deep water that is close by, where the straight way is just deep enough', async () => {
    const sea = (shoal: number, deep: number) =>
      water((set) => {
        set(0, 0, 255, 255, deep)
        set(60, 122, 200, 255, shoal)
      })
    const over = async (shoal: number, deep: number) => {
      const grid = sea(shoal, deep)
      return through(grid, (await go(grid)).routes[0]!.line, shoal)
    }
    // at most the shoal's corners
    expect(await over(260, 1000)).toBeLessThan(3)
    // a lake a little deeper beside: straight on
    expect(await over(340, 400)).toBeGreaterThan(135)
  })

  it('counts a slanting way hardly longer than it is, so that one round a bank is not taken for as long (Cuxhaven to Helgoland)', () => {
    const grid = water(() => {})
    const router = new Router(grid, 1.9)
    for (const [x, y] of [[235, 128], [235, 180], [235, 218], [180, 250], [60, 250]] as const) {
      const { path, costs } = router.search(128 * grid.width + 20, y * grid.width + x, RECOMMENDED)!
      const straight = Math.hypot(x - 20, y - 128)
      expect(costs.at(-1)! / straight).toBeGreaterThan(0.999)
      expect(costs.at(-1)! / straight).toBeLessThan(1.03)
      // from cell to cell, without gaps
      const steps = path.slice(1).map((i, k) => Math.max(Math.abs((i % grid.width) - (path[k]! % grid.width)), Math.abs(Math.floor(i / grid.width) - Math.floor(path[k]! / grid.width))))
      expect(Math.max(...steps)).toBe(1)
    }
  })

  it('finds the deepest water around each cell', () => {
    const grid = water((set) => {
      set(0, 0, 255, 255, 300)
      set(100, 100, 100, 100, 900)
      set(104, 100, 104, 100, UNKNOWN)
      set(200, 200, 200, 200, LAND)
    })
    const around = deepestAround(grid, 5, 700)
    const of = (x: number, y: number) => around[y * grid.width + x]
    expect([of(100, 100), of(95, 105), of(94, 100), of(105, 95), of(106, 100), of(200, 200), of(0, 0), of(255, 255)]).toEqual([700, 700, 300, 700, 300, 300, 300, 300])
  })

  it('open water: one straight line between the places asked for', async () => {
    const found = await go(water(() => {}))
    expect(found).toMatchObject({ status: 'ok', routes: [{ kind: 'recommended', clearOfRocks: null }] })
    expect(found.routes).toHaveLength(1)
    expect(found.routes[0]!.line).toHaveLength(2)
    expect('moved' in found && Math.max(...found.moved)).toBeLessThan(1)
  })

  it('round an island and drying ground, with some distance, never over them', async () => {
    const grid = water((set) => {
      set(100, 100, 150, 200, LAND)
      set(100, 90, 150, 99, DRYING)
    })
    const { status, routes } = await go(grid)
    expect(status).toBe('ok')
    expect(depthsOf(grid, routes[0]!.line)).toEqual([1000])
    const top = Math.max(...routes[0]!.line.map((p) => p[1]))
    expect((top - at(grid, 0, 90)[1]) * 111_320).toBeGreaterThan(90)
  })

  it('not diagonally between two cells of land; a dam through all of it: no way', async () => {
    const grid = water((set) => {
      set(120, 0, 120, 128, LAND)
      set(121, 129, 121, 255, LAND)
    })
    expect((await go(grid)).status).toBe('no_way')
  })

  it('tight water: round it for a small detour, through it when the way round is long', async () => {
    const patch = water((set) => set(110, 120, 140, 135, 210))
    // a corner of it at most, of 31 cells
    expect(through(patch, (await go(patch)).routes[0]!.line, 210)).toBeLessThan(3)
    const bar = water((set) => set(125, 0, 127, 255, 210))
    const { status, routes } = await go(bar)
    expect(status).toBe('ok')
    expect(depthsOf(bar, routes[0]!.line)).toEqual([210, 1000])
  })

  it('too shallow everywhere: shown all the same, where it is deepest', async () => {
    const grid = water((set) => {
      set(120, 0, 130, 255, 50)
      set(120, 60, 130, 64, 170)
    })
    const { status, routes } = await go(grid)
    expect(status).toBe('shallow')
    expect(depthsOf(grid, routes[0]!.line)).toEqual([170, 1000])
    // the draft decides
    expect((await go(grid, undefined, undefined, { draft: 1.2 })).status).toBe('ok')
  })

  it('a much shorter way through too shallow water is a second route; hardly shorter: one', async () => {
    const far = water((set) => {
      set(118, 0, 138, 235, LAND)
      set(118, 20, 138, 26, 150)
    })
    const two = await go(far, [100, 20], [156, 20])
    expect(two.routes.map((r) => r.kind)).toEqual(['recommended', 'shortest'])
    expect(two.status).toBe('ok')
    expect(depthsOf(far, two.routes[0]!.line)).toEqual([1000])
    expect(depthsOf(far, two.routes[1]!.line)).toContain(150)
    expect(two.routes[1]!.length).toBeCloseTo(distances(two.routes[1]!.line).at(-1)!, 3)
    const near = water((set) => set(118, 0, 138, 135, 150))
    expect((await go(near)).routes).toHaveLength(1)
  })

  it('too shallow by a coarse survey only, for a little way beside land: the short way first, the way round second (Lefkas, 2026-12-28)', async () => {
    const gap = (coarse: boolean) => {
      const grid = water((set) => {
        set(118, 0, 138, 235, LAND)
        set(118, 20, 138, 24, 1000)
        set(118, 20, 124, 24, 100)
      })
      return { ...grid, coarse: grid.coarse.fill(coarse ? 1 : 0) }
    }
    const kinds = async (grid: Grid) => {
      const found = await go(grid, [100, 22], [156, 22])
      expect(found.status).toBe('ok')
      return found.routes.map((r) => [r.kind, depthsOf(grid, r.line).includes(100)])
    }
    // seven cells of 28 m
    expect(await kinds(gap(true))).toEqual([['short', true], ['round', false]])
    expect(await kinds(gap(false))).toEqual([['recommended', false], ['shortest', true]])
    // a bar out in the open as well: gone round
    const bar = gap(true)
    for (let y = 0; y <= 100; y++) bar.depth.fill(100, y * bar.width + 103, y * bar.width + 118)
    expect((await kinds(bar))[0]).toEqual(['recommended', false])
  })

  it('keeps as far from an isolated danger mark as from a mapped rock (Norway and Sweden, 2026-12-28)', async () => {
    const grid = water(() => {})
    const [a, b] = [at(grid, 20, 128), at(grid, 235, 128)]
    const mark: [number, number] = [(a[0] + b[0]) / 2, a[1]]
    for (const type of ['buoy_isolated_danger', 'beacon_isolated_danger']) {
      const { routes } = await go(grid, [20, 128], [235, 128], { seamap: async (ids) => ids.map((t) => vectorTile([{ layer: 'seamark', type: 1, points: [mark], properties: { type } }], 14, t.x, t.y)) })
      const { line, clearOfRocks } = routes[0]!
      expect(clearOfRocks).toBe(100)
      expect(Math.min(...line.slice(1).map((p, k) => nearestOn(line[k]!, p, mark).off))).toBeGreaterThan(95)
    }
  })

  it('between a red and a cardinal mark close together where a recommended track leads through, else round the outside (Esbjerg, 2027-01-01)', async () => {
    const grid = water(() => {})
    const way = async (track: boolean) => {
      const marks: Shape[] = [
        { layer: 'seamark', type: 1, points: [at(grid, 128, 125)], properties: { type: 'buoy_lateral', category: 'port' } },
        { layer: 'seamark', type: 1, points: [at(grid, 128, 132)], properties: { type: 'buoy_cardinal', category: 'north' } },
        ...(track ? [{ layer: 'seamark', type: 2, points: [at(grid, 100, 128), at(grid, 156, 128)], properties: { type: 'recommended_track' } } satisfies Shape] : []),
      ]
      const { line } = (await go(grid, [20, 128], [235, 128], { seamap: async (ids) => ids.map((t) => vectorTile(marks, 14, t.x, t.y)) })).routes[0]!
      const places = line.map((p) => grid.positionOf(...p))
      const k = places.findIndex((p) => p.x >= 128)
      const [a, b] = [places[k - 1]!, places[k]!]
      return a.y + ((b.y - a.y) * (128 - a.x)) / (b.x - a.x)
    }
    expect(await way(false)).toBeLessThan(125)
    const y = await way(true)
    expect(y).toBeGreaterThan(125)
    expect(y).toBeLessThan(131)
  })

  it('a row of buoys for pleasure craft outside a fairway is not crossed out and back for a short cut (Buiten-IJ, 2026-12-28)', async () => {
    const grid = water(() => {})
    // a fairway of 300 m that bends to the north and back, with room for pleasure craft south of its green buoys
    const row = (south: number, bend: number) => Array.from({ length: 9 }, (_, k) => at(grid, 84 + k * 11, Math.round(128 - bend * Math.sin((k * Math.PI) / 8) + south / grid.cellM)))
    const seamap = (extra: boolean, bend: number): NonNullable<Parameters<typeof suggestOn>[3]['seamap']> => async (ids) =>
      ids.map((t) =>
        vectorTile(
          ([[-400, 'port'], [-100, 'starboard'], ...(extra ? [[100, 'danger_left']] : [])] as [number, string][]).flatMap(([south, category]) =>
            row(south, bend).map((p) => ({ layer: 'seamark' as const, type: 1 as const, points: [p], properties: { type: 'buoy_lateral', category } })),
          ),
          14,
          t.x,
          t.y,
        ),
      )
    const crossed = async (extra: boolean, bend: number) => {
      const outer = row(100, bend)
      const { line } = (await go(grid, [20, 128], [235, 128], { seamap: seamap(extra, bend) })).routes[0]!
      const side = (p: number[], q: number[], r: number[]) => Math.sign((q[0]! - p[0]!) * (r[1]! - p[1]!) - (q[1]! - p[1]!) * (r[0]! - p[0]!))
      return outer.slice(1).filter((q, i) => line.slice(1).some((b, k) => side(outer[i]!, q, line[k]!) !== side(outer[i]!, q, b) && side(line[k]!, b, outer[i]!) !== side(line[k]!, b, q))).length
    }
    // the flatter one: along the row, it slipped round the outside of the buoy at the top
    for (const bend of [25, 14]) {
      // since 2027-01-02 the fairway's own marks keep it in already
      expect(await crossed(false, bend)).toBe(0)
      expect(await crossed(true, bend)).toBe(0)
    }
  })

  it('a row of green-white buoys by itself, round a corner at a cardinal mark, is gone round, not cut through; one turn close to the corner (Trintelhaven, 2026-12-28)', async () => {
    const grid = water((set) => set(0, 100, 60, 156, LAND))
    // from the land out to the corner in the east and back, some 700 m from one to the next
    const arm = (dir: number) => Array.from({ length: 5 }, (_, k): [number, number] => at(grid, 64 + k * 15, 128 + dir * (52 - k * 11)))
    const corner = at(grid, 131, 128)
    const seamap: NonNullable<Parameters<typeof suggestOn>[3]['seamap']> = async (ids) =>
      ids.map((t) => vectorTile([
        ...[...arm(1), ...arm(-1)].map((p) => ({ layer: 'seamark' as const, type: 1 as const, points: [p], properties: { type: 'buoy_lateral', category: 'danger_left' } })),
        { layer: 'seamark' as const, type: 1 as const, points: [corner], properties: { type: 'buoy_cardinal', category: 'east' } },
      ], 14, t.x, t.y))
    const { line } = (await go(grid, [105, 20], [105, 236], { seamap })).routes[0]!
    const cells = line.map((p) => grid.positionOf(...p))
    const crossing = cells.slice(1).flatMap((b, k) => {
      const c = cells[k]!
      return (c.y - 128) * (b.y - 128) <= 0 ? [c.x + ((b.x - c.x) * (128 - c.y)) / (b.y - c.y || 1)] : []
    })
    expect(Math.min(...crossing)).toBeGreaterThan(131)
    expect(Math.max(...crossing)).toBeLessThan(145)
    expect(line.length).toBeLessThanOrEqual(4)
    // into it, to a place inside: crossed once
    expect((await go(grid, [105, 20], [80, 128], { seamap })).status).toBe('ok')
  })

  it('in the middle between buoys, not along the ones on the inside of the bend (Elbe, 2026-12-28)', async () => {
    // red and green buoys, 14 cells either side of the middle of a fairway that bends to the north and back, shallow beside it
    const middle = (x: number) => 150 - 30 * Math.sin(((x - 30) * Math.PI) / 195)
    const grid = water((set) => {
      for (let x = 30; x < 225; x++) {
        set(x, Math.round(middle(x)) + 16, x, Math.round(middle(x)) + 32, 50)
        set(x, Math.round(middle(x)) - 32, x, Math.round(middle(x)) - 16, 50)
      }
    })
    const buoys = Array.from({ length: 14 }, (_, k) => 30 + k * 15).flatMap((x) => [['port', -14], ['starboard', 14]].map(([category, off]) => ({ place: at(grid, x, Math.round(middle(x)) + Number(off)), category: String(category) })))
    const { line } = (await go(grid, [32, 150], [223, 150], {
      seamap: async (ids) => ids.map((t) => vectorTile(buoys.map(({ place, category }) => ({ layer: 'seamark' as const, type: 1 as const, points: [place], properties: { type: 'buoy_lateral', category } })), 14, t.x, t.y)),
    })).routes[0]!
    // how far off the middle in all, in cells; the ends lie on it
    const cells = line.map((p) => grid.positionOf(...p))
    const off = cells.slice(1).flatMap((b, k) => Array.from({ length: Math.ceil(b.x - cells[k]!.x) }, (_, i) => {
      const t = i / (b.x - cells[k]!.x)
      const [x, y] = [cells[k]!.x + i, cells[k]!.y + (b.y - cells[k]!.y) * t]
      return Math.abs(y - middle(x))
    }))
    expect(off.reduce((x, y) => x + y) / off.length).toBeLessThan(4)
    expect(line.length).toBeLessThan(6)
  })

  /** A fairway mapped as an area, by its corners in cells. */
  const mapped = (grid: Grid, corners: [number, number][]) => [
    vectorTile([{ layer: 'seamark', type: 3, points: [...corners, corners[0]!].map(([x, y]) => grid.placeAt(x, y)), properties: { type: 'fairway' } }], 11, 1055, 668),
  ]
  /** How much of the route lies inside it (m), and how long the route is. */
  const insideOf = async (grid: Grid, corners: [number, number][], from: [number, number], to: [number, number], known = true, seamap?: NonNullable<Parameters<typeof suggestOn>[3]['seamap']>) => {
    const tiles = mapped(grid, corners)
    const found = await suggestOn(grid, at(grid, ...from), at(grid, ...to), { draft: 1.9, ...(seamap ? { seamap } : {}) }, known ? tiles : [])
    const line = 'routes' in found ? found.routes[0]!.line : []
    const cells = fairwayCells(tiles, 11, grid)
    let sum = 0
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [line[k - 1]!, line[k]!]
      for (let t = 0; t < 1000; t++) if (cells.has(grid.cellAt(a[0] + ((b[0] - a[0]) * t) / 1000, a[1] + ((b[1] - a[1]) * t) / 1000))) sum += distances([a, b])[1]! / 1000
    }
    return { inside: sum, length: distances(line).at(-1)!, line }
  }

  it('a fairway mapped as an area: no detour to one in open water, but one near shallows (Helsinki and the IJsselmeer, 2026-12-28)', async () => {
    const [from, to]: [number, number][] = [[20, 128], [235, 128]]
    const south = (y: number): [number, number][] => [[30, y], [225, y], [225, y + 10], [30, y + 10]]
    const open = water(() => {})
    expect(fairwayCells(mapped(open, south(144)), 11, open).size).toBe(195 * 10)
    expect((await insideOf(open, south(144), from!, to!)).inside).toBeLessThan(500)
    const banks = water((set) => set(20, 162, 235, 172, 50))
    expect((await insideOf(banks, south(144), from!, to!, false)).inside).toBeLessThan(500)
    expect((await insideOf(banks, south(144), from!, to!)).inside).toBeGreaterThan(5000)
  })

  it('stays on a mapped fairway through a bend where the short cut saves little (Roompot, 2026-12-28)', async () => {
    // from the west to its middle, 10 cells south of the straight way, and on to the east
    const bend: [number, number][] = [[60, 122], [128, 132], [196, 122], [196, 130], [128, 140], [60, 130]]
    const open = water(() => {})
    const buoys = [100, 128, 156].map((x) => at(open, x, x === 128 ? 131 : 127))
    const seamap: NonNullable<Parameters<typeof suggestOn>[3]['seamap']> = async (ids) =>
      ids.map((t) => vectorTile(buoys.map((p) => ({ layer: 'seamark' as const, type: 1 as const, points: [p], properties: { type: 'buoy_lateral', category: 'port' } })), 14, t.x, t.y))
    const { inside, length } = await insideOf(open, bend, [64, 126], [192, 126], true, seamap)
    // but for a cell at its corner; straight it is 0.42
    expect(inside / length).toBeGreaterThan(0.85)
    // a ships' lane without red and green buoys, no shallows near: straight on (north of the Houtribsluis, 2026-12-28)
    const lane = await insideOf(open, bend, [64, 126], [192, 126])
    expect(lane.line).toHaveLength(2)
  })

  it('plenty of water under the keel: straight on, though it is deeper close by (IJsselmeer, 2026-12-28)', async () => {
    // 2 m to spare all the way; a channel 1.5 m deeper bends away to the north and back
    const lake = water((set) => {
      set(0, 0, 255, 255, 420)
      for (let x = 20; x <= 235; x++) set(x, Math.round(120 - 18 * Math.sin(((x - 20) * Math.PI) / 215)), x, Math.round(128 - 18 * Math.sin(((x - 20) * Math.PI) / 215)), 570)
    })
    expect((await go(lake)).routes[0]!.line).toHaveLength(2)
  })

  describe('two rows of buoys that meet at a red-green one, round a shoal (the Vrouwezand before Stavoren, 2026-12-28)', () => {
    // red ones to the east, green ones to the north-east, 13 cells (600 m) apart; the shoal between is deep enough for the boat
    const tip: [number, number] = [70, 128]
    const red = Array.from({ length: 9 }, (_, k): [number, number] => [80 + k * 13, 137 + Math.min(k, 3) * 6])
    const green = Array.from({ length: 7 }, (_, k): [number, number] => [77 + k * 8, 118 - k * 10])
    const seamap = (grid: Grid): NonNullable<Parameters<typeof suggestOn>[3]['seamap']> => {
      const mark = (category: string) => (p: [number, number]) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(grid, ...p)], properties: { type: 'buoy_lateral', category } })
      const marks = [...red.map(mark('port')), ...green.map(mark('starboard')), mark('preferred_channel_port')(tip)]
      return async (ids) => ids.map((t) => vectorTile(marks, 14, t.x, t.y))
    }
    /** Where a line crosses the row of a colour, the tip's gap with it. */
    const crossed = (grid: Grid, line: [number, number][], row: [number, number][]) => {
      const cells = line.map((p) => grid.positionOf(...p))
      const side = (p: number[], q: number[], x: number, y: number) => Math.sign((q[0]! - p[0]!) * (y - p[1]!) - (q[1]! - p[1]!) * (x - p[0]!))
      const all = [tip, ...row].map(([x, y]): [number, number] => [x + 0.5, y + 0.5])
      return all.slice(1).filter((q, i) => cells.slice(1).some((b, k) => {
        const [a, p] = [cells[k]!, all[i]!]
        return side(p, q, a.x, a.y) !== side(p, q, b.x, b.y) && side([a.x, a.y], [b.x, b.y], p[0]!, p[1]!) !== side([a.x, a.y], [b.x, b.y], q[0]!, q[1]!)
      })).length
    }

    it('goes round the tip, not across both, where that is hardly longer', async () => {
      // the green ones end at the shore
      const grid = water((set) => set(118, 20, 200, 66, LAND))
      const { line } = (await go(grid, [100, 235], [96, 30], { seamap: seamap(grid) })).routes[0]!
      expect([crossed(grid, line, red), crossed(grid, line, green)]).toEqual([0, 0])
    })

    it('to a place between them: across one, once', async () => {
      const grid = water(() => {})
      const { line } = (await go(grid, [150, 235], [150, 110], { seamap: seamap(grid) })).routes[0]!
      expect([crossed(grid, line, red), crossed(grid, line, green)]).toEqual([1, 0])
    })
  })

  describe('a bar between a harbour and the open sea (Vlieland, 2026-12-31)', () => {
    // the sea to the north, 3.3 m on the bar, and a buoyed channel of 6 m through it 4 km to the west
    const coast = (sea: number, bar = 330) => water((set) => {
      set(0, 0, 255, 110, sea)
      set(0, 111, 255, 150, bar)
      set(30, 111, 42, 150, 600)
      set(0, 215, 255, 255, LAND)
    })
    const over = async (grid: Grid, buoys = true, rows = [108, 118, 128, 138, 148, 158], { safeWater, to = [110, 12] }: { safeWater?: [number, number]; to?: [number, number] } = {}) => {
      const pairs = rows.flatMap((y) => [['starboard', 32, y], ['port', 40, y]] as const)
      const marks = pairs.map(([category, x, y]) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(grid, x, y)], properties: { type: 'buoy_lateral', category } }))
      const before: Shape[] = safeWater ? [{ layer: 'seamark', type: 1, points: [at(grid, ...safeWater)], properties: { type: 'buoy_safe_water' } }] : []
      // every tile has all of them
      const seamap = async (ids: { x: number; y: number }[]) => ids.map((t) => vectorTile([...(buoys ? marks : []), ...before], 14, t.x, t.y))
      const { routes } = await go(grid, [110, 185], to, { seamap })
      const { line } = routes[0]!
      return { bar: through(grid, line, grid.depth[130 * grid.width + 200]!), routes, line }
    }

    it('out by the buoyed channel, not over the bar', async () => {
      const { bar, routes } = await over(coast(2000))
      expect(bar).toBeLessThan(2)
      // nor is the way over it offered as the shortest
      expect(routes).toHaveLength(1)
    })

    it('past its last buoy, not out between two of them before', async () => {
      // the marks go on into the sea, 11 m deep there: enough to turn off sooner
      const grid = coast(1100)
      const { line } = await over(grid, true, [58, 68, 78, 88, 98, 108, 118, 128, 138, 148, 158])
      const cells = line.map((p) => grid.positionOf(...p))
      // where it comes past the red ones' side, x 40.5, going to the sea
      const out = cells.slice(1).flatMap((b, k) => {
        const a = cells[k]!
        return a.x < 40.5 && b.x > 40.5 && b.y < a.y ? [a.y + ((b.y - a.y) * (40.5 - a.x)) / (b.x - a.x)] : []
      })
      expect(out.at(0)).toBeLessThan(58.5)
    })

    it('round it by deep water without buoys where that is hardly longer (Morbihan, 2027-01-01)', async () => {
      // deep west of x `edge`, without a mark
      const beside = async (edge: number) => (await over(water((set) => {
        set(0, 0, 255, 255, 2000)
        set(edge, 111, 255, 150, 330)
        set(0, 215, 255, 255, LAND)
      }), false)).bar
      expect(await beside(92)).toBeLessThan(2)
      // about as much longer as the bar is wide
      expect(await beside(50)).toBeGreaterThan(35)
    })

    it('by way of the safe water mark before that channel, more than a kilometre off the line; not one before a channel it does not go by (Esbjerg, 2027-01-01)', async () => {
      const rows = [108, 118, 128, 138, 148, 158]
      const off = (grid: Grid, line: [number, number][], mark: [number, number]) => Math.min(...line.slice(1).map((p, k) => nearestOn(line[k]!, p, at(grid, ...mark)).off))
      const grid = coast(2000)
      const mark: [number, number] = [79, 56]
      const to: [number, number] = [200, 12]
      expect(off(grid, (await over(grid, true, rows, { to })).line, mark)).toBeGreaterThan(1000)
      expect(off(grid, (await over(grid, true, rows, { safeWater: mark, to })).line, mark)).toBeLessThan(150)
      // deep enough to go straight out, 3 km beside the buoys
      const deep = coast(2000, 500)
      const other: [number, number] = [86, 98]
      expect((await over(deep, true, rows, { safeWater: other })).line).toEqual((await over(deep)).line)
    })

    it('straight over it with 3 m under the keel, without a buoyed channel, or on a lake', async () => {
      expect((await over(coast(2000, 500))).bar).toBeGreaterThan(35)
      expect((await over(coast(2000), false)).bar).toBeGreaterThan(35)
      expect((await over(coast(900))).bar).toBeGreaterThan(35)
    })
  })

  it('straight over the edge of a buoyed fairway to a harbour behind it, not round its last buoy (Oudeschild, 2026-12-28)', async () => {
    const grid = water(() => {})
    const row = (category: string, y: number) => Array.from({ length: 9 }, (_, k) => ({ layer: 'seamark' as const, type: 1 as const, points: [at(grid, 68 + k * 13, y)], properties: { type: 'buoy_lateral', category } }))
    const marks = [...row('port', 128), ...row('starboard', 104)]
    const { line } = (await go(grid, [76, 116], [76, 200], { seamap: async (ids) => ids.map((t) => vectorTile(marks, 14, t.x, t.y)) })).routes[0]!
    // the row ends at x 68
    for (const p of line) expect(grid.positionOf(...p).x).toBeGreaterThan(70)
  })

  it('few turns in the bend of a mapped fairway, and not along its edge (Enkhuizen north of the locks, 2026-12-28)', async () => {
    // it bends round shallows in several short steps, their corners on its inner side
    const inner: [number, number][] = [[40, 200], [90, 160], [110, 140], [122, 120], [128, 100], [130, 40]]
    const outer: [number, number][] = [[146, 40], [144, 104], [137, 127], [122, 150], [100, 172], [48, 214]]
    const banks = water((set) => {
      inner.slice(1).forEach(([x, y], k) => {
        const [a, b] = inner[k]!
        for (let i = 0; i <= 60; i++) set(20, Math.round(b + ((y - b) * i) / 60) - 6, Math.round(a + ((x - a) * i) / 60) - 4, Math.round(b + ((y - b) * i) / 60) - 3, 50)
      })
    })
    const { inside, length, line } = await insideOf(banks, [...inner, ...outer], [50, 201], [138, 45])
    expect(inside / length).toBeGreaterThan(0.95)
    expect(line).toHaveLength(4)
  })

  it('no bend in open water that a straight leg spares (the Markermeer before Enkhuizen, 2026-12-28)', async () => {
    const banks = water((set) => {
      set(119, 182, 147, 222, 50)
      set(110, 166, 157, 197, 50)
    })
    const { routes } = await go(banks, [128, 235], [128, 20])
    // round them with one corner, not two
    expect(routes[0]!.line).toHaveLength(3)
  })

  it('stays in a mapped fairway past the cardinal marks on its edge (Helsinki, Den Helder, 2026-12-28)', async () => {
    // shallows beside it, the marks' dangerous side towards the fairway: before, the line went round behind them
    const banks = water((set) => set(20, 162, 235, 172, 50))
    const marks = [90, 128, 166].map((x) => at(banks, x, 143))
    const seamap: NonNullable<Parameters<typeof suggestOn>[3]['seamap']> = async (ids) =>
      ids.map((t) => vectorTile(marks.map((p) => ({ layer: 'seamark' as const, type: 1 as const, points: [p], properties: { type: 'buoy_cardinal', category: 'north' } })), 14, t.x, t.y))
    const { inside, length } = await insideOf(banks, [[30, 144], [225, 144], [225, 154], [30, 154]], [32, 149], [223, 149], true, seamap)
    expect(inside / length).toBeGreaterThan(0.95)
  })

  it('water of unknown depth and doubtful water: used for an entrance, not as a shortcut', async () => {
    for (const code of [UNKNOWN, DOUBTFUL]) {
      const entrance = water((set) => {
        set(200, 0, 204, 255, LAND)
        set(200, 126, 204, 130, code)
      })
      const { status, routes } = await go(entrance)
      expect(status).toBe('ok')
      expect(depthsOf(entrance, routes[0]!.line)).toEqual([1000, code])
      const shortcut = water((set) => set(90, 118, 160, 138, code))
      expect(through(shortcut, (await go(shortcut)).routes[0]!.line, code)).toBeLessThan(3)
    }
  })

  it('an end on land is moved to the nearest large water and it is said how far; a pond is none', async () => {
    const grid = water((set) => {
      set(0, 0, 60, 255, LAND)
      set(28, 126, 32, 130, 1000)
    })
    const found = await go(grid, [30, 128])
    expect(found.status).toBe('ok')
    expect('moved' in found && found.moved[0] / grid.cellM).toBeCloseTo(31, 0)
    expect('moved' in found && found.moved[1]).toBeLessThan(1)
    expect((await go(water((set) => set(0, 0, 200, 255, LAND)), [20, 128])).status).toBe('no_water')
  })

  it('an end far within too shallow water is reached through it, not moved to deep water elsewhere; close by it is moved', async () => {
    const flats = (from: number) => water((set) => {
      set(from, 0, 235, 255, 50)
      // the nearest deep water: another one, behind land
      set(236, 0, 238, 255, LAND)
    })
    const grid = flats(185)
    const far = await go(grid)
    expect(far.status).toBe('shallow')
    expect('moved' in far && Math.max(...far.moved)).toBeLessThan(1)
    const [lon, lat] = at(grid, 235, 128)
    expect(far.routes[0]!.line.at(-1)![0]).toBeCloseTo(lon!, 6)
    expect(far.routes[0]!.line.at(-1)![1]).toBeCloseTo(lat!, 6)
    const near = await go(flats(230))
    expect(near.status).toBe('ok')
    expect('moved' in near && near.moved[1] / grid.cellM).toBeCloseTo(6, 0)
  })

  it('to a harbour reached at high water: straight over what is deeper than its entrance, not round it; low water further off', async () => {
    // off Harwich: 4 km of 1.2 m with deep water round it, then a channel falling dry by 1.5 m between flats falling dry by 1.7 m
    const [from, to] = [[1.3, 51.9], [1.42, 51.9]]
    const area = areaAround(from!, to!)!
    const grid = emptyGrid(area)
    grid.depth.fill(1000)
    const [a, b] = [grid.positionOf(from![0]!, from![1]!), grid.positionOf(to![0]!, to![1]!)]
    const [ax, ay, bx] = [Math.floor(a.x), Math.floor(a.y), Math.floor(b.x)]
    const set = (x0: number, y0: number, x1: number, y1: number, d: number) => {
      for (let y = y0; y <= y1; y++) grid.depth.fill(d, y * grid.width + x0, y * grid.width + x1 + 1)
    }
    const [flat, bar] = [bx - 40, ay - 25]
    set(flat - 90, bar, flat - 5, ay + 60, 120)
    set(flat, 0, grid.width - 1, grid.height - 1, -170)
    set(flat, ay - 1, bx + 2, ay + 1, -150)
    const found = await suggestOn(grid, from!, to!, { draft: 1.8 })
    expect(found).toMatchObject({ status: 'shallow' })
    const { line, length } = 'routes' in found ? found.routes[0]! : { line: [], length: Infinity }
    expect(length / distances([from!, to!])[1]!).toBeLessThan(1.02)
    expect(depthsOf(grid, line)).toContain(120)
    // the depths themselves stay those of the lowest tide
    expect(grid.depth[ay * grid.width + bx]).toBe(-150)

    const high = atHighWater(grid, [from!, to!], [to!], 1.8)!
    const cell = (km: number) => ay * grid.width + bx - Math.round((km * 1000) / grid.cellM)
    expect([high.raised![cell(1)], high.depth[cell(1)]]).toEqual([330, 180])
    expect(high.raised![(ay + 5) * grid.width + ax]).toBe(330)
    expect(atHighWater(grid, [from!, to!], [to!], -1.6)).toBeNull()
    // at most as the highest tide
    expect(atHighWater(grid, [from!, to!], [to!], 9)!.raised![cell(1)]).toBeLessThan(500)
    // further than an hour's sail from the harbour
    const beyond = ay * grid.width + bx - Math.round(9400 / grid.cellM)
    expect(high.raised![beyond]).toBe(0)
  })

  it('no tide, no high water to wait for', () => {
    const [from, to] = [[10.2, 54.45], [10.3, 54.45]]
    const grid = emptyGrid(areaAround(from!, to!)!)
    grid.depth.fill(50)
    expect(atHighWater(grid, [from!, to!], [to!], 1.8)).toBeNull()
  })

  it('stays off the map\'s land where the depths know of none, and says when rocks could not be looked up', async () => {
    // open water by the depths over the Afsluitdijk at Kornwerderzand; the map's tiles know the dike
    const source = tileSource(new URL('./fixtures/seamap', import.meta.url).href)
    const seamap = async (tiles: { x: number; y: number }[]) => Promise.all(tiles.map(async (t) => ({ ...t, data: await source(14, t.x, t.y) })))
    const area = areaAround([5.345, 53.085], [5.35, 53.07])!
    const grid = emptyGrid(area)
    grid.depth.fill(1000)
    const opts = { draft: 1.9, seamap }
    const found = await suggestOn(grid, [5.345, 53.085], [5.35, 53.07], opts)
    const line = 'routes' in found ? found.routes[0]!.line : []
    // straight across it would be 1.7 km
    expect(distances(line).at(-1)!).toBeGreaterThan(2000)
    expect('routes' in found && found.routes[0]!.clearOfRocks).toBe(100)
    const offline = await suggestOn(grid, [5.345, 53.085], [5.35, 53.07], { draft: 1.9, seamap: async () => Promise.reject(new Error('offline')) })
    expect(offline).toMatchObject({ status: 'ok', routes: [{ clearOfRocks: null }] })
  })

  it('too far apart, and stopped', async () => {
    expect(areaAround([4.8, 53], [-9, 38])).toBeNull()
    expect(areaAround([4.785, 52.965], [5.408, 53.175])).toMatchObject({ rows: expect.any(Number) })
    await expect(go(water(() => {}), undefined, undefined, { signal: AbortSignal.abort(new Error('gone')) })).rejects.toThrow('gone')
  })
})
