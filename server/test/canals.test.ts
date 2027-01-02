import { describe, expect, it } from 'vitest'
import { distances, simplify } from '../src/geo/line.ts'
import { mercatorX, mercatorY, type Tile } from '../src/geo/tiles.ts'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import type { Listing, RegisterObject } from '../src/registers/register.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import { breakwatersAlong } from '../src/seamap/breakwaters.ts'
import { landAlong } from '../src/seamap/land.ts'
import { tilesAlong } from '../src/seamap/tiles.ts'
import { overOtherWater } from '../src/seamap/other-water.ts'
import { DRYING, LAND, UNKNOWN } from '../src/seascape/tiles.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** One search over open water and canals (0.34), on 256 × 256 cells of 46 m: two seas with land between, and what the tiles draw on it. */
const [X, Y] = [1055, 668]
const seas = (from = 100, to = 150): Grid => {
  const grid = emptyGrid({ x: X, y: Y, columns: 1, rows: 1 })
  grid.depth.fill(1000)
  for (let y = 0; y < grid.height; y++) grid.depth.fill(LAND, y * grid.width + from, y * grid.width + to + 1)
  return grid
}

/** In cells of the grid. */
type Point = [number, number]
/** One tile with these shapes, at zoom 11 or (`x`, `y`) at 14. */
const tile = (grid: Grid, shapes: Shape[], zoom = 11, x = X, y = Y): Tile => vectorTile(shapes.map((s) => ({ ...s, points: s.points.map((p) => grid.placeAt(...p)) })), zoom, x, y)
const canal = (...points: Point[]): Shape => ({ layer: 'waterway', type: 2, points, properties: { category: 'canal' } })
const bridge = (at: Point, id: number, category: string, clearance?: number, name = `Bridge ${id}`): Shape => ({
  layer: 'seamark', type: 1, points: [at],
  properties: { type: 'bridge', osm_id: id, name, category, ...(clearance === undefined ? {} : { [`seamark:bridge:clearance_height${category === 'opening' ? '_closed' : ''}`]: clearance }) },
})
const box = (layer: 'land' | 'water', [x0, y0]: Point, [x1, y1]: Point, properties: Shape['properties'] = {}): Shape => ({ layer, type: 3, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], properties })
/** The same shapes at zoom 14, wherever a tile is asked for. */
const close = (grid: Grid, shapes: Shape[]) => async (ids: { x: number; y: number }[]): Promise<Tile[]> => ids.map((t) => tile(grid, shapes, 14, t.x, t.y))

const [WEST, EAST]: [Point, Point] = [[30, 128], [220, 128]]
const go = async (grid: Grid, shapes: Shape[], more: Partial<Parameters<typeof suggestOn>[3]> = {}, register?: Listing[]) => {
  const found = await suggestOn(grid, grid.placeAt(...WEST), grid.placeAt(...EAST), { draft: 1.9, airHeight: 17, beam: 3.8, ...more }, [tile(grid, shapes)], register)
  const [route] = 'routes' in found ? found.routes : []
  // where it lies on its way through the land, every cell: straight pieces have no points of their own
  const line = route?.line.map((p) => grid.positionOf(...p)) ?? []
  const ys: number[] = []
  for (let x = 106; x < 145; x++) {
    const k = line.findIndex((p, i) => i > 0 && line[i - 1]!.x <= x && p.x > x)
    if (k > 0) ys.push(line[k - 1]!.y + ((line[k]!.y - line[k - 1]!.y) * (x - line[k - 1]!.x)) / (line[k]!.x - line[k - 1]!.x))
  }
  return { ...found, route, ys }
}
/** Two canals through the land: the short one straight on, the other further south. */
const short = canal([95, 128], [155, 128])
const long = canal([95, 195], [155, 195])

describe('suggested routes through canals (0.34)', () => {
  it('no way without a canal; with one exactly along it, open water on both sides', async () => {
    const grid = seas()
    expect((await go(grid, [])).status).toBe('no_way')
    const bent = canal([95, 128], [110, 140], [140, 140], [155, 128])
    const { status, route, ys } = await go(grid, [bent])
    expect(status).toBe('ok')
    expect(ys.length).toBeGreaterThan(20)
    expect(Math.max(...ys)).toBeCloseTo(140, 0)
    expect(route!.length).toBeCloseTo(distances(route!.line).at(-1)!, 3)
    expect(route!.passed!.canals / grid.cellM).toBeGreaterThan(45)
    expect(route!.line[0]).toEqual(grid.placeAt(...WEST))
    expect(route!.line.at(-1)).toEqual(grid.placeAt(...EAST))
  })

  it('open water rather than a canal, unless the way round is long', async () => {
    const gap = (to: number) => {
      const grid = seas()
      for (let y = to; y < grid.height; y++) grid.depth.fill(1000, y * grid.width + 100, y * grid.width + 151)
      return grid
    }
    expect((await go(gap(140), [short])).route!.passed!.canals).toBe(0)
    expect((await go(gap(250), [short])).route!.passed!.canals).toBeGreaterThan(0)
  })

  it('over water the depths show a mapped line is not followed bend by bend: straight up the channel (Krabbersgat)', async () => {
    const grid = seas()
    // nine cells wide, just deep enough: tight; the line on the map runs beside its northern shore, in bends
    for (let y = 124; y <= 132; y++) grid.depth.fill(220, y * grid.width + 100, y * grid.width + 151)
    const wandering = canal([95, 126], [105, 125.4], [112, 126.6], [120, 125.3], [128, 126.6], [136, 125.4], [144, 126.5], [155, 126])
    const { status, route, ys } = await go(grid, [wandering])
    expect(status).toBe('ok')
    expect(route!.line.length).toBeLessThanOrEqual(4)
    expect(Math.min(...ys)).toBeGreaterThan(126.7)
  })

  it('a fairway drawn over ground that falls dry is left for deep water, and followed where there is none, the survey is coarse, or marks agree with it (the Slenk)', async () => {
    const fairway: Shape = { ...short, properties: { category: 'fairway' } }
    const flats = (deep: boolean, coarse = 0) => {
      const grid = seas()
      for (let y = 0; y < grid.height; y++) {
        const gap = deep && y >= 225 && y <= 235
        grid.depth.fill(gap ? 1000 : -50, y * grid.width + 100, y * grid.width + 151)
        if (!gap) grid.coarse.fill(coarse, y * grid.width + 100, y * grid.width + 151)
      }
      return grid
    }
    const round = await go(flats(true), [fairway])
    expect(round.status).toBe('ok')
    expect(Math.min(...round.ys)).toBeGreaterThan(200)
    // red and green marks that agree with it: the survey may be the older one
    const marks = [90, 105, 120, 135, 150, 160].flatMap((x) => (['port', 'starboard'] as const).map((side): Shape => ({ layer: 'seamark', type: 1, points: [[x, side === 'port' ? 126.5 : 129.5]], properties: { type: 'buoy_lateral', category: side } })))
    for (const [grid, shapes] of [[flats(false), [fairway]], [flats(true, 1), [fairway]], [flats(true), [fairway, ...marks]]] as const) {
      const over = await go(grid, [...shapes])
      expect(over.status).toBe('ok')
      expect(over.ys.length).toBeGreaterThan(20)
      expect(Math.max(...over.ys)).toBeLessThan(130)
    }
  })

  it('out of a canal at its end, not over the narrow bank between it and the sea (Clachnaharry, owner, 2027-01-02)', async () => {
    const grid = seas()
    // the sea goes on along the canal's southern bank, which is narrower than a cell; no depths are known right beside it
    for (let y = 128; y < 200; y++) grid.depth.fill(y < 132 ? UNKNOWN : 1000, y * grid.width + (y < 129 ? 126 : 100), y * grid.width + 141)
    const line = canal([95, 128.3], [110, 112], [125, 128.3], [155, 128.3])
    // water of unknown depth right beside it is no short cut, even where the map shows no bank (2027-01-02)
    const open = await go(grid, [line], { seamap: close(grid, [line]) })
    expect(Math.min(...open.ys)).toBeLessThan(115)
    const shapes = [line, box('land', [98, 128.7], [141, 128.95])]
    const { status, ys } = await go(grid, [line], { seamap: close(grid, shapes) })
    expect(status).toBe('ok')
    expect(ys.length).toBeGreaterThan(20)
    // along the canal, which bends to the north
    expect(Math.min(...ys)).toBeLessThan(115)
    expect(Math.max(...ys)).toBeLessThan(128.7)
  })

  it('a river drawn over a bank that falls dry, deep water right beside: by the deep water; where there is none, along the river (Hamford Water, 2026-12-28)', async () => {
    const river: Shape = { ...short, properties: { category: 'river' } }
    const banks = (deep: boolean) => {
      const grid = seas()
      grid.coarse.fill(0)
      for (let y = 118; y <= 134; y++) grid.depth.fill(DRYING, y * grid.width + 100, y * grid.width + 151)
      if (deep) for (let y = 125; y <= 126; y++) grid.depth.fill(400, y * grid.width + 100, y * grid.width + 151)
      return grid
    }
    const beside = await go(banks(true), [river])
    expect(beside.status).toBe('ok')
    expect(Math.max(...beside.ys)).toBeLessThan(127)
    expect(beside.route!.passed!.canals).toBe(0)
    const only = await go(banks(false), [river])
    expect(only.status).toBe('ok')
    expect(Math.min(...only.ys)).toBeGreaterThan(127.5)
  })

  it('a canal\'s bends of a few metres are no points of the route where there is water on both sides; where there is not, or at a bridge, they stay', async () => {
    // bends of 7 m, in cells of 46 m
    const bends = canal([95, 128], ...Array.from({ length: 9 }, (_, i): Point => [105 + i * 5, 128 + (i % 2 ? 0.15 : 0)]), [155, 128])
    const inland = async (more: Shape[]) => {
      const grid = seas()
      const { status, route } = await go(grid, [bends], { seamap: close(grid, [bends, ...more]) })
      expect(status).toBe('ok')
      return route!.line.filter((p) => grid.positionOf(...p).x > 103 && grid.positionOf(...p).x < 147).length
    }
    // the banks: 90 m away, or 5 m beside the line
    const banks = (off: number) => [box('land', [99, 120], [152, 128 - off]), box('land', [99, 128.15 + off], [152, 136])]
    const wide = await inland(banks(2))
    expect(wide).toBeLessThanOrEqual(2)
    expect(await inland(banks(0.1))).toBeGreaterThanOrEqual(8)
  })

  it('round a bridge too low or of unknown height; one that opens is taken, and said', async () => {
    const grid = seas()
    const at: Point = [125, 128]
    const south = async (b: Shape) => Math.round((await go(grid, [short, long, b])).ys.at(5)!)
    expect(await south(bridge(at, 1, 'fixed', 5))).toBe(195)
    expect(await south(bridge(at, 1, 'fixed'))).toBe(195)
    expect(await south(bridge(at, 1, 'fixed', 20))).toBe(128)
    const opens = await go(grid, [short, long, bridge(at, 1, 'opening', 5)])
    expect(Math.round(opens.ys.at(5)!)).toBe(128)
    expect(opens.route!.passed!.bridges).toMatchObject([{ name: 'Bridge 1', verdict: 'mustOpen', clearance: 5 }])
  })

  it('without another way: under one of unknown height, never under one too low, which is named', async () => {
    const grid = seas()
    const unknown = await go(grid, [short, bridge([125, 128], 1, 'fixed')])
    expect(unknown.route!.passed!.bridges).toMatchObject([{ name: 'Bridge 1', verdict: 'unknown', clearance: null }])
    const low = await go(grid, [short, bridge([125, 128], 1, 'fixed', 5)])
    expect(low).toMatchObject({ status: 'no_way', blockers: [{ name: 'Bridge 1', kind: 'bridge', clearance: 5 }] })
    // nothing to say where no canal leads there at all
    expect(await go(grid, [])).not.toHaveProperty('blockers')
  })

  it('a bridge over open water: only through the span that opens, wherever the others are too low', async () => {
    // a strait 40 cells wide between the seas
    const grid = seas()
    for (let y = 100; y <= 140; y++) grid.depth.fill(1000, y * grid.width + 100, y * grid.width + 151)
    const spans = [104, 112, 120, 128, 136].map((y, k) => bridge([125, y], k + 1, 'fixed', 12, 'Long Bridge'))
    const crossing = async (shapes: Shape[]) => {
      const { status, route, blockers } = { blockers: undefined, ...(await go(grid, shapes)) }
      const line = route?.line.map((p) => grid.positionOf(...p)) ?? []
      const k = line.findIndex((p) => p.x > 125.5)
      const [a, b] = [line[k - 1], line[k]]
      return { status, blockers, route, y: a && b ? a.y + ((b.y - a.y) * (125.5 - a.x)) / (b.x - a.x) : null }
    }
    expect((await crossing([])).y).toBeCloseTo(128, 0)
    const opens = await crossing([...spans, bridge([125, 108], 9, 'opening', 11, 'The Opening Span')])
    expect(Math.abs(opens.y! - 108)).toBeLessThan(2)
    expect(opens.route!.passed!.bridges).toMatchObject([{ name: 'The Opening Span', verdict: 'mustOpen' }])
    expect(await crossing(spans)).toMatchObject({ status: 'no_way', blockers: [{ name: 'Long Bridge', kind: 'bridge' }] })
  })

  it('a barrier over open water is closed', async () => {
    const grid = seas()
    for (let y = 100; y <= 140; y++) grid.depth.fill(1000, y * grid.width + 100, y * grid.width + 151)
    const barrier: Shape = { layer: 'waterway', type: 2, points: [[125, 95], [125, 145]], properties: { category: 'dam' } }
    expect((await go(grid, [])).status).toBe('ok')
    expect((await go(grid, [barrier])).status).toBe('no_way')
  })

  it('the finer tiles close a canal that runs in a pipe, or is too narrow for the boat; a high one keeps out of narrow ones', async () => {
    const grid = seas()
    /** Land with a canal so many metres wide through it at `y`; all land but for that between `from` and `to`. */
    const banks = (metres: number): Shape[] => {
      const half = metres / 2 / grid.cellM
      return [box('land', [100, 110], [151, 128 - half]), box('land', [100, 128 + half], [151, 149])]
    }
    const south = async (shapes: Shape[], more: object = {}) => Math.round((await go(grid, [short, long], { seamap: close(grid, shapes), ...more })).ys.at(5)!)
    expect(await south(banks(30))).toBe(128)
    expect(await south([...banks(30), box('land', [120, 127], [122, 129])])).toBe(195)
    expect(await south(banks(4))).toBe(195)
    // 12 m: room enough, but not for a mast where bridges may be missing on the map
    expect(await south(banks(12))).toBe(195)
    expect(await south(banks(12), { airHeight: 3 })).toBe(128)
    const only = await go(grid, [short], { seamap: close(grid, banks(12)) })
    expect(only.status).toBe('ok')
    expect(only.route!.passed!.narrow).toBeGreaterThan(1000)
  })

  it('a canal that ends short of the water reaches it, but not over land; a gate and a bridge over its line are none', async () => {
    const grid = seas()
    /** Whether the way starts in the western sea: else it begins on the canal, up to 2 nm away. */
    const reaches = async (shapes: Shape[], near?: Shape[]) => {
      const found = await go(grid, shapes, near ? { seamap: close(grid, near) } : {})
      return 'moved' in found && found.moved[0] === 0
    }
    // 5 cells of 46 m between its end and the western sea
    const stops = canal([105, 128], [155, 128])
    expect(await reaches([stops])).toBe(true)
    expect(await reaches([canal([112, 128], [155, 128])])).toBe(false)
    const shore = [box('land', [100.5, 110], [103, 149])]
    expect(await reaches([stops], shore)).toBe(false)
    const thin = [box('land', [101.5, 110], [102.3, 149])]
    expect(await reaches([stops], thin)).toBe(false)
    const gate: Shape = { layer: 'waterway', type: 2, points: [[101.9, 127.9], [101.9, 128.1]], properties: { category: 'lock_gate' } }
    expect(await reaches([stops], [...thin, gate])).toBe(true)
    const named = { ...stops, properties: { category: 'canal', name: 'Great Canal' } }
    const through = (name: string): Shape => ({ layer: 'waterway', type: 2, points: [[99, 128], [105, 128]], properties: { category: 'flowline', name } })
    expect(await reaches([stops], [...shore, named, through('Great Canal')])).toBe(true)
    expect(await reaches([stops], [...shore, named, through('Little Brook')])).toBe(false)
  })

  it("a lock's gate or a bridge over a canal is no land the route crosses", async () => {
    const grid = seas()
    const line = [grid.placeAt(99, 128), grid.placeAt(106, 128)]
    const [lon, lat] = grid.placeAt(102, 128)
    const at = { x: Math.floor(mercatorX(lon, 2 ** 14)), y: Math.floor(mercatorY(lat, 2 ** 14)) }
    const land = (...more: Shape[]) => landAlong(line, [tile(grid, [box('land', [101, 127], [102.3, 129]), ...more], 14, at.x, at.y)])
    expect(land()).toHaveLength(1)
    expect(land({ layer: 'waterway', type: 2, points: [[101.7, 127.9], [101.7, 128.1]], properties: { category: 'lock_gate' } })).toEqual([])
    const named = (category: string): Shape => ({ layer: 'waterway', type: 2, points: [[99, 128], [105, 128]], properties: { category, name: 'Great Canal' } })
    expect(land(named('flowline'))).toHaveLength(1)
    expect(land(named('flowline'), named('canal'))).toEqual([])
  })

  it('a strip of land in open water is a crossing however narrow; a pier in a harbour, or where the route ends, is none (Cherbourg)', async () => {
    const grid = seas(0, 0)
    const line = [grid.placeAt(100, 128), grid.placeAt(120, 128)]
    // 16 m
    const strip = box('land', [110, 120], [110.35, 136])
    const found = async (shapes: Shape[], along = line) => landAlong(along, await close(grid, shapes)(tilesAlong(along, 150)))
    const [land, ...more] = await found([strip])
    expect(more).toEqual([])
    expect(land!.to - land!.from).toBeLessThan(50)
    expect(grid.positionOf(...land!.middle).x).toBeCloseTo(110.2, 0)
    // a quay 60 m beside the line
    expect(await found([strip, box('land', [100, 129.3], [120, 136])])).toEqual([])
    expect(await found([strip], [line[0]!, grid.placeAt(111.5, 128)])).toEqual([])
  })

  it('a bridge over a side canal or behind land is not on the way; on a roughly drawn line it stays', () => {
    const grid = seas()
    const at = (x: number, y: number) => {
      const [longitude, latitude] = grid.placeAt(x, y)
      return { longitude, latitude }
    }
    const { x, y } = { x: Math.floor(mercatorX(at(120, 128).longitude, 2 ** 14)), y: Math.floor(mercatorY(at(120, 128).latitude, 2 ** 14)) }
    // 128 is the edge between two tiles; a canal, one that branches off, and one beside it behind land (46 m a cell)
    const shapes = [canal([110, 128], [130, 128]), canal([120, 128], [120, 126]), canal([110, 129.2], [130, 129.2]), box('land', [110, 128.4], [130, 128.8])]
    const elsewhere = (line: Point[]) => overOtherWater(line.map((p) => grid.placeAt(...p)), [y - 1, y].map((row) => tile(grid, shapes, 14, x, row)))
    const along = elsewhere([[112, 128], [128, 128]])
    expect(along('bridge', at(120, 128.1), 5)).toBe(false)
    expect(along('bridge', at(120, 127.2), 37)).toBe(true)
    expect(along('bridge', at(117, 129.2), 55)).toBe(true)
    // the same water: a span further out; and nothing known about its water
    expect(along('bridge', at(117, 128.35), 16)).toBe(false)
    expect(along('bridge', at(117, 127), 46)).toBe(false)
    expect(along('lock', at(117, 127), 46)).toBe(true)
    const rough = elsewhere([[112, 127.5], [128, 127.5]])
    expect(rough('bridge', at(120, 126.8), 32)).toBe(false)
  })

  it('a weir closes the canal it crosses, not the one beside it', async () => {
    const grid = seas()
    const weir = (from: number, to: number): Shape => ({ layer: 'waterway', type: 2, points: [[125.5, from], [125.5, to]], properties: { category: 'weir' } })
    expect((await go(grid, [short, weir(128.3, 129.5)])).status).toBe('ok')
    expect((await go(grid, [short, weir(127, 129.5)])).status).toBe('no_way')
  })

  it('a lock costs its time and is counted once', async () => {
    const grid = seas()
    const lock = box('water', [120, 127.5], [124, 128.5], { water: 'lock', name: 'Great Lock' })
    expect((await go(grid, [short, lock])).route!.passed!.locks).toEqual([{ name: 'Great Lock' }])
    // 2 nm: less than the way through the other canal here
    expect(Math.round((await go(grid, [short, long, lock])).ys.at(5)!)).toBe(195)
  })

  /** A lock of a register, its chambers by their corners in cells. */
  const listed = (grid: Grid, chambers: { from: Point; to: Point; gateWidth?: number; small?: boolean }[]): RegisterObject => ({
    source: 'nl', ref: 'lock-1', kind: 'lock', name: 'Big Lock', position: grid.placeAt(125, 128),
    details: {
      phone: null, note: null,
      chambers: chambers.map(({ from: [x0, y0], to: [x1, y1], gateWidth = 14, small }, k) => ({
        ref: String(k), at: grid.placeAt((x0 + x1) / 2, (y0 + y1) / 2), gateWidth, ...(small ? { small } : {}),
        ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(([x, y]) => grid.placeAt(x!, y!)),
      })),
    },
  })
  const gate = ([x, y]: Point): Shape => ({ layer: 'waterway', type: 2, points: [[x, y - 0.2], [x, y + 0.2]], properties: { category: 'lock_gate' } })
  const noEntry = (at: Point, id: number): Shape => ({ layer: 'seamark', type: 1, points: [at], properties: { osm_id: id, type: 'buoy_special_purpose', topmark_color: 'red_white_red', topmark_shape: 'cylinder' } })

  it('beside a listed lock a line through other gates is a sluice; the gates before the lock leave its line open', async () => {
    const grid = seas()
    const lines = [canal([95, 128], [155, 128]), canal([95, 130], [155, 130])]
    const register = [listed(grid, [{ from: [122, 129.7], to: [128, 130.3] }])]
    const at = async (gates: Point[]) => Math.round((await go(grid, lines, { seamap: close(grid, [...lines, ...gates.map(gate)]) }, register)).ys.at(5)!)
    expect(await at([[123, 128], [122, 130], [118, 130]])).toBe(130)
    // without a register nobody knows
    expect((await go(grid, [lines[0]!], { seamap: close(grid, [lines[0]!, gate([123, 128])]) })).status).toBe('ok')
  })

  it("two chambers side by side but set off: each one's gates are its own, though abreast of the other only (the Houtribsluizen)", async () => {
    const grid = seas()
    const lines = [canal([95, 128], [155, 128]), canal([95, 130], [155, 130])]
    const register = [listed(grid, [{ from: [120, 127.7], to: [130, 128.3] }, { from: [122, 129.7], to: [132, 130.3] }])]
    // 11 m outside of each one's end that lies beside the other, its middle on the line
    const gates = ([[130.25, 128], [121.75, 130]] as Point[]).map(([x, y]): Shape => ({ ...gate([x, y]), points: [[x, y - 0.2], [x, y], [x, y + 0.2]] }))
    const { status, route } = await go(grid, lines, { seamap: close(grid, [...lines, ...gates]) }, register)
    expect(status).toBe('ok')
    expect(route!.passed!.locks).toEqual([{ name: 'Big Lock' }])
  })

  describe('out of service, or too low for good, with a way round (owner, 2026-12-27)', () => {
    /** A way round far to the south, more than 3 nm longer. */
    const round = canal([95, 128], [95, 247], [155, 247], [155, 128])
    const span = (grid: Grid, closure: Listing['closure'], { x = 125, opens = true, clearance = 5 } = {}): Listing => ({
      source: 'nl', ref: `bridge-${x}`, kind: 'bridge', name: `Brug ${x}`, position: grid.placeAt(x, 128), closure,
      details: { phone: null, note: null, opens, openings: [{ ref: '1', at: grid.placeAt(x, 128), clearance, clearanceOpen: null, width: 10, opens }] },
    })
    const out = (effect: 'noService' | 'closed' = 'noService') => ({ effect, from: new Date('2026-02-05'), until: null })
    const ask = async (register: (grid: Grid) => Listing[], lines = [short, round], more = {}) => {
      const grid = seas()
      return go(grid, lines, more, register(grid))
    }
    const kinds = (found: Awaited<ReturnType<typeof ask>>) => ('routes' in found ? found.routes.map((r) => r.kind) : [])

    it('both ways, the way round first, and what is out of service named', async () => {
      const found = await ask((g) => [span(g, out())])
      expect(kinds(found)).toEqual(['round', 'short'])
      const [first, second] = 'routes' in found ? found.routes : []
      expect(first!.length - second!.length).toBeGreaterThan(5556)
      expect(first!.passed!.bridges).toEqual([])
      expect(second!.passed!.bridges).toMatchObject([{ name: 'Brug 125', verdict: 'mustOpen', closure: { effect: 'noService' } }])
      expect(found).toMatchObject({ status: 'ok', detour: { blockers: [{ kind: 'bridge', name: 'Brug 125', closure: { until: null } }] } })
    })

    it('in service, or high enough where nobody has to work it: straight through, one route; closed altogether it counts there too', async () => {
      const works = await ask((g) => [span(g, null)])
      expect(kinds(works)).toEqual(['recommended'])
      expect(works).not.toHaveProperty('detour')
      expect(kinds(await ask((g) => [span(g, out(), { clearance: 20 })]))).toEqual(['recommended'])
      expect(kinds(await ask((g) => [span(g, out('closed'), { clearance: 20 })]))).toEqual(['round', 'short'])
    })

    it('a lock out of service as well', async () => {
      const found = await ask((g) => [{ ...listed(g, [{ from: [120, 127.7], to: [130, 128.3] }]), closure: out() }])
      expect(kinds(found)).toEqual(['round', 'short'])
      expect(found).toMatchObject({ detour: { blockers: [{ kind: 'lock', name: 'Big Lock' }] } })
    })

    it('without a way round: the short way alone; with a way hardly longer: only that one', async () => {
      const alone = await ask((g) => [span(g, out())], [short])
      expect(kinds(alone)).toEqual(['short'])
      const near = await ask((g) => [span(g, out())], [short, canal([95, 145], [155, 145])])
      expect(kinds(near)).toEqual(['recommended'])
      expect(near.route!.passed!.bridges).toEqual([])
      expect(near).not.toHaveProperty('detour')
    })

    it('water on the near side of the bridge only behind it: the start is never moved across it and called a way round', async () => {
      // the start's canal ends at the bridge, open sea right behind it
      const grid = seas()
      const found = await suggestOn(grid, grid.placeAt(122, 128), grid.placeAt(...EAST), { draft: 1.9, airHeight: 17, beam: 3.8 }, [tile(grid, [canal([104, 128], [155, 128])])], [span(grid, out(), { x: 140 })])
      expect(found).toMatchObject({ status: 'ok', routes: [{ kind: 'short', passed: { bridges: [{ name: 'Brug 140' }] } }] })
      expect('moved' in found && found.moved[0]).toBeLessThan(grid.cellM)
    })

    it('too low for good: one route and what it goes round; behind more than three of them nothing is said', async () => {
      const low = await ask((g) => [span(g, null, { opens: false })])
      expect(kinds(low)).toEqual(['recommended'])
      expect(low).toMatchObject({ detour: { blockers: [{ name: 'Brug 125', clearance: 5, closure: null }] } })
      expect('detour' in low && low.detour!.longer).toBeGreaterThan(5556)
      const many = await ask((g) => [105, 115, 125, 135].map((x) => span(g, null, { x, opens: false })))
      expect(kinds(many)).toEqual(['recommended'])
      expect(many).not.toHaveProperty('detour')
    })
  })

  /** Whether a line crosses a north-south wall at `x` between two rows. */
  const over = (grid: Grid, line: number[][], x: number, from: number, to: number) => {
    const at = line.map((p) => grid.positionOf(p[0]!, p[1]!))
    return at.some((q, k) => {
      const p = at[k - 1]
      if (!p || p.x > x === q.x > x) return false
      const y = p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x)
      return y > from && y < to
    })
  }
  const stones = (category: string, ...points: Point[]): Shape => ({ layer: 'seamark', type: 2, points, properties: { osm_id: 7, type: 'shoreline_construction', category } })

  it('round a breakwater the depths do not show, and through a gap in it narrower than a cell; a pier says nothing', async () => {
    const grid = seas(0, 0)
    const to = async (...shapes: Shape[]) => (await go(grid, [], { seamap: close(grid, shapes) })).route!.line
    expect(over(grid, await to(stones('pier', [100.5, 100], [100.5, 160])), 100.5, 100, 160)).toBe(true)
    const line = await to(stones('breakwater', [100.5, 100], [100.5, 160]))
    expect(over(grid, line, 100.5, 100, 160)).toBe(false)
    expect(breakwatersAlong(line, await close(grid, [stones('breakwater', [100.5, 100], [100.5, 160])])(tilesAlong(line, 100)))).toEqual([])
    // 37 m
    const gap = await to(stones('breakwater', [100.5, -5], [100.5, 140.1]), stones('mole', [100.5, 140.9], [100.5, 261]))
    expect(over(grid, gap, 100.5, 140.1, 140.9)).toBe(true)
    expect(over(grid, gap, 100.5, -5, 140.1) || over(grid, gap, 100.5, 140.9, 261)).toBe(false)
    // all of it, too far from both ends to move them past it: rather none than one over it
    expect((await go(grid, [], { seamap: close(grid, [stones('breakwater', [125.5, -5], [125.5, 261])]) })).status).toBe('no_way')
  })

  it('round a breakwater the map has only as a strip of land, thinner than a cell; along a canal such land is none (Cherbourg)', async () => {
    const grid = seas(0, 0)
    // 15 m wide, between the middles of the cells
    const strip = box('land', [100.1, 100], [100.4, 160])
    const line = (await go(grid, [], { seamap: close(grid, [strip]) })).route!.line
    expect(over(grid, line, 100.25, 100, 160)).toBe(false)
    // the same across a canal through land: a pontoon or a gate
    const inland = seas()
    expect((await go(inland, [short], { seamap: close(inland, [box('land', [120.1, 120], [120.4, 136])]) })).status).toBe('ok')
  })

  it('a berth right behind a breakwater starts on its own side', async () => {
    const grid = seas(0, 0)
    // west of the wall, in a cell whose middle lies east of it
    const wall = stones('breakwater', [30.3, 110], [30.3, 146])
    const found = await suggestOn(grid, grid.placeAt(30.1, 128.5), grid.placeAt(...EAST), { draft: 1.9, seamap: close(grid, [wall]) }, [tile(grid, [])])
    const line = 'routes' in found ? found.routes[0]!.line : []
    expect(line.length).toBeGreaterThan(2)
    expect(over(grid, line, 30.3, 110, 146)).toBe(false)
  })

  it('says where a planned line crosses a breakwater: once for an area, not at its tile edges again', async () => {
    const grid = seas(0, 0)
    const line = [grid.placeAt(30, 128.4), grid.placeAt(220, 128.4)]
    const mole: Shape = { ...box('land', [100, 100], [100.4, 160]), layer: 'seamark', properties: { osm_id: 8, type: 'shoreline_construction', category: 'breakwater', 'seamark:name': 'North Mole' } }
    const found = breakwatersAlong(line, await close(grid, [mole, stones('groyne', [150, 120], [150, 140]), stones('pier', [160, 120], [160, 140])])(tilesAlong(line, 100)))
    expect(found.map((b) => [b.osmId, b.name, Math.round(grid.positionOf(...b.position).x)])).toEqual([[8, 'North Mole', 100], [7, null, 150]])
    expect(found[0]!.along / grid.cellM).toBeCloseTo(70, 0)
  })

  it('no way through a row of buoys that say no entry, nor right past one; other yellow buoys say nothing', async () => {
    const grid = seas()
    const buoys = [noEntry([125, 127.7], 1), noEntry([125, 128.3], 2)]
    const south = async (more: Shape[]) => Math.round((await go(grid, [short, long], { seamap: close(grid, [short, long, ...more]) })).ys.at(5)!)
    expect(await south(buoys)).toBe(195)
    expect(await south([buoys[0]!])).toBe(128)
    expect(await south([noEntry([125, 128.05], 1)])).toBe(195)
    expect(await south(buoys.map((b) => ({ ...b, properties: { ...b.properties, topmark_color: 'yellow' } })))).toBe(128)
  })

  it('the chamber for small vessels rather than one for ships, which is taken where it is the only one', async () => {
    const grid = seas()
    const two = [canal([95, 128], [155, 128]), canal([95, 134], [155, 134])]
    const ship = { from: [120, 127] as Point, to: [130, 129] as Point }
    const other = { from: [120, 133] as Point, to: [130, 135] as Point }
    const at = async (chambers: Parameters<typeof listed>[1], lines = two) => {
      const { ys, route } = await go(grid, lines, {}, [listed(grid, chambers)])
      return [Math.round(ys.at(5)!), route!.passed!.locks]
    }
    expect(await at([ship, other])).toEqual([128, [{ name: 'Big Lock' }]])
    expect(await at([{ ...ship, gateWidth: 70 }, other])).toEqual([134, [{ name: 'Big Lock' }]])
    expect(await at([ship, { ...other, small: true }])).toEqual([134, [{ name: 'Big Lock' }]])
    expect(await at([{ ...ship, gateWidth: 70 }], [short])).toEqual([128, [{ name: 'Big Lock' }]])
  })

  it('a chamber so wide that the depths show it: through it as a lock all the same', async () => {
    // a strait 230 m wide: open water with a lock in it
    const grid = seas()
    for (let y = 126; y <= 130; y++) grid.depth.fill(1000, y * grid.width + 100, y * grid.width + 151)
    const { route } = await go(grid, [short], {}, [listed(grid, [{ from: [118, 126], to: [132, 131], gateWidth: 70 }])])
    expect(route!.passed!.locks).toEqual([{ name: 'Big Lock' }])
  })

  it('a place beside a canal starts there', async () => {
    const grid = seas(100, 255)
    const found = await suggestOn(grid, grid.placeAt(...WEST), grid.placeAt(170, 129), { draft: 1.9 }, [tile(grid, [canal([95, 128], [200, 128])])])
    expect(found.status).toBe('ok')
    expect('moved' in found && found.moved[1]).toBeLessThan(2 * grid.cellM)
  })
})

describe('a line with fewer points', () => {
  it('keeps the bends, drops what lies on straight pieces', () => {
    const line: [number, number][] = [[5, 53], [5.001, 53], [5.002, 53.000005], [5.003, 53], [5.003, 53.001], [5.003, 53.002]]
    expect(simplify(line, 3)).toEqual([[5, 53], [5.003, 53], [5.003, 53.002]])
    expect(simplify(line.slice(0, 2), 3)).toHaveLength(2)
  })
})

describe('past the safe water marks near the ends (owner, 2026-12-26: Pye End)', () => {
  const buoy = (...at: Point): Shape => ({ layer: 'seamark', type: 1, points: [at], properties: { type: 'buoy_safe_water', 'seamark:type': 'buoy_safe_water', color: 'red_white' } })
  const sea = (columns = 1) => {
    const grid = emptyGrid({ x: X, y: Y, columns, rows: 1 })
    grid.depth.fill(1000)
    return grid
  }
  const past = async (grid: Grid, marks: Shape[], to: Point = EAST) => {
    const found = await suggestOn(grid, grid.placeAt(...WEST), grid.placeAt(...to), { draft: 1.9, seamap: close(grid, marks) })
    const route = 'routes' in found ? found.routes[0]! : null
    /** How far the line passes from a place (cells). */
    const off = (...[x, y]: Point) => {
      const line = route!.line.map((p) => grid.positionOf(...p))
      return Math.min(...line.slice(1).map((b, i) => {
        const a = line[i]!
        const t = Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)))
        return Math.hypot(a.x + t * (b.x - a.x) - x, a.y + t * (b.y - a.y) - y)
      }))
    }
    return { route: route!, off }
  }

  it('close past one, and past several in any order; the ends stay', async () => {
    const grid = sea()
    // 460 m beside the straight line, 1.4 km from the end
    const one = await past(grid, [buoy(190, 138)])
    expect(one.off(190, 138)).toBeLessThan(3)
    expect(one.route.line[0]).toEqual(grid.placeAt(...WEST))
    expect(one.route.line.at(-1)).toEqual(grid.placeAt(...EAST))
    expect(one.route.length).toBeCloseTo(distances(one.route.line).at(-1)!, 3)
    for (const marks of [[buoy(190, 138), buoy(60, 118)], [buoy(60, 118), buoy(190, 138)]]) {
      const both = await past(grid, marks)
      expect(both.off(190, 138)).toBeLessThan(3)
      expect(both.off(60, 118)).toBeLessThan(3)
    }
  })

  it('not where that is long, far from both ends, or through too shallow water', async () => {
    const straight = 128
    const grid = sea()
    expect((await past(grid, [buoy(190, straight + 20)])).route.line).toHaveLength(2)
    const wide = sea(3)
    expect((await past(wide, [buoy(380, straight + 10)], [730, straight])).route.line).toHaveLength(2)
    const shoal = sea()
    for (let y = straight + 5; y <= straight + 20; y++) shoal.depth.fill(50, y * shoal.width + 180, y * shoal.width + 200)
    expect((await past(shoal, [buoy(190, straight + 10)])).off(190, straight + 10)).toBeGreaterThan(5)
  })
})

describe('not through a row of buoys and back (owner, 2026-12-26: the red ones off Harwich)', () => {
  const red = (x: number, y: number): Shape => ({ layer: 'seamark', type: 1, points: [[x, y]], properties: { type: 'buoy_lateral', category: 'port' } })
  /** Deep, with a shallower shelf (`depth`, cm), its edge just north of a row of red buoys (y 124), too wide to go round to the south; deep again at both ends. 46 m a cell. */
  const shelf = (from: number, to: number, depth: number) => {
    const grid = emptyGrid({ x: X, y: Y, columns: 1, rows: 1 })
    grid.depth.fill(1000)
    for (let y = 122; y <= 210; y++) grid.depth.fill(depth, y * grid.width + from, y * grid.width + to + 1)
    return grid
  }
  const lineOver = async (grid: Grid, marks: Shape[], ends = [30, 220]) => {
    const [from, to] = [grid.placeAt(ends[0]!, 130), grid.placeAt(ends[1]!, 130)]
    const found = await suggestOn(grid, from, to, { draft: 1.9, seamap: close(grid, marks) })
    const line = 'routes' in found ? found.routes[0]!.line : []
    expect(line[0]).toEqual(from)
    expect(line.at(-1)).toEqual(to)
    return Math.min(...line.map((p) => grid.positionOf(...p).y))
  }
  const row = (from: number, to: number, apart = 25) => Array.from({ length: Math.floor((to - from) / apart) + 1 }, (_, k) => red(from + apart * k, 124))

  it('a short hop round the outside of a buoy is left out; miles along the outside are not', async () => {
    // out into the deep water beside the shelf without buoys, and back
    const short = shelf(119, 131, 260)
    expect(await lineOver(short, [], [105, 145])).toBeLessThan(124)
    expect(await lineOver(short, row(75, 175), [105, 145])).toBeGreaterThan(124)
    // the next one 1.8 km on, as in the Texelstroom (owner, 2026-12-28)
    expect(await lineOver(short, row(86, 164, 39), [105, 145])).toBeGreaterThan(124)
    const long = shelf(60, 190, 230)
    expect(await lineOver(long, [])).toBeLessThan(124)
    expect(await lineOver(long, row(35, 215))).toBeLessThan(124)
  })
})
