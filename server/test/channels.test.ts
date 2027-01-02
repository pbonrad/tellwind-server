import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPool, type Pool } from '../src/db.ts'
import { distances } from '../src/geo/line.ts'
import { suggestRoutes } from '../src/routing/suggest.ts'
import { cardinalsIn, channelsBetween, channelsIn, inChannels, shipsChannels, type Channel } from '../src/seamap/channels.ts'
import { SeamapTiles, tileSource, tilesAlong } from '../src/seamap/tiles.ts'
import { Depths, stretches, type GetSeamap } from '../src/seascape/along.ts'
import { SeascapeTiles } from '../src/seascape/tiles.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'
import { TEST_DATABASE_URL, testPool } from './helpers/db.ts'

/** Places as metres east and north of one off Marstal. */
const O = [10.5273, 54.86] as const
const [KX, KY] = [64_190, 111_320]
const at = ([x, y]: number[]): [number, number] => [O[0] + x! / KX, O[1] + y! / KY]
const metres = ([lon, lat]: number[]) => [(lon! - O[0]) * KX, (lat! - O[1]) * KY]
const between = (port: number[][], starboard: number[][], onLand?: (x: number, y: number) => boolean) =>
  channelsBetween(port.map(at), starboard.map(at), onLand && ((lon, lat) => onLand(...(metres([lon, lat]) as [number, number]))))
const lines = (channels: Channel[]) => channels.map((c) => c.line.map((p) => metres(p).map((v) => Math.round(v / 5) * 5)))
/** The side of a line's nearest leg a mark is on (m): left is positive. */
const leftOf = (line: number[][], mark: number[]) => {
  let best = { off: Infinity, left: 0 }
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1]!, line[k]!]
    const [dx, dy] = [b[0]! - a[0]!, b[1]! - a[1]!]
    const t = Math.max(0, Math.min(1, ((mark[0]! - a[0]!) * dx + (mark[1]! - a[1]!) * dy) / (dx * dx + dy * dy)))
    const off = Math.hypot(mark[0]! - a[0]! - t * dx, mark[1]! - a[1]! - t * dy)
    if (off < best.off) best = { off, left: Math.sign(dx * (mark[1]! - a[1]!) - dy * (mark[0]! - a[0]!)) * off }
  }
  return best.left
}

describe('marked channels (0.33)', () => {
  it('midway between two rows, in the direction of buoyage: port on the left', () => {
    // northwards: red in the west
    expect(lines(between([[0, 0], [0, 400], [0, 800]], [[60, 0], [60, 400], [60, 800]]))).toEqual([[[30, -60], [30, 0], [30, 400], [30, 800], [30, 860]]])
    // the same marks the other way round lead south
    expect(lines(between([[60, 0], [60, 400]], [[0, 0], [0, 400]]))).toEqual([[[30, 460], [30, 400], [30, 0], [30, -60]]])
  })

  it('none from marks on one side, too far apart, or a single pair', () => {
    expect(between([[0, 0], [0, 400]], [])).toEqual([])
    expect(between([[0, 0], [0, 400]], [[400, 0], [400, 400]])).toEqual([])
    expect(between([[0, 0]], [[60, 0]])).toEqual([])
    expect(between([[0, 0], [0, 900]], [[60, 0], [60, 900]])).toEqual([])
  })

  it('marks in turn on either side; a bend keeps clear of the marks inside it', () => {
    const [zigzag] = lines(between([[0, 0], [0, 400], [0, 800]], [[80, 200], [80, 600]]))
    expect(zigzag!.every(([x]) => x! > 20 && x! < 60)).toBe(true)
    // northwards, then to the west round the red marks
    const port = [[0, 0], [0, 300], [-60, 380], [-300, 420]]
    const starboard = [[50, 0], [50, 300], [-300, 480]]
    const [c] = between(port, starboard)
    const line = c!.line.map(metres)
    for (const m of port) expect(leftOf(line, m)).toBeGreaterThan(15)
    for (const m of starboard) expect(leftOf(line, m)).toBeLessThan(-15)
  })

  it('river marks, right is red, and marks without a category by their colour (0.38)', () => {
    const of = (left: Record<string, string>, right: Record<string, string>, type = 'buoy_lateral') =>
      channelsIn([vectorTile([[0, left] as const, [60, right] as const].flatMap(([x, p]) => [0, 150, 300].map((y): Shape => ({ layer: 'seamark', type: 1, points: [at([x, y])], properties: { type, ...p } }))), 14, 8671, 5193)]).length
    for (const kind of ['waterway', 'channel', 'harbour']) expect(of({ category: `${kind}_right`, color: 'red' }, { category: `${kind}_left`, color: 'green' })).toBe(1)
    expect(of({ category: 'waterway_right', color: 'grey' }, { category: 'waterway_left', color: 'grey' }, 'beacon_lateral')).toBe(1)
    expect(of({ color: 'red' }, { color: 'green' })).toBe(1)
    // one painted for the other side, or neither: says nothing
    expect(of({ category: 'waterway_right', color: 'green' }, { category: 'waterway_left', color: 'green' })).toBe(0)
    expect(of({ color: 'yellow' }, { color: 'green' })).toBe(0)
  })

  it('land between the pairs cuts it', () => {
    const rows = [[[0, 0], [0, 300], [0, 600]], [[60, 0], [60, 300], [60, 600]]] as const
    expect(lines(between(rows[0] as never, rows[1] as never, (_, y) => y > 400 && y < 430))).toEqual([[[30, -60], [30, 0], [30, 300], [30, 360]]])
  })

  it('between the marks, with a little to spare for a line drawn by hand; not beside them', () => {
    const inside = inChannels(between([[0, 0], [0, 400]], [[60, 0], [60, 400]]))
    expect([[30, 200], [0, 200], [-5, 200], [-30, 200], [100, 200], [30, 560]].map((p) => inside(...at(p)))).toEqual([true, true, true, false, false, false])
  })
})

/** The place on a way (m) nearest to a point. */
function nearestTo(way: number[][], p: number[]): { off: number; at: number[] } {
  const all = way.slice(1).flatMap((b, k) => Array.from({ length: 201 }, (_, i) => way[k]!.map((v, d) => v + ((b[d]! - v) * i) / 200)))
  return all.map((at) => ({ at, off: Math.hypot(at[0]! - p[0]!, at[1]! - p[1]!) })).reduce((a, b) => (b.off < a.off ? b : a))
}

describe('off Marstal, on the real tiles', () => {
  const HARBOUR: [number, number] = [10.52456, 54.85507]
  const NORTH = at([-130, 1500])
  /** The route over the bank that the first version suggested. */
  const OVER_BANK = [[10.52593, 54.85547], [10.52799, 54.85942], [10.52456, 54.86218]]
  let pool: Pool
  let seamap: GetSeamap
  let tiles: SeascapeTiles
  beforeAll(async () => {
    await testPool()
    pool = createPool(TEST_DATABASE_URL)
    const marks = new SeamapTiles({ pool, source: tileSource(new URL('./fixtures/seamap', import.meta.url).href) })
    seamap = (wanted, signal) => marks.get(wanted, new Date(), signal)
    tiles = SeascapeTiles.from(pool, new URL('./fixtures/seascape', import.meta.url).href)
  })
  afterAll(() => pool.end())
  const noDepth = async (line: number[][]) => stretches(await new Depths(tiles, seamap).along(line), 1.83).noDepth
  const kinds = async (line: number[][], use: GetSeamap | undefined = seamap) => stretches(await new Depths(tiles, use).along(line), 1.83).stretches.map((s) => s.kind)

  it('finds the channel round its bend, and the cardinal marks', async () => {
    const read = await seamap(tilesAlong([HARBOUR, NORTH], 700))
    expect(channelsIn(read).some((c) => c.line.length >= 10)).toBe(true)
    const near = cardinalsIn(read).map((c) => [c.safe, ...metres(c.place).map(Math.round)])
    expect(near).toContainEqual(['south', expect.closeTo(63, -1), expect.closeTo(-403, -1)])
    expect(near).toContainEqual(['north', expect.closeTo(-316, -1), expect.closeTo(929, -1)])
  })

  it('the suggestion follows the marks instead of the bank, and does not cut inside the north mark', async () => {
    const found = await suggestRoutes(HARBOUR, NORTH, { tiles, seamap, draft: 1.83 })
    expect(found.status).toBe('ok')
    const line = 'routes' in found ? found.routes[0]!.line : []
    const way = line.map(metres)
    // towards the sea, against the direction of buoyage: red on the right here
    for (const red of [[-297, -263], [-310, -201], [-321, 139], [-317, 584]]) expect(leftOf(way, red)).toBeLessThan(-14)
    for (const green of [[-349, -195], [-364, 126], [-396, 581]]) expect(leftOf(way, green)).toBeGreaterThan(14)
    // the natural way (owner, 2026-12-24): out of the harbour without a hook to the first pair, few corners, straight on past the last pair
    expect(Math.max(...way.slice(0, -1).filter(([, y]) => y! < 600).map(([x]) => x!))).toBeLessThan(-120)
    expect(way.filter(([, y]) => y! < 700).length).toBeLessThan(10)
    const north = [-316, 929]
    // straight on from the last pair past the mark, not close to it (as a skipper and another planner do)
    const beside = nearestTo(way, north)
    expect(beside.off).toBeGreaterThan(25)
    expect(beside.at[0]).toBeLessThan(north[0]!)
    const samples = way.slice(1).flatMap((b, k) => Array.from({ length: 50 }, (_, i) => way[k]!.map((v, d) => v + ((b[d]! - v) * i) / 50)))
    expect(samples.some(([x, y]) => x! > north[0]! && y! < north[1]! && Math.hypot(x! - north[0]!, y! - north[1]!) < 100)).toBe(false)
    expect(distances(line).at(-1)).toBeLessThan(3500)
    expect(await kinds(line)).not.toContain('shallow')
  })

  it('beside the marks too shallow stays too shallow; without the sea chart tiles so does the channel', async () => {
    expect(await kinds(OVER_BANK)).toContain('shallow')
    const channel = [[-330, -198], [-343, 132], [-357, 583]].map(at)
    expect(await kinds(channel)).toEqual([])
    expect(await noDepth(channel)).toBeGreaterThan(300)
    expect(stretches(await new Depths(tiles).along(channel), 1.83).stretches.map((s) => s.kind)).toContain('shallow')
  })

  it('nor is a coarse survey believed in a wide channel for ships, with a fairway and a recommended track through its pairs of buoys (Esbjerg, 2027-01-01)', async () => {
    const [from, to] = [[10.528, 54.8555], [10.528, 54.8625]] as [[number, number], [number, number]]
    const shapes = (wide: number, lines: ('fairway' | 'track')[]): Shape[] => [
      ...[0, 1, 2].flatMap((k) => (['port', 'starboard'] as const).map((category, side): Shape => ({ layer: 'seamark', type: 1, points: [[from[0] + ((side ? 1 : -1) * wide) / 2 / KX, from[1] + ((to[1] - from[1]) * k) / 2]], properties: { type: 'buoy_lateral', category } }))),
      ...lines.map((l): Shape => (l === 'fairway' ? { layer: 'waterway', type: 2, points: [from, to], properties: { category: 'fairway' } } : { layer: 'seamark', type: 2, points: [from, to], properties: { type: 'recommended_track' } })),
    ]
    const map = (...of: Parameters<typeof shapes>): GetSeamap => async (ids) => ids.map((t) => vectorTile(shapes(...of), 14, t.x, t.y))
    expect(await kinds([from, to], map(400, []))).toContain('shallow')
    expect(await kinds([from, to], map(400, ['fairway', 'track']))).toEqual([])
    // one of the two lines alone says too little; still wider such a survey would show the channel
    for (const few of [map(400, ['fairway']), map(400, ['track']), map(700, ['fairway', 'track'])]) expect(await kinds([from, to], few)).toContain('shallow')
    expect(shipsChannels([])).toEqual([])
  })

  it('marks and a fairway on the map that agree, the deep water beside them in the survey: that has moved, no depth known; a bar shallow all around stays one', async () => {
    const between = (lon: number, from: number, to: number, fairway = true): GetSeamap => async (ids) => {
      const shapes: Shape[] = fairway ? [{ layer: 'waterway', type: 2, points: [[lon, from], [lon, to]], properties: { category: 'fairway' } }] : []
      for (let k = 0; k <= 4; k++) {
        const lat = from + ((to - from) * k) / 4
        for (const [side, off] of [['port', 0.0005], ['starboard', -0.0005]] as const) shapes.push({ layer: 'seamark', type: 1, points: [[lon + off, lat]], properties: { type: 'buoy_lateral', category: side } })
      }
      return ids.map((t) => vectorTile(shapes, 14, t.x, t.y))
    }
    const shallow = async (lon: number, from: number, to: number, fairway?: boolean) => {
      const line = [[lon, from], [lon, to]]
      const found = async (map?: GetSeamap) => stretches(await new Depths(tiles, map).along(line), 1.8).stretches.filter((s) => s.kind === 'shallow').reduce((sum, s) => sum + s.to - s.from, 0)
      return [await found(), await found(between(lon, from, to, fairway))] as const
    }
    const moved = await shallow(4.71039, 52.92795, 52.92443)
    expect(moved[0]).toBeGreaterThan(300)
    expect(moved[1]).toBeLessThan(50)
    // marks alone say no more than before
    const alone = await shallow(4.71039, 52.92795, 52.92443, false)
    expect(alone[1]).toBe(alone[0])
    const bar = await shallow(5.14503, 53.11422, 53.11072)
    expect(bar[0]).toBeGreaterThan(300)
    expect(bar[1]).toBe(bar[0])
  })
})
