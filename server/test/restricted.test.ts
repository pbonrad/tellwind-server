import { PbfWriter } from 'pbf'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { distances } from '../src/geo/line.ts'
import { mercatorX, mercatorY, type Tile } from '../src/geo/tiles.ts'
import { upsertBoat } from '../src/keys.ts'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { Router } from '../src/routing/router.ts'
import { Search } from '../src/routing/search.ts'
import { suggestOn } from '../src/routing/suggest.ts'
import { nearestOn } from '../src/geo/line.ts'
import { alternatesIn, gatesIn } from '../src/seamap/channels.ts'
import { restrictedAlong, restrictedAt, restrictionOf } from '../src/seamap/restricted.ts'
import { SeamapTiles } from '../src/seamap/tiles.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { vectorTile, type Shape } from './helpers/shapes.ts'

/** Areas a boat may not, or not always, enter (0.33), on made-up tiles. */
interface Box {
  west: number
  south: number
  east: number
  north: number
  properties: Record<string, string | number>
}
const EXTENT = 4096
const BUFFER = 64
const POINTS = new Set<unknown>(['buoy_cardinal', 'buoy_lateral', 'landmark'])

/** A Seamap tile with rectangles in its `seamark` layer, cut at its edge as real ones are; null: nothing in it. */
function tileWith(boxes: Box[], x: number, y: number): Uint8Array | null {
  const n = 2 ** 14
  const px = (v: number) => Math.round(Math.max(-BUFFER, Math.min(EXTENT + BUFFER, v * EXTENT)))
  const found = boxes
    .filter((b) => !POINTS.has(b.properties['seamark:type']) || (Math.floor(mercatorX(b.west, n)) === x && Math.floor(mercatorY(b.north, n)) === y))
    .map(({ west, south, east, north, properties }) => ({ properties, x0: px(mercatorX(west, n) - x), x1: px(mercatorX(east, n) - x), y0: px(mercatorY(north, n) - y), y1: px(mercatorY(south, n) - y) }))
    .filter((b) => POINTS.has(b.properties['seamark:type']) || (b.x1 > b.x0 && b.y1 > b.y0))
  if (!found.length) return null
  const keys: string[] = []
  const values: (string | number)[] = []
  const index = <T,>(list: T[], v: T) => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1)
  const zig = (v: number) => (v << 1) ^ (v >> 31)
  const pbf = new PbfWriter()
  pbf.writeMessage(3, (_: null, layer: PbfWriter) => {
    layer.writeVarintField(15, 2)
    layer.writeStringField(1, 'seamark')
    for (const b of found) {
      layer.writeMessage(2, (_f: null, f: PbfWriter) => {
        f.writePackedVarint(2, Object.entries(b.properties).flatMap(([k, v]) => [index(keys, k), index(values, v)]))
        if (POINTS.has(b.properties['seamark:type'])) {
          f.writeVarintField(3, 1)
          f.writePackedVarint(4, [9, zig(b.x0), zig(b.y0)])
          return
        }
        f.writeVarintField(3, 3)
        f.writePackedVarint(4, [9, zig(b.x0), zig(b.y0), 26, zig(b.x1 - b.x0), 0, 0, zig(b.y1 - b.y0), zig(b.x0 - b.x1), 0, 15])
      }, null)
    }
    for (const k of keys) layer.writeStringField(3, k)
    for (const v of values) layer.writeMessage(4, (_v: null, w: PbfWriter) => (typeof v === 'string' ? w.writeStringField(1, v) : w.writeVarintField(5, v)), null)
    layer.writeVarintField(5, EXTENT)
  }, null)
  return pbf.finish()
}
const area = (restriction: string, category: string, osmId: number, name?: string) => ({
  osm_id: osmId,
  'seamark:type': 'restricted_area',
  'seamark:restricted_area:restriction': restriction,
  'seamark:restricted_area:category': category,
  ...(name ? { 'seamark:name': name } : {}),
})

describe('restricted areas (0.33)', () => {
  it('what is restricted counts, not that something is', () => {
    const of = (p: Record<string, unknown>) => restrictionOf({ 'seamark:type': 'restricted_area', ...p })?.entry ?? null
    const says = (r: string) => of({ 'seamark:restricted_area:restriction': r })
    expect(['no_entry', 'entry_prohibited', 'no_boating', 'no_anchoring;no_entry'].map(says)).toEqual(Array(4).fill('closed'))
    expect(says('restricted_entry')).toBe('limited')
    expect(['no_anchoring', 'no_fishing;no_anchoring', 'no_dredging', 'restricted_fishing'].map(says)).toEqual(Array(4).fill(null))
    // the whole IJsselmeer
    expect(of({ category: 'nature_reserve', 'seamark:name': 'IJsselmeer' })).toBeNull()
    expect([of({ access: 'no' }), of({ access: 'yes' })]).toEqual(['closed', null])
    expect(restrictionOf({ 'seamark:type': 'military_area', 'seamark:military_area:restriction': 'restricted_entry', 'seamark:military_area:category': 'firing' })).toEqual({ entry: 'limited', name: null, categories: ['firing'] })
    // a private marina is no restricted area
    expect(restrictionOf({ 'seamark:type': 'harbour', access: 'no' })).toBeNull()
  })

  it('the general protection areas of the German Wadden Sea are open to boats; other reserves mapped alike are not', () => {
    const of = (name: string, restriction = 'restricted_entry') => restrictionOf(area(restriction, 'nature_reserve', 1, name))?.entry ?? null
    expect(of('Allgemeines Schutzgebiet')).toBeNull()
    expect(of('Allgemeines Schutzgebiet (nutzungsfreies Gebiet)')).toBeNull()
    expect(of('Allgemeines Schutzgebiet', 'no_entry')).toBe('closed')
    expect(of('Besonderes Schutzgebiet', 'no_entry')).toBe('closed')
    expect(['Bollen van het Nieuwe Zand', 'Vitter Bodden (ost) und Trog', 'Naturschutzgebiet Holnis'].map((n) => of(n))).toEqual(Array(3).fill('limited'))
  })

  it('swimming areas and marine farms, whatever they say of entry (0.38)', () => {
    const farm = { 'seamark:type': 'marine_farm', 'seamark:marine_farm:category': 'oysters_mussels' }
    expect(restrictionOf(farm)).toEqual({ entry: 'limited', name: null, categories: ['marine_farm'] })
    expect(restrictionOf({ ...farm, 'seamark:marine_farm:restriction': 'no_entry' })?.entry).toBe('closed')
    expect(restrictionOf({ 'seamark:type': 'restricted_area', 'seamark:restricted_area:category': 'swimming_area' })?.entry).toBe('limited')
    // to stay out of the way of others is not ours to judge
    expect(restrictionOf({ 'seamark:type': 'restricted_area', category: 'kite_surfing' })).toBeNull()
  })

  // 1055/668 at zoom 11 is 8440…8447 / 5344…5351 at zoom 14
  const grid = (): Grid => {
    const g = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
    g.depth.fill(1000)
    return g
  }
  const at = (g: Grid, x: number, y: number) => g.placeOf(y * g.width + x)
  const box = (g: Grid, x0: number, y0: number, x1: number, y1: number, properties: Box['properties']): Box => {
    const [west, north] = at(g, x0, y0)
    const [east, south] = at(g, x1, y1)
    return { west, south, east, north, properties }
  }
  const serve = (boxes: Box[]) => async (ids: { x: number; y: number }[]): Promise<Tile[]> => ids.map((t) => ({ ...t, data: tileWith(boxes, t.x, t.y) }))
  const tilesOf = async (boxes: Box[]) => serve(boxes)(Array.from({ length: 100 }, (_, i) => ({ x: 8439 + (i % 10), y: 5343 + Math.floor(i / 10) })))
  const go = async (boxes: Box[], from: [number, number] = [20, 128], to: [number, number] = [235, 128]) => {
    const g = grid()
    const found = await suggestOn(g, at(g, ...from), at(g, ...to), { draft: 1.9, seamap: serve(boxes) })
    const line = 'routes' in found ? found.routes[0]!.line : []
    const inside = restrictedAlong(line, await tilesOf(boxes)).reduce((sum, a) => sum + a.to - a.from, 0)
    return { status: found.status, inside, cells: line.length ? distances(line).at(-1)! / g.cellM : 0 }
  }

  it('along a line: each area once, from where to where, the stricter one where two overlap', async () => {
    const g = grid()
    const boxes = [box(g, 60, 100, 120, 160, area('restricted_entry', 'seal_sanctuary', 1, 'Seals')), box(g, 100, 100, 140, 160, area('no_entry', 'military', 2)), box(g, 10, 10, 250, 250, area('no_anchoring', 'nature_reserve', 3))]
    const tiles = await tilesOf(boxes)
    expect(restrictedAt(tiles)(...at(g, 110, 130))).toMatchObject({ entry: 'closed', osmId: 2 })
    const found = restrictedAlong([at(g, 20, 128), at(g, 235, 128)], tiles)
    expect(found.map((a) => [a.entry, a.name, Math.round((a.to - a.from) / g.cellM)])).toEqual([['limited', 'Seals', 40], ['closed', null, 40]])
    expect(restrictedAlong([at(g, 20, 200), at(g, 235, 200)], tiles)).toEqual([])
    expect(restrictedAlong([at(g, 20, 128), at(g, 235, 128)], tiles.map((t) => ({ ...t, data: new Uint8Array([1, 2, 3]) })))).toEqual([])
  })

  it('a suggestion goes round where entry is prohibited, however far; straight through a nature reserve', async () => {
    const g = grid()
    const long = await go([box(g, 100, 20, 140, 250, area('no_entry', 'bird_sanctuary', 1))])
    expect(long).toMatchObject({ status: 'ok', inside: 0 })
    expect(long.cells).toBeGreaterThan(260)
    expect((await go([box(g, 100, 20, 140, 250, area('no_anchoring', 'nature_reserve', 1))])).cells).toBeCloseTo(215, 0)
  })

  it('restricted entry: round a sanctuary, through a wide firing range open at times', async () => {
    const g = grid()
    expect(await go([box(g, 100, 90, 140, 250, area('restricted_entry', 'seal_sanctuary', 1))])).toMatchObject({ inside: 0 })
    const range = await go([box(g, 60, 20, 200, 250, area('restricted_entry', 'military', 1))])
    expect(range.inside).toBeGreaterThan(5000)
    expect(range.cells).toBeCloseTo(215, 0)
  })

  it('round a marine farm, but along a channel marked through it (Oosterschelde, 0.38)', async () => {
    const g = grid()
    const farm = box(g, 100, 90, 140, 250, { osm_id: 1, 'seamark:type': 'marine_farm' })
    expect(await go([farm])).toMatchObject({ inside: 0 })
    const buoys = [94, 102, 110, 118, 126, 134, 142].flatMap((x) => ([[125, 'port'], [131, 'starboard']] as const).map(([y, category]) => box(g, x, y, x, y, { osm_id: x * 1000 + y, 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': category })))
    expect((await go([farm, ...buoys])).inside).toBeGreaterThan(1500)
  })

  it('round a wind farm, not between its turbines; along a marked channel between its marks, in deep water too', async () => {
    const g = grid()
    const point = (x: number, y: number, properties: Box['properties']) => box(g, x, y, x, y, properties)
    const lineOf = async (boxes: Box[]) => {
      const found = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve(boxes) })
      return 'routes' in found ? found.routes[0]!.line : []
    }
    const farm = [80, 100, 120, 140, 160].map((y, i) => point(128, y + 4, { osm_id: i, 'seamark:type': 'landmark', 'seamark:landmark:category': 'windmotor' }))
    const round = await lineOf(farm)
    for (const t of farm) expect(Math.min(...round.slice(1).map((b, k) => nearestOn(round[k]!, b, [t.west, t.north]).off))).toBeGreaterThan(400)
    // 150 m wide, 120 m beside the straight line
    const aside = Math.round(120 / g.cellM)
    const half = Math.round(75 / g.cellM)
    const step = Math.round(500 / g.cellM)
    const marks = Array.from({ length: 11 }, (_, k) => k).flatMap((k) =>
      ([['port', -half], ['starboard', half]] as const).map(([side, off]) => point(80 + k * step, 128 + aside + off, { osm_id: k, 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': side })),
    )
    const line = await lineOf(marks)
    const middle = at(g, 80 + 5 * step, 128 + aside)
    expect(Math.min(...line.slice(1).map((b, k) => nearestOn(line[k]!, b, middle).off))).toBeLessThan(75)
  })

  it('gates: pairs of marks up to 2.5 km apart lead on; a wide fairway has none (Gedser and the Elbe)', async () => {
    const g = grid()
    const pairs = (half: number, step: number) =>
      [0, 1, 2].flatMap((k) =>
        ([['port', -half], ['starboard', half]] as const).map(([side, off]) => {
          const [x, y] = [Math.round(40 + (k * step) / g.cellM), 128 + Math.round(off / g.cellM)]
          return box(g, x, y, x, y, { osm_id: k, 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': side })
        }),
      )
    expect(gatesIn(await tilesOf(pairs(75, 1500)))).toHaveLength(2)
    expect(gatesIn(await tilesOf(pairs(450, 1500)))).toEqual([])
  })

  it('pairs of marks open no prohibited area between them: round by deep water (off Amsterdam, 2027-01-02)', async () => {
    const g = grid()
    // a shoal right across but for its north, a marked channel through it, and an area with entry prohibited over the channel
    g.coarse.fill(1)
    for (let y = 15; y < g.height; y++) for (let x = 90; x < 170; x++) g.depth[y * g.width + x] = 150
    const half = Math.round(75 / g.cellM), step = Math.round(400 / g.cellM)
    const marks: Box[] = []
    for (let x = 80, k = 1; x <= 180; x += step, k++) for (const [side, off] of [['port', -half], ['starboard', half]] as const) marks.push(box(g, x, 128 + off, x, 128 + off, { osm_id: k * 2 + (off > 0 ? 1 : 0), 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': side }))
    const through = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve(marks) })
    const shut = { ...box(g, 120, 100, 135, 250, area('no_entry', 'safety', 1)), north: g.placeAt(120, 99.8)[1] }
    const round = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve([...marks, shut]) })
    if (!('routes' in through) || !('routes' in round)) throw new Error('no route')
    // without the area along the marks, with it round
    expect(Math.min(...through.routes.map((r) => distances(r.line).at(-1)! / g.cellM))).toBeLessThan(225)
    const tiles = await tilesOf([...marks, shut])
    expect(round.routes.flatMap((r) => restrictedAlong(r.line, tiles))).toEqual([])
  })

  it('a wide fairway makes the search cheaper only where the depths show too little: it draws no line to it across a lake (the Vrouwezand, 2027-01-02)', async () => {
    // pairs 550 m wide, 780 m from one to the next; in the middle between two of them
    const marked = async (depth: number) => {
      const g = grid()
      g.depth.fill(depth)
      const marks: Box[] = []
      for (let x = 40, k = 1; x <= 210; x += 17, k++) for (const [side, y] of [['port', 122], ['starboard', 134]] as const) marks.push(box(g, x, y, x, y, { osm_id: k * 2 + (y > 128 ? 1 : 0), 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': side }))
      const ends: [number, number] = [128 * g.width + 20, 128 * g.width + 235], router = new Router(g, 1.9)
      const search = new Search(router, { draft: 1.9, seamap: serve(marks) } as never, (cells) => cells.map((c) => g.placeOf(c)), ends, null, [], null, new Set())
      await search.findChannels(g.placeOf(ends[0]), g.placeOf(ends[1]))
      return Boolean(router.marked[128 * g.width + 82])
    }
    expect(await marked(150)).toBe(true)
    expect(await marked(1000)).toBe(false)
  })

  it('a way out of a prohibited area, or through one that closes all of the water, rather than none', async () => {
    const g = grid()
    expect(await go([box(g, 10, 110, 40, 150, area('no_entry', 'safety', 1))])).toMatchObject({ status: 'ok' })
    const all = await go([box(g, 100, -5, 110, 260, area('no_entry', 'military', 1))])
    expect(all.status).toBe('ok')
    expect(all.inside).toBeGreaterThan(300)
  })

  it('an end in one prohibited area does not open another one beside it (Helgoland)', async () => {
    const g = grid()
    // the harbour's area touches a reserve that lies across the straight way
    const harbour = box(g, 215, 110, 250, 150, area('no_entry', 'safety', 1))
    // its edge between two rows of cells, not on their middles
    const reserve = { ...box(g, 180, 60, 215, 150, area('no_entry', 'nature_reserve', 2)), south: g.placeAt(180, 150.8)[1] }
    const found = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve([harbour, reserve]) })
    const line = 'routes' in found ? found.routes[0]!.line : []
    const inside = restrictedAlong(line, await tilesOf([harbour, reserve]))
    expect(inside.map((a) => a.osmId)).toEqual([1])
  })

  it('marks by turns along a mapped line lead between them, where the survey is coarse and, since they count more than it (owner, 2027-01-02), where it is fine (Højestene Løb)', async () => {
    const g = grid()
    // from west to east, port to the north: 60 m beside the line, 450 m from one to the next
    const step = Math.round(450 / g.cellM)
    const y = 130
    const places = Array.from({ length: 12 }, (_, k) => ({ x: 60 + k * step, side: k % 2 ? 'starboard' : 'port' }))
    const off = 60 / g.cellM
    const mark = ({ x, side }: { x: number; side: string }, k: number): Shape => ({ layer: 'seamark', type: 1, points: [g.placeAt(x, y + (side === 'port' ? -off : off))], properties: { osm_id: k, type: 'buoy_lateral', category: side } })
    const track: Shape = { layer: 'seamark', type: 2, points: [g.placeAt(50, y), g.placeAt(70 + 11 * step, y)], properties: { osm_id: 99, type: 'recommended_track' } }
    const tiles = (shapes: Shape[]) => async (ids: { x: number; y: number }[]) => ids.map((t) => vectorTile(shapes, 14, t.x, t.y))
    const all = [track, ...places.map(mark)]
    const ids = Array.from({ length: 100 }, (_, i) => ({ x: 8439 + (i % 10), y: 5343 + Math.floor(i / 10) }))
    expect(alternatesIn(await tiles(all)(ids))).toHaveLength(11)
    // neither the marks alone, nor with one colour on both sides of the line
    expect(alternatesIn(await tiles(all.slice(1))(ids))).toEqual([])
    expect(alternatesIn(await tiles([track, ...places.map((p, k) => mark({ ...p, side: 'port' }, k))])(ids))).toEqual([])
    const wrong = async (coarse: number) => {
      g.coarse.fill(coarse)
      const found = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: tiles(all) })
      const line = 'routes' in found ? found.routes[0]!.line.map((p) => g.positionOf(...p)) : []
      return places.slice(2, -2).filter(({ x, side }) => {
        const k = line.findIndex((p, i) => i > 0 && line[i - 1]!.x <= x && p.x > x)
        const [a, b] = [line[k - 1]!, line[k]!]
        const there = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x)
        return side === 'port' ? there < y - off : there > y + off
      }).length
    }
    expect(await wrong(1)).toBe(0)
    expect(await wrong(0)).toBe(0)
  })

  it('rather through a little shallow water than through a prohibited area (sailor review: Stralsund to Vitte)', async () => {
    const g = grid()
    // a bank right across, a prohibited area round its deep end
    for (let y = 20; y < 256; y++) for (let x = 120; x < 124; x++) g.depth[y * g.width + x] = 150
    const found = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve([box(g, 100, -5, 145, 40, area('no_entry', 'military', 1))]) })
    expect(found).toMatchObject({ status: 'shallow', routes: [{ prohibited: false }] })
    const closed = await suggestOn(g, at(g, 20, 128), at(g, 235, 128), { draft: 1.9, seamap: serve([box(g, 100, -5, 145, 260, area('no_entry', 'military', 1))]) })
    expect(closed).toMatchObject({ routes: [{ prohibited: true }] })
  })

  it('a wide fairway: inside its buoys, the same line there and back (owner, 2026-12-28)', async () => {
    const g = grid()
    const mark = (x: number, y: number, category: string, id: number) => box(g, x, y, x, y, { osm_id: id, 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': category })
    // 900 m wide, from west to east, port to the north
    const rows = [20, 60, 100, 140, 180, 220].flatMap((x, i) => [mark(x, 118, 'port', 2 * i + 1), mark(x, 138, 'starboard', 2 * i + 2)])
    /** How much of a line lies in the rows from `y0` to `y1` (m). */
    const inside = (line: [number, number][], y0: number, y1: number) => {
      let sum = 0
      for (let k = 1; k < line.length; k++) {
        const leg = distances([line[k - 1]!, line[k]!])[1]!
        for (let t = 0; t < 500; t++) {
          const y = Math.floor(g.cellAt(line[k - 1]![0] + ((line[k]![0] - line[k - 1]![0]) * t) / 500, line[k - 1]![1] + ((line[k]![1] - line[k - 1]![1]) * t) / 500) / g.width)
          if (y > y0 && y < y1) sum += leg / 500
        }
      }
      return sum
    }
    const go = async (from: [number, number], to: [number, number]) => {
      const found = await suggestOn(g, at(g, ...from), at(g, ...to), { draft: 1.9, seamap: serve(rows) })
      return 'routes' in found ? found.routes[0]!.line : []
    }
    const [east, west] = [await go([25, 124], [215, 134]), await go([215, 134], [25, 124])]
    expect(inside(east, 0, 118) + inside(east, 138, 256)).toBeLessThan(50)
    // nothing pulls it to a side
    expect(distances(east).at(-1)!).toBeLessThan(distances([east[0]!, east.at(-1)!])[1]! * 1.002)
    expect(west).toEqual(east.toReversed())
  })

  it('a deep gully behind a bank beside a wide fairway: not for a short cut (Den Helder to Harlingen, 2026-12-27)', async () => {
    const g = grid()
    // a bank along the fairway's southern side, a gully south of that, and another bank
    for (const y of [139, 140, 141, 158, 159, 160]) for (let x = 40; x < 200; x++) g.depth[y * g.width + x] = 50
    const mark = (x: number, y: number, category: string, id: number) => box(g, x, y, x, y, { osm_id: id, 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': category })
    const rows = [30, 70, 110, 150, 190, 220].flatMap((x, i) => [mark(x, 126, 'port', 2 * i + 1), mark(x, 136, 'starboard', 2 * i + 2)])
    const north = async (boxes: Box[]) => {
      const found = await suggestOn(g, at(g, 20, 146), at(g, 235, 146), { draft: 1.9, seamap: serve(boxes) })
      const line = 'routes' in found ? found.routes[0]!.line : []
      return line.some((p) => Math.floor(g.cellAt(...p) / g.width) < 139)
    }
    expect(await north([])).toBe(false)
    expect(await north(rows)).toBe(true)
  })

  it('no corner in open water: straight to the island in the way, and on (owner, 2026-12-24: Split to Vis)', async () => {
    const g = grid()
    for (let y = 120; y < 160; y++) for (let x = 120; x < 235; x++) g.depth[y * g.width + x] = 0
    const [from, to] = [at(g, 150, 10), at(g, 60, 245)]
    const found = await suggestOn(g, from, to, { draft: 1.9 })
    const line = 'routes' in found ? found.routes[0]!.line : []
    expect(line.length).toBeLessThanOrEqual(4)
    // hardly longer than round the island's corner, 300 m off
    const round = distances([from, at(g, 118, 118), to]).at(-1)!
    expect(distances(line).at(-1)!).toBeLessThan(round * 1.01)
  })

  it('passes a cardinal mark on its named side, also well away from it', async () => {
    const g = grid()
    const mark = (safe: string, x: number, y: number) => box(g, x, y, x, y, { osm_id: 1, 'seamark:type': 'buoy_cardinal', 'seamark:buoy_cardinal:category': safe })
    // Secca Corsara (owner, 2026-12-24): the line passed 430 m north of a south mark, between it and an island
    const off = Math.round(430 / g.cellM)
    const lat = (y: number) => at(g, 128, y)[1]
    const pass = async (boxes: Box[], y: number, island = 0) => {
      const g = grid()
      // an island 200 m to 2.5 km beyond the line
      for (let d = Math.round(200 / g.cellM); island && d < 2500 / g.cellM; d++) for (let x = 108; x < 148; x++) g.depth[(y + island * d) * g.width + x] = 0
      const found = await suggestOn(g, at(g, 20, y), at(g, 235, y), { draft: 1.9, seamap: serve(boxes) })
      const line = 'routes' in found ? found.routes[0]!.line : []
      const mid = at(g, 128, y)[0]
      const k = line.findIndex((p) => p[0] >= mid)
      const [a, b] = [line[k - 1]!, line[k]!]
      return a[1] + ((b[1] - a[1]) * (mid - a[0])) / (b[0] - a[0])
    }
    expect(await pass([mark('south', 128, 128 + off)], 128, -1)).toBeLessThan(lat(128 + off) - 150 / 111_320)
    expect(await pass([mark('north', 128, 128 - off)], 128, 1)).toBeGreaterThan(lat(128 - off) + 150 / 111_320)
    // on the right side already: straight on
    expect(await pass([mark('north', 128, 128 + off)], 128)).toBeCloseTo(lat(128), 3)
  })

  it('turns round a cardinal mark with the room it should have, also off the path the search found (Les Minquiers: 95 m; `npm run check:routes` has that one)', async () => {
    const g = grid()
    // a bank from the west that ends in a point, an east mark off it
    for (let x = 0; x < 180; x++) for (let y = Math.ceil(128 - (180 - x) / 3); y <= 128 + (180 - x) / 3; y++) g.depth[y * g.width + x] = 0
    const [lon, lat] = at(g, 182, 128)
    const found = await suggestOn(g, at(g, 140, 10), at(g, 90, 246), { draft: 1.9, seamap: serve([box(g, 182, 128, 182, 128, { osm_id: 1, 'seamark:type': 'buoy_cardinal', 'seamark:buoy_cardinal:category': 'east' })]) })
    const line = 'routes' in found ? found.routes[0]!.line : []
    const off = Math.min(...line.slice(1).map((p, k) => nearestOn(line[k]!, p, [lon, lat]).off))
    // 223 m without
    expect(off).toBeGreaterThan(245)
    expect(off).toBeLessThan(400)
    expect(line.length).toBeLessThanOrEqual(4)
    expect(Math.max(...line.map((p) => p[0]))).toBeGreaterThan(lon)
  })

  describe('on a route\'s page', () => {
    let pool: Pool
    let close: () => Promise<void>
    let url: string
    const g = grid()
    const tiles = [box(g, 60, 100, 120, 160, area('restricted_entry', 'seal_sanctuary', 7, 'Doove Balg')), box(g, 150, 100, 170, 160, area('no_entry', 'military', 8))]
    beforeAll(async () => {
      pool = await testPool()
      await resetData(pool)
      const seamapTiles = new SeamapTiles({ pool, source: async (_z, x, y) => tileWith(tiles, x, y) as never })
      const server = await startServer(pool, {}, false, undefined, { seamapTiles })
      url = server.url
      close = () => server.app.close()
    })
    afterAll(async () => {
      await close()
      await pool.query('DELETE FROM seamap_tiles')
      await pool.end()
    })

    it('saved and while drawing: name, what it is for, how far', async () => {
      await pool.query('DELETE FROM seamap_tiles')
      const boatId = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000034', 'Blue Haven')).id
      const cookie = await login(url, pool)
      const coordinates = [at(g, 20, 128), at(g, 235, 128)]
      const expected = [
        { name: 'Doove Balg', entry: 'limited', categories: ['seal_sanctuary'], length: expect.any(Number), distance: expect.any(Number) },
        { name: null, entry: 'closed', categories: ['military'] },
      ]
      const check = await call(url, '/api/v1/boats/{boatId}/routes/drawn/way', { method: 'POST', cookie, params: { boatId }, body: { coordinates } })
      expect((check.body as any).areas).toMatchObject(expected)
      const saved = await call(url, '/api/v1/boats/{boatId}/routes/drawn', { method: 'POST', cookie, params: { boatId }, body: { coordinates } })
      const worker = new BackgroundWorker({ pool, log: { info() {}, warn() {}, error() {}, debug() {} } as never, seamap: new SeamapTiles({ pool, source: async (_z, x, y) => tileWith(tiles, x, y) as never }) })
      await worker.runOnce()
      await worker.idle()
      const page = await call(url, '/api/v1/boats/{boatId}/routes/{routeId}', { cookie, params: { boatId, routeId: (saved.body as any).route.id } })
      expect((page.body as any).onTheWay.areas).toMatchObject(expected)
    })
  })
})
