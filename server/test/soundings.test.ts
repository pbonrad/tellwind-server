import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { mercatorLat, mercatorLon, mercatorX, mercatorY } from '../src/geo/tiles.ts'
import { upsertBoat } from '../src/keys.ts'
import { depthGrid } from '../src/routing/grid.ts'
import { Depths, stretches } from '../src/seascape/along.ts'
import { checkPendingDepths } from '../src/seascape/routes.ts'
import { SeascapeTiles } from '../src/seascape/tiles.ts'
import { Cog, type Fetch } from '../src/soundings/cog.ts'
import { netherlandsSoundings, rdOf } from '../src/soundings/netherlands.ts'
import { LOOKS, NONE, shallowest, Soundings, type SoundingSource } from '../src/soundings/soundings.ts'
import { resetData, testPool } from './helpers/db.ts'
import { vectorTile } from './helpers/shapes.ts'

/** Official soundings on top of the depths (0.36.0), from files made here: never the internet. */
const SEASCAPE = new URL('./fixtures/seascape', import.meta.url).href
/** On the Wadden Sea from Kornwerderzand towards Harlingen (the Boontjes). */
const WADDEN = [[5.345, 53.095], [5.375, 53.125]]
const NODATA = 3.4e38

/** A file as Rijkswaterstaat's: whole cells of 1 m and a copy of 8 m, whose blocks of 512 say `value` (m above NAP), or nothing. */
function file(west: number, north: number, columns: number, rows: number, value: (block: number) => number | null): Buffer {
  const B = 512
  const blocks = Array.from({ length: columns * rows }, (_, b) => deflateSync(Buffer.from(new Float32Array(B * B).map((_v, i) => (value(b) === null ? NODATA : value(b)! + (i % 7) / 1000)).buffer)))
  const chunks: Buffer[] = []
  let at = 0
  const put = (b: Buffer) => {
    chunks.push(b)
    at += b.length
    return at - b.length
  }
  put(Buffer.alloc(16))
  const places = blocks.map(put)
  const longs = (v: number[]) => { const b = Buffer.alloc(v.length * 8); v.forEach((x, i) => b.writeBigUInt64LE(BigInt(x), i * 8)); return b }
  const doubles = (v: number[]) => { const b = Buffer.alloc(v.length * 8); v.forEach((x, i) => b.writeDoubleLE(x, i * 8)); return b }
  const directory = (scale: number, last: boolean) => {
    const tags: [number, number, number, Buffer][] = [
      [256, 4, 1, longs([columns * B * (8 / scale)])], [257, 4, 1, longs([rows * B * (8 / scale)])], [259, 3, 1, longs([8])],
      [322, 3, 1, longs([B])], [323, 3, 1, longs([B])], [324, 16, places.length, longs(places)], [325, 16, places.length, longs(blocks.map((b) => b.length))], [339, 3, 1, longs([3])],
      ...(scale === 1 ? ([[33_550, 12, 3, doubles([1, 1, 0])], [33_922, 12, 6, doubles([0, 0, 0, west, north, 0])], [42_113, 2, 8, Buffer.from('3.4e+38\0')]] as [number, number, number, Buffer][]) : []),
    ]
    const entries = tags.map(([tag, type, count, v]) => {
      const e = Buffer.alloc(20)
      e.writeUInt16LE(tag, 0)
      e.writeUInt16LE(type, 2)
      e.writeBigUInt64LE(BigInt(count), 4)
      if (v.length <= 8) v.copy(e, 12)
      else e.writeBigUInt64LE(BigInt(put(v)), 12)
      return e
    })
    const start = at
    put(Buffer.concat([longs([tags.length]), ...entries, longs([last ? 0 : at + 8 + tags.length * 20 + 8 + reserved])]))
    return start
  }
  // the second directory's own values come before it
  const reserved = columns * rows * 16
  const first = directory(1, false)
  directory(8, true)
  const whole = Buffer.concat(chunks)
  whole.write('II', 0, 'latin1')
  whole.writeUInt16LE(43, 2)
  whole.writeUInt16LE(8, 4)
  whole.writeBigUInt64LE(BigInt(first), 8)
  return whole
}
/** Serves parts of files by their name; `asked` counts them. */
const serve = (files: Record<string, Buffer>, tag = () => '"1"') => {
  const asked: string[] = []
  const get: Fetch = async (url, { headers }) => {
    const name = url.split('/').at(-1)!
    asked.push(name)
    const f = files[name]
    if (!f) return new Response(null, { status: 404 })
    if (headers['If-Match'] && headers['If-Match'] !== tag()) return new Response(null, { status: 412 })
    const [from, to] = headers.Range!.slice(6).split('-').map(Number)
    return new Response(new Uint8Array(f.subarray(from, to! + 1)), { status: 206, headers: { etag: tag() } })
  }
  return { get, asked }
}
const at = ([lon, lat]: number[], tile: Int16Array) => {
  const [x, y] = [mercatorX(lon!, 2048), mercatorY(lat!, 2048)]
  return tile[Math.floor((y % 1) * 512) * 512 + Math.floor((x % 1) * 512)]
}
const tileOf = ([lon, lat]: number[]) => [11, Math.floor(mercatorX(lon!, 2048)), Math.floor(mercatorY(lat!, 2048))] as const

describe('files of soundings, read in parts', () => {
  it('the Dutch national grid at known places', () => {
    // the tower of Amersfoort is its middle; Westertoren, Amsterdam; Martinitoren, Groningen
    for (const [lon, lat, x, y] of [[5.38720621, 52.1551744, 155_000, 463_000], [4.88352559, 52.37453253, 120_700.723, 487_525.501], [6.56820053, 53.21938317, 233_883.131, 582_065.167]] as const) {
      expect(rdOf(lon, lat).x).toBeCloseTo(x, -0.5)
      expect(Math.abs(rdOf(lon, lat).y - y)).toBeLessThan(1)
    }
  })

  it('only the blocks in a box, none for empty ones; a value where there is one', async () => {
    const { get, asked } = serve({ 'a.tif': file(100_000, 600_000, 4, 2, (b) => (b === 5 ? -4.1 : null)) })
    const cog = (await Cog.open('http://x/a.tif', 8, get))!
    expect([cog.cell, cog.west, cog.north]).toEqual([8, 100_000, 600_000])
    const opened = asked.length
    expect(await cog.within(100_000, 596_000, 104_000, 600_000)).toBeNull()
    expect(asked.length).toBe(opened)
    const look = (await cog.within(103_000, 594_000, 107_000, 597_000))!
    expect(look(105_000, 595_000)).toBeCloseTo(-4.1, 1)
    expect(look(103_000, 595_000)).toBeNull()
    expect(asked.length).toBe(opened + 1)
    expect(await Cog.open('http://x/none.tif', 8, get)).toBeNull()
  })

  it('a depth tile of them in cm below NAP; other countries are not asked about, a renewed file is opened again', async () => {
    const place = [5.36, 53.11]
    const { x, y } = rdOf(place[0]!, place[1]!)
    let tag = '"1"'
    const { get } = serve({ 'NN_waddenzee_NAP.tif': file(x - 6000, y + 6000, 3, 3, (b) => (b === 4 ? -4 : null)) }, () => tag)
    const source = netherlandsSoundings('http://x', get)
    expect(source.covers(...tileOf(place))).toBe(true)
    expect(source.covers(...tileOf([10.2, 54.45]))).toBe(false)
    const looks = (await source.tile(...tileOf(place)))!
    expect(looks).toHaveLength(512 * 512 * LOOKS * LOOKS)
    const tile = shallowest(looks)
    expect(at(place, tile)).toBeGreaterThanOrEqual(399)
    expect(at(place, tile)).toBeLessThanOrEqual(400)
    expect(at([5.29, 53.11], tile)).toBe(NONE)
    expect(await source.tile(...tileOf([4.3, 51.5]))).toBeNull()
    const other = netherlandsSoundings('http://x', get)
    await other.tile(...tileOf([4.3, 51.5]))
    tag = '"2"'
    await expect(other.tile(...tileOf(place))).rejects.toThrow('412')
    expect(at(place, shallowest((await other.tile(...tileOf(place)))!))).toBeGreaterThan(390)
  })
})

describe('depths with official soundings', () => {
  let pool: Pool
  beforeAll(async () => {
    pool = await testPool()
  })
  afterAll(() => pool.end())
  beforeEach(() => resetData(pool))

  const fixed = (cm: number | null, asked: string[] = []): SoundingSource => ({
    covers: (_z, x) => x < 1060,
    tile: async (_z, x, y) => {
      asked.push(`${x}/${y}`)
      return cm === null ? null : new Int16Array(512 * 512 * LOOKS * LOOKS).fill(cm)
    },
  })
  const failing: SoundingSource = { covers: () => true, tile: () => Promise.reject(new Error('offline')) }
  const tiles = (...sources: SoundingSource[]) => SeascapeTiles.from(pool, SEASCAPE, sources.length ? new Soundings(pool, sources) : undefined)
  const along = (...sources: SoundingSource[]) => new Depths(tiles(...sources)).along(WADDEN)

  it('they count before an old survey, less the tide; none or out of reach: as without them, and worth another look', async () => {
    const without = await along()
    expect(stretches(without, 1.8).stretches.map((s) => s.kind)).toContain('shallow')
    const deep = await along(fixed(500))
    expect(stretches(deep, 1.8).stretches).toEqual([])
    // 5 m below NAP, 1.3 m of tide
    expect(Math.min(...deep.depths.filter((d) => d !== null))).toBeGreaterThan(340)
    expect(Math.max(...deep.depths.filter((d) => d !== null))).toBeLessThan(400)
    expect(deep.incomplete).toBeUndefined()
    await resetData(pool)
    expect(await along(fixed(null))).toEqual(without)
    await resetData(pool)
    expect(await along(failing)).toEqual({ ...without, incomplete: true })
  })

  it("a breakwater's stones beside the line don't count, those under it do", async () => {
    // one pixel of 1.1 m in 5 m of water; the line runs north past it, or over it. Its look nearest to the line lies 8 m east of its middle
    const S = 2048 * 512
    const [x, y] = [Math.floor(mercatorX(5.36, S)), Math.floor(mercatorY(53.11, S))]
    const shoal: SoundingSource = {
      covers: (_z, tx) => tx < 1060,
      tile: async (_z, tx, ty) => {
        const looks = new Int16Array(512 * 512 * LOOKS * LOOKS).fill(500)
        if (tx === Math.floor(x / 512) && ty === Math.floor(y / 512)) {
          for (const k of [0, 1, 2]) looks.fill(110, ((y % 512) * LOOKS + k) * 512 * LOOKS + (x % 512) * LOOKS, ((y % 512) * LOOKS + k) * 512 * LOOKS + (x % 512) * LOOKS + LOOKS)
        }
        return looks
      },
    }
    const pixelM = (40_075_017 * Math.cos((53.11 * Math.PI) / 180)) / S
    /** Marks of a line so far east of the pixel's edge (m), with a breakwater so far west of its middle. */
    const marks = async (east: number, breakwater: number | null, shift = 0) => {
      const lon = mercatorLon(x + 1 + east / pixelM, S)
      const wall = breakwater === null ? null : mercatorLon(x + 0.5 - breakwater / pixelM, S)
      const properties = { osm_id: 1, 'seamark:type': 'shoreline_construction', 'seamark:shoreline_construction:category': 'breakwater' }
      const points: [number, number][] = wall === null ? [] : [[wall, mercatorLat(y - 8, S)], [wall, mercatorLat(y + 8, S)]]
      const seamap = async (ids: { x: number; y: number }[]) => ids.map((t) => vectorTile(wall === null ? [] : [{ layer: 'seamark', type: 2, points, properties }], 14, t.x, t.y))
      const samples = await new Depths(tiles(shoal), seamap).along([[lon, mercatorLat(y + 20.5 + shift, S)], [lon, mercatorLat(y - 19.5 + shift, S)]])
      return stretches(samples, 1.8).stretches.map((s) => s.kind)
    }
    expect(await marks(5, null)).toEqual(['shallow'])
    expect(await marks(5, 20)).toEqual([])
    // too far from it to be its stones
    expect(await marks(5, 45)).toEqual(['shallow'])
    // wherever the samples lie, every 25 m: the pixel is 23 m wide
    for (const shift of [0, 0.3, 0.6, 0.9]) expect(await marks(-5, 30, shift)).toEqual(['shallow'])
  })

  it('shallow on the edge of a pixel is not shallow under a line through its middle (2026-12-26, IJmuiden)', async () => {
    const S = 2048 * 512
    const [x, y] = [Math.floor(mercatorX(5.36, S)), Math.floor(mercatorY(53.11, S))]
    // the western third of a column of pixels is a wall's foot
    const foot: SoundingSource = {
      covers: (_z, tx) => tx < 1060,
      tile: async (_z, tx) => new Int16Array(512 * 512 * LOOKS * LOOKS).map((_v, i) => (tx === Math.floor(x / 512) && i % (512 * LOOKS) === (x % 512) * LOOKS ? 0 : 600)),
    }
    const marks = async (across: number) => {
      const lon = mercatorLon(x + across, S)
      const samples = await new Depths(tiles(foot)).along([[lon, mercatorLat(y + 10, S)], [lon, mercatorLat(y - 10, S)]])
      return stretches(samples, 1.8).stretches.map((s) => s.kind)
    }
    expect(await marks(0.8)).toEqual([])
    // within 10 m of it, and over it
    expect(await marks(0.5)).toEqual(['shallow'])
    expect(await marks(0.1)).toEqual(['shallow'])
  })

  it('fetched once; in the search\'s grid too, where land stays land', async () => {
    const asked: string[] = []
    await along(fixed(500, asked))
    const first = asked.length
    await along(fixed(500, asked))
    expect(first).toBeGreaterThan(0)
    expect(asked.length).toBe(first)
    const [, x, y] = tileOf(WADDEN[0]!)
    const area = { x, y, columns: 1, rows: 1 }
    const [old, now] = [await depthGrid(tiles(), area), await depthGrid(tiles(fixed(500)), area)]
    const cell = old.cellAt(5.36, 53.11)
    expect(old.depth[cell]).not.toBe(now.depth[cell])
    expect(now.depth[cell]).toBeGreaterThan(340)
    const land = [...old.depth.keys()].filter((i) => old.depth[i] === 32_767)
    expect(land.length).toBeGreaterThan(0)
    expect(land.every((i) => now.depth[i] === 32_767)).toBe(true)
  })

  it('a route worked out while they were out of reach is looked at again later', async () => {
    const boat = await upsertBoat(pool, 'urn:mrn:imo:mmsi:244000001', 'Blue Haven')
    await pool.query(
      `INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, source, geom_hash)
       SELECT $1, g, 2, ST_Length(g), ST_StartPoint(g::geometry)::geography, ST_EndPoint(g::geometry)::geography, 'file', 'x' FROM (SELECT ST_GeomFromText($2, 4326)::geography AS g) AS l`,
      [boat.id, `LINESTRING(${WADDEN.map((p) => p.join(' ')).join(', ')})`],
    )
    expect(await checkPendingDepths(pool, new Depths(tiles(failing)))).toHaveLength(1)
    expect(await checkPendingDepths(pool, new Depths(tiles(fixed(500))))).toHaveLength(0)
    await pool.query("UPDATE route_depths SET retry_at = now() - interval '1 minute'")
    expect(await checkPendingDepths(pool, new Depths(tiles(fixed(500))))).toHaveLength(1)
    const { rows } = await pool.query('SELECT retry_at, (SELECT min(v) FROM unnest(depths) v) AS least FROM route_depths')
    expect(rows[0].retry_at).toBeNull()
    expect(rows[0].least).toBeGreaterThan(340)
  })
})
