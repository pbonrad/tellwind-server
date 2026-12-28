import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { tileSource as anyTileSource, type TileSource } from '../src/geo/tiles.ts'
import { upsertBoat } from '../src/keys.ts'
import { checkPendingRoutes } from '../src/seamap/features.ts'
import { SeamapTiles, tileSource } from '../src/seamap/tiles.ts'
import { distances, part } from '../src/geo/line.ts'
import { landAlong } from '../src/seamap/land.ts'
import { dropFeet, Depths, stretches, type DepthSamples } from '../src/seascape/along.ts'
import { correctionFor, highWaterRise, lowWaterAt, Surveys } from '../src/seascape/datum.ts'
import { besideOf, checkPendingDepths, depthsAtHighWater, depthsOf } from '../src/seascape/routes.ts'
import { decodeDepths, DRYING, LAND, SeascapeTiles, UNKNOWN } from '../src/seascape/tiles.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { call, login } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

/** Real Seascape and Seamap tiles (test/fixtures), never the internet. */
const SEASCAPE = new URL('./fixtures/seascape', import.meta.url).href
const SEAMAP = new URL('./fixtures/seamap', import.meta.url).href
/** On the IJsselmeer, along the Afsluitdijk within 1 to 2 km of it. */
const BESIDE_DIKE = [[5.12, 52.95], [5.33, 53.055]]
/** On its other side: the Wadden Sea from Kornwerderzand towards Harlingen, over the flats. */
const WADDEN = [[5.33, 53.085], [5.39, 53.17]]
/** Off Harwich, ending 5 m deep beside the piers of the town (owner, 2026-12-28). */
const HARWICH = [[1.2890128, 51.9502236], [1.2867263, 51.9489772]]
const KORNWERDERZAND = [[5.333, 53.079], [5.3351, 53.0739], [5.3369, 53.0693], [5.342, 53.06]]
/** Past mapped rocks in the Kiel Fjord. */
const KIEL = [[10.2015, 54.447], [10.1988, 54.458]]

/** Samples every 25 m from depths in m. */
const samples = (depths: (number | null)[], uncertainty = 0): DepthSamples => ({
  length: (depths.length - 1) * 25,
  depths: depths.map((d) => (d === null ? null : Math.round(d * 100))),
  uncertainty: depths.map(() => uncertainty),
})
const many = (n: number, d: number | null) => Array.from({ length: n }, () => d)
const brief = (s: DepthSamples, draft = 1.9) => stretches(s, draft).stretches.map((x) => [x.kind, Math.round(x.from), Math.round(x.to), x.depth])

describe('what is tight or too shallow along a line', () => {
  it('red below the draft, orange below half a metre more plus the uncertainty, else nothing', () => {
    const line = [...many(20, 5), ...many(10, 2.2), ...many(20, 5), ...many(10, 1.8), ...many(20, 5)]
    expect(brief(samples(line))).toEqual([['tight', 488, 738, 2.2], ['shallow', 1238, 1488, 1.8]])
    expect(brief(samples([...many(20, 5), ...many(10, 2.5), ...many(20, 5)]))).toEqual([])
    expect(brief(samples([...many(20, 5), ...many(10, 2.5), ...many(20, 5)], 20))).toEqual([['tight', 488, 738, 2.5]])
    // the uncertainty never makes it red
    expect(brief(samples(many(20, 1.9), 100))).toEqual([['tight', 0, 475, 1.9]])
  })

  it('beside a lock or a bridge too little water is no depth known, further on it counts (owner, 2026-12-25)', () => {
    const s = samples([...many(40, 5), ...many(10, 1), ...many(40, 5), ...many(10, 1.5), ...many(40, 5)])
    const found = (beside: { at: number; reach: number }[]) => stretches(s, 1.9, beside)
    expect(found([]).stretches).toHaveLength(2)
    expect(found([{ at: 1400, reach: 500 }])).toMatchObject({ stretches: [{ kind: 'shallow', depth: 1.5 }], noDepth: 250 })
    // deep water there stays known, and only part of a shoal may lie near
    expect(found([{ at: 800, reach: 200 }])).toMatchObject({ stretches: [{ depth: 1 }, { depth: 1.5 }], noDepth: 25 })
  })

  it('in the harbour at an end as well: from what a line passes', () => {
    const s = samples([...many(10, 1), ...many(40, 5), ...many(10, 1)])
    const way = { locks: [], bridges: [], harbours: [{ distance: s.length }] }
    // the start is no harbour: its shoal stays
    expect(stretches(s, 1.9, besideOf(way)).stretches.map((x) => Math.round(x.from))).toEqual([0])
    expect(stretches(s, 1.9, besideOf({ ...way, harbours: [{ distance: 0 }, ...way.harbours] }))).toMatchObject({ stretches: [], noDepth: 475 })
    // from where the line leaves it, not from the berth
    expect(besideOf({ ...way, harbours: [{ distance: 0, end: 'start', within: 300 }, { distance: 1475, end: 'end', within: 200 }] })).toEqual([{ at: 150, reach: 650, harbour: true }, { at: 1375, reach: 600, harbour: true }])
  })

  it('a short shallow stretch within 1 km of the harbour at an end is unsure where only a survey shows it (owner, 2026-12-27, Harlingen)', () => {
    const spot = (n: number, sounded = false, from = 60) => {
      const s = samples([...many(from, 6), ...many(n, 1.4), ...many(100 - from - n, 6)]) // the harbour at 2475 m, believed up to 1975
      return { ...s, sounded: s.depths.map((_, i) => i < from || sounded) }
    }
    const harbour = besideOf({ locks: [], bridges: [], harbours: [{ distance: 2475, end: 'end' }] })
    const kinds = (s: DepthSamples, beside = harbour) => stretches(s, 1.83, beside).stretches.map((x) => x.kind)
    expect(kinds(spot(1))).toEqual(['unsure'])
    expect(kinds(spot(3))).toEqual(['unsure'])
    // 100 m long, officially sounded, further out, no harbour there, or not known where the depths are from: too shallow
    expect(kinds(spot(4))).toEqual(['shallow'])
    expect(kinds(spot(1, true))).toEqual(['shallow'])
    expect(kinds(spot(1, false, 58))).toEqual(['shallow'])
    expect(kinds(spot(1), besideOf({ locks: [{ distance: 2475 }], bridges: [], harbours: [] }))).toEqual(['shallow'])
    expect(kinds({ ...spot(1), sounded: [] })).toEqual(['shallow'])
    // part of a longer shoal with gaps of less than 200 m
    const two = spot(1)
    two.depths[66] = 140
    expect(kinds(two)).toEqual(['shallow'])
    const line = [[5, 53], [5.0369, 53]]
    expect(depthsOf(spot(1), line, 1.83, harbour)).toMatchObject({ tooShallow: 0, stretches: [{ kind: 'unsure', depth: 1.4 }] })
  })

  it('a line being drawn is judged at an ordinary high water: what the tide solves, and how much of it (owner, 2026-12-27)', () => {
    // south of Ameland; the IJsselmeer's correction tells a lake
    const line = [[5.6, 53.4], [5.6377, 53.4]]
    const rise = highWaterRise(53.4, 5.6, 20) / 100
    expect(rise).toBeGreaterThan(1.8)
    expect(rise).toBeLessThan(3)
    const at = (spot: number, uncertainty = 20) => {
      const s = samples([...many(40, 6), ...many(8, spot), ...many(52, 6)])
      return depthsAtHighWater({ ...s, uncertainty: s.depths.map(() => uncertainty) }, line, 1.5)
    }
    const kinds = (d: ReturnType<typeof at>) => d.stretches.map((s) => s.kind)
    // 0.6 m at the lowest tide: 0.9 m of tide; tight then only: nothing
    expect(at(0.6)).toMatchObject({ tooShallow: 0, tide: 0.9, stretches: [{ kind: 'tide', depth: 0.6 }] })
    expect(at(1.7)).toMatchObject({ tooShallow: 0, tide: null, stretches: [] })
    // too shallow even at high water: with the depth there is then
    const flat = at(-2)
    expect(flat).toMatchObject({ tide: null, stretches: [{ kind: 'shallow', highWater: true }] })
    expect(flat.stretches[0]!.depth).toBeCloseTo(rise - 2, 1)
    expect(flat.tooShallow).toBeGreaterThan(150)
    // without a tide as ever
    expect(kinds(at(0.6, 10))).toEqual(['shallow'])
    expect(at(0.6, 10).stretches[0]!.highWater).toBeUndefined()
    expect(kinds(at(1.7, 10))).toEqual(['tight'])
    expect(highWaterRise(52.8, 5.35, 10)).toBe(0)
    // a shoal's slopes belong to it
    const shoal = samples([...many(40, 6), ...many(4, 0.6), ...many(8, -2), ...many(4, 0.6), ...many(44, 6)])
    expect(kinds(depthsAtHighWater({ ...shoal, uncertainty: shoal.depths.map(() => 20) }, line, 1.5))).toEqual(['shallow'])
    expect(depthsAtHighWater(shoal, line, null)).toMatchObject({ status: 'no_draft', tide: null, stretches: [] })
  })

  it('the same samples with another draft', () => {
    const s = samples([...many(20, 5), ...many(10, 1.8), ...many(20, 5)])
    expect(brief(s, 1.9)[0]![0]).toBe('shallow')
    expect(brief(s, 1.5)[0]![0]).toBe('tight')
    expect(brief(s, 1.2)).toEqual([])
  })

  it('stretches less than 200 m apart are one, with the least depth and where it is', () => {
    const s = samples([...many(10, 5), 1.5, ...many(6, 5), 1.2, ...many(20, 5), 1.6, ...many(10, 5)])
    expect(brief(s)).toEqual([['shallow', 238, 438, 1.2], ['shallow', 938, 963, 1.6]])
    expect(stretches(s, 1.9).stretches[0]!.depthAt).toBeCloseTo(17 * 25)
  })

  it('the low water a coarse survey fades to before a lock is no depth known, however far beyond 500 m it starts; a shoal that goes on is (owner, 2026-12-25)', () => {
    // 25 m a sample, the lock at 2000 m: 3 m deep, fading from `from` on to nothing at its walls
    const fading = (from: number) => ({
      length: 4000,
      depths: Array.from({ length: 161 }, (_, k) => (k * 25 < from || k > 88 ? 300 : k > 72 ? null : 150)),
      uncertainty: Array(161).fill(10),
    })
    const lock = besideOf({ locks: [{ distance: 2000 }], bridges: [], harbours: [] })
    expect(stretches(fading(900), 1.9, lock).stretches).toEqual([])
    expect(stretches(fading(300), 1.9, lock).stretches).toMatchObject([{ kind: 'shallow', from: 287.5 }])
    // a bridge has no outer harbour
    expect(stretches(fading(900), 1.9, besideOf({ locks: [], bridges: [{ distance: 2000 }], harbours: [] })).stretches).toMatchObject([{ from: 887.5 }])
  })

  it('a short tight stretch is left out, a short too shallow one never; the tight water beside red is listed apart', () => {
    expect(brief(samples([...many(20, 5), 2, 2, ...many(20, 5)]))).toEqual([])
    expect(brief(samples([...many(20, 5), 1, ...many(20, 5)]))).toEqual([['shallow', 488, 513, 1]])
    expect(brief(samples([...many(10, 5), ...many(8, 2), 1, ...many(8, 2), ...many(10, 5)])).map((x) => x[0])).toEqual(['tight', 'shallow', 'tight'])
  })

  it('no depth known is no stretch, and counted', () => {
    const r = stretches(samples([...many(10, 5), ...many(8, null), ...many(10, 5)]), 1.9)
    expect(r).toEqual({ stretches: [], noDepth: 200 })
    expect(stretches(samples(many(5, null)), 1.9)).toEqual({ stretches: [], noDepth: 100 })
  })

  it('the part of a line between two distances, with the points between', () => {
    const line = [[5, 53], [5.01, 53], [5.01, 53.01]]
    const along = distances(line)
    expect(along[1]).toBeCloseTo(671.2, 0)
    const middle = part(line, along, along[1]! - 100, along[1]! + 100)
    expect(middle).toHaveLength(3)
    expect(middle[1]).toEqual([5.01, 53])
    expect(part(line, along, 0, along[2]!)).toEqual(line)
  })
})

describe('down to the lowest tide', () => {
  it('the grid\'s value at known places', () => {
    const at = (lat: number, lon: number) => lowWaterAt(lat, lon)
    expect(at(52.965, 4.785)).toMatchObject({ official: true, value: expect.closeTo(1.21, 1) }) // Den Helder
    expect(at(51.44, 3.6)).toMatchObject({ official: true, value: expect.closeTo(2.5, 1) }) // Vlissingen
    expect(at(48.65, -2.05)).toMatchObject({ official: true, value: expect.closeTo(6.6, 1) }) // St Malo
    expect(at(50.76, -1.3)).toMatchObject({ official: false, value: expect.closeTo(2.05, 1) }) // Solent: the tide model
    expect(at(39.5, 2.6)!.value).toBeCloseTo(0, 1) // Palma
    expect(at(47.5, 10)).toBeNull() // far inland
  })

  it('official grids as they are, the model with an addition, little tide at least 0.3 m, no value: not known', () => {
    expect(correctionFor({ value: 1.4, official: true }, false)).toEqual({ cm: 140, uncertainty: 20 })
    expect(correctionFor({ value: 2, official: false }, false)).toEqual({ cm: 230, uncertainty: 40 })
    expect(correctionFor({ value: 0.05, official: true }, false)).toEqual({ cm: 30, uncertainty: 10 })
    expect(correctionFor({ value: 1.2, official: true }, true)).toEqual({ cm: 30, uncertainty: 10 })
    expect(correctionFor(null, true)).toEqual({ cm: 30, uncertainty: 10 })
    expect(correctionFor(null, false)).toBeNull()
  })

  it('which surveys refer to the lowest tide already: EMODnet does, the Dutch one over it does not', async () => {
    const source = anyTileSource(`${SEASCAPE}/coverage`, { name: 'x', extension: 'pbf' })
    const tiles = await Promise.all([[126, 88], [131, 82], [131, 83], [133, 82]].map(async ([x, y]) => ({ x: x!, y: y!, data: await source(8, x!, y!) })))
    const surveys = new Surveys(tiles)
    expect(surveys.at(53.09, 5.33)).toEqual({ lowWater: false, cell: 0 }) // Wadden Sea: Vaklodingen over EMODnet
    expect(surveys.at(53.98, 8.4).lowWater).toBe(true) // off Cuxhaven: EMODnet and the German waterways
    expect(surveys.at(48.658, -2.06)).toEqual({ lowWater: true, cell: 0, fine: true }) // the channel off Saint-Malo: Litto3D over EMODnet
    expect(surveys.at(0, 0)).toEqual({ lowWater: false, cell: 450 }) // no survey: the world's ocean map, on mean sea level
    expect(new Surveys([{ x: 131, y: 82, data: new Uint8Array([7, 7]) }]).at(53.09, 5.33)).toEqual({ lowWater: false, cell: 450 })
  })
})

describe('depths along real lines', () => {
  let pool: Pool
  let depths: Depths
  let fetched: string[]
  const files = anyTileSource(SEASCAPE, { name: 'x', extension: 'webp' })
  const coverage = anyTileSource(`${SEASCAPE}/coverage`, { name: 'x', extension: 'pbf' })
  const reader = (source: TileSource = files) => new Depths(new SeascapeTiles({ pool, depths: source, coverage }))

  beforeAll(async () => {
    pool = await testPool()
  })
  beforeEach(async () => {
    await resetData(pool)
    fetched = []
    depths = reader(async (z, x, y) => {
      fetched.push(`${z}/${x}/${y}`)
      return files(z, x, y)
    })
  })

  it('a tile: depths in cm, land, drying and unknown apart; an unreadable or cut-off one has none', async () => {
    const data = (await files(11, 1051, 667))!
    const d = (await decodeDepths(data))!
    expect(d).toHaveLength(512 * 512)
    expect(d.some((v) => v === LAND)).toBe(true)
    expect(d.some((v) => v > 0 && v < UNKNOWN)).toBe(true)
    expect([LAND, DRYING, UNKNOWN]).toEqual([32_767, 32_766, 32_765])
    expect(await decodeDepths(new Uint8Array([1, 2, 3]))).toBeNull()
    expect(await decodeDepths(data.slice(0, data.length / 2))).toBeNull()
  })

  it('a pier beside the line is no water that falls dry on it: a detailed survey gets a second look in finer tiles', async () => {
    const s = await depths.along(HARWICH)
    expect(fetched.filter((f) => f.startsWith('13/'))).toEqual(['13/4125/2707'])
    expect(brief(s, 1.8)).toEqual([])
    expect(s.depths.at(-1)).toBeGreaterThan(200)
    expect(s.incomplete).toBeUndefined()

    // without the finer tile, or with it out of reach: as the coarser one says, and in the second case worth another look
    const without = async (fine: () => Promise<null>) => {
      await resetData(pool)
      return reader(async (z, x, y) => (z === 13 ? fine() : files(z, x, y))).along(HARWICH)
    }
    const missing = await without(async () => null)
    expect(brief(missing, 1.8)).toMatchObject([['shallow', expect.any(Number), expect.any(Number), -2.03]])
    expect(missing.incomplete).toBeUndefined()
    expect(await without(() => Promise.reject(new Error('offline')))).toEqual({ ...missing, incomplete: true })
  })

  it('what is shallow under the line stays so on a second look', async () => {
    // over the head of the pier
    const over = await depths.along([[1.2878, 51.9500], [1.2882, 51.9488]])
    expect(fetched.some((f) => f.startsWith('13/'))).toBe(true)
    expect(brief(over, 1.8).map((x) => x[0])).toContain('shallow')
  })

  it('the IJsselmeer right beside the Afsluitdijk is a lake: no tide taken off, nothing marked', async () => {
    const s = await depths.along(BESIDE_DIKE)
    // the grid itself reaches across the dike
    expect(lowWaterAt(53.05, 5.32)!.value).toBeGreaterThan(0.3)
    expect(new Set(s.uncertainty)).toEqual(new Set([10]))
    expect(brief(s)).toEqual([])
    expect(Math.min(...(s.depths as number[]))).toBeGreaterThan(220)
    // the tiles near the line, and 3 × 3 coarse ones to see the lake as a whole
    expect(fetched.filter((f) => f.startsWith('11/')).length).toBeLessThan(8)
    expect(fetched.filter((f) => f.startsWith('8/')).length).toBeLessThanOrEqual(12)
  })

  it('on the dike\'s other side the Wadden Sea gets its tide: the flats fall dry', async () => {
    const s = await depths.along(WADDEN)
    expect(s.uncertainty).toContain(20)
    expect(s.uncertainty).not.toContain(10)
    const [flats, ...rest] = stretches(s, 1.9).stretches
    expect(rest).toEqual([])
    expect(flats!.kind).toBe('shallow')
    expect(flats!.depth).toBeLessThan(0)
    expect(flats!.to - flats!.from).toBeGreaterThan(9000)
  })

  it('the Kiel Canal, 11 m deep but narrower than the survey\'s cells: no depth known, not too shallow', async () => {
    const canal = [[10.023, 54.3604], [10.0224, 54.3604], [10.0218, 54.36], [10.0085, 54.3563], [9.992, 54.3476], [9.9787, 54.3439], [9.9382, 54.3408], [9.9211, 54.3439], [9.9021, 54.3497]]
    const found = stretches(await depths.along(canal), 1.9)
    expect(found.stretches).toEqual([])
    expect(found.noDepth).toBeCloseTo(distances(canal).at(-1)!, 0)
  })

  it('the foot of a coarse survey\'s slope to land is no depth known; a small shoal in open water stays', () => {
    const after = (depths: (number | null)[], cell = 115) => {
      const samples = { length: 25 * (depths.length - 1), depths: [...depths], uncertainty: depths.map(() => 10) }
      dropFeet(samples, depths.map(() => cell), 25)
      return samples.depths
    }
    expect(after([900, 800, 700, 150, 90, null, null])).toEqual([900, 800, 700, null, null, null, null])
    // open water, a longer shoal beside unknown water, and a fine survey: all kept
    for (const kept of [[900, 800, 150, 90, 700, 900, 900, 900], [900, 150, 120, 90, 100, 120, 150, 140, null]]) expect(after(kept)).toEqual(kept)
    expect(after([900, 150, 90, null], 0)).toEqual([900, 150, 90, null])
  })

  it('measures lines as PostGIS does, so stretches and bridges share their distances', async () => {
    for (const line of [BESIDE_DIKE, [[-5, 48], [-4.2, 50.1], [-1, 50.5]]]) {
      const { rows } = await pool.query<{ m: number }>('SELECT ST_Length(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)::geography) AS m', [JSON.stringify({ type: 'LineString', coordinates: line })])
      expect(distances(line).at(-1)! / rows[0]!.m).toBeCloseTo(1, 3)
    }
  })

  it('stops working out a line nobody waits for any more', async () => {
    const zigzag = Array.from({ length: 200 }, (_, i) => [5.2 + (i % 2) / 20, 52.95 + i / 1e5])
    await depths.along(zigzag.slice(0, 2))
    const stop = new AbortController()
    const found = depths.along(zigzag, stop.signal)
    setTimeout(() => stop.abort(), 60)
    await expect(found).rejects.toThrow(/abort/)
  })

  it('tiles are fetched once; missing ones are no depth, unreachable ones an error, old ones better than none', async () => {
    await depths.along(BESIDE_DIKE)
    const count = fetched.length
    await depths.along(BESIDE_DIKE)
    expect(fetched).toHaveLength(count)

    expect(stretches(await reader().along([[30, 10], [30.01, 10]]), 1.9)).toMatchObject({ stretches: [], noDepth: expect.closeTo(1096, -1) })
    const offline = reader(async () => Promise.reject(new Error('offline')))
    await expect(offline.along([[4, 54], [4.01, 54]])).rejects.toThrow('offline')
    await pool.query("UPDATE seascape_tiles SET fetched_at = now() - interval '200 days'")
    expect(brief(await offline.along(BESIDE_DIKE))).toEqual([])
  })
})

describe('land along a line (0.33)', () => {
  it('a dike is found each time it is crossed; tiles without data and unreadable ones say nothing', () => {
    const at = (x: number, y: number) => ({ x, y, data: readFileSync(new URL(`./fixtures/seamap/14/${x}/${y}.pbf`, import.meta.url)) as Uint8Array | null })
    const tiles = [at(8434, 5331), at(8434, 5332), at(8435, 5331), at(8435, 5332)]
    const line = [[5.345, 53.085], [5.35, 53.07]]
    expect(landAlong(line, tiles)).toHaveLength(1)
    expect(landAlong(line, tiles.map((t) => ({ ...t, data: null })))).toEqual([])
    expect(landAlong(line, tiles.map((t) => ({ ...t, data: new Uint8Array([1, 2, 3]) })))).toEqual([])
    // there and back over the dike: two crossings, in order
    const back = landAlong([...line, [5.345, 53.085]], tiles)
    expect(back).toHaveLength(2)
    expect(back[0]!.to).toBeLessThan(back[1]!.from)
    expect(back[0]!.line).toHaveLength(2)
  })
})

describe('depths and rocks on a route\'s page', () => {
  const LIST = '/api/v1/boats/{boatId}/routes'
  const ONE = '/api/v1/boats/{boatId}/routes/{routeId}'
  const CHECK = '/api/v1/boats/{boatId}/routes/drawn/way'
  let pool: Pool
  let url: string
  let close: () => Promise<void>
  let cookie: string
  let boatId: string
  let depths: Depths
  let seamapTiles: SeamapTiles

  const req = (template: string, opts: Parameters<typeof call>[2] = {}) => call(url, template, { cookie, ...opts, params: { boatId, ...opts.params } })
  const importRoute = async (points: number[][]) => {
    const body = `<gpx version="1.1" creator="x"><rte>${points.map(([lon, lat]) => `<rtept lat="${lat}" lon="${lon}"/>`).join('')}</rte></gpx>`
    return ((await req(LIST, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } })).body as any).routes[0].route.id as string
  }
  const way = async (routeId: string) => ((await req(ONE, { params: { routeId } })).body as any).onTheWay
  const setDraft = (draft: number | null) => pool.query('UPDATE boats SET details = $2 WHERE id = $1', [boatId, JSON.stringify(draft === null ? {} : { draft })])
  const failing = () => new Depths(new SeascapeTiles({ pool, depths: async () => Promise.reject(new Error('offline')), coverage: async () => null }))

  beforeAll(async () => {
    pool = await testPool()
    depths = new Depths(SeascapeTiles.from(pool, SEASCAPE))
    seamapTiles = new SeamapTiles({ pool, source: tileSource(SEAMAP) })
    const server = await startServer(pool, {}, false, undefined, { depths, seamapTiles })
    url = server.url
    close = () => server.app.close()
  })
  afterAll(async () => {
    await close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, 'urn:mrn:signalk:uuid:eeeeeeee-0000-0000-0000-000000000033', 'Blue Haven')).id
    cookie = await login(url, pool)
  })

  it('pending after saving, then against the draft as it is now, on the page and in the list', async () => {
    await setDraft(1.9)
    const routeId = await importRoute(WADDEN)
    expect((await way(routeId)).depths).toEqual({ status: 'pending', stretches: [], noDepth: 0, tooShallow: 0 })
    const changed: string[][] = []
    const worker = new BackgroundWorker({ pool, log: { info() {}, warn() {}, error() {}, debug() {} } as never, depths, onRoutesChecked: (b) => changed.push(b) })
    await worker.runOnce()
    await worker.idle()
    expect(changed).toEqual([[boatId]])

    const found = (await way(routeId)).depths
    expect(found).toMatchObject({ status: 'ready', stretches: [{ kind: 'shallow', depth: expect.any(Number), position: expect.any(Object) }] })
    expect(found.tooShallow).toBe(Math.round(found.stretches[0].length))
    expect(found.stretches[0].line.length).toBeGreaterThanOrEqual(2)
    expect(((await req(LIST)).body as any).routes[0].tooShallow).toBe(found.tooShallow)

    // a dinghy over the flats at the lowest tide: still dry; no draft: nothing to compare with
    await setDraft(null)
    expect((await way(routeId)).depths).toMatchObject({ status: 'no_draft', stretches: [], tooShallow: 0 })
    expect(((await req(LIST)).body as any).routes[0].tooShallow).toBe(0)
  })

  it('a longest length: refused when drawn; one stored before is done at once, without fetching a tile', async () => {
    await setDraft(1.9)
    const zigzag = Array.from({ length: 2000 }, (_, i) => [i % 2, 54])
    expect((await req('/api/v1/boats/{boatId}/routes/drawn', { method: 'POST', body: { coordinates: zigzag } })).status).toBe(422)
    const routeId = await importRoute(WADDEN)
    await pool.query('UPDATE planned_routes SET geom = ST_GeomFromGeoJSON($2)::geography, geom_hash = md5($2) WHERE id = $1', [
      routeId,
      JSON.stringify({ type: 'LineString', coordinates: zigzag }),
    ])
    expect(await checkPendingDepths(pool, failing())).toEqual([boatId])
    expect(await checkPendingRoutes(pool, new SeamapTiles({ pool, source: async () => Promise.reject(new Error('offline')) }))).toEqual([boatId])
    expect((await way(routeId)).depths).toMatchObject({ status: 'ready', stretches: [] })
  })

  it('a changed line is worked out again; until then the old depths are not shown', async () => {
    await setDraft(1.9)
    const routeId = await importRoute(WADDEN)
    await checkPendingDepths(pool, depths)
    expect(await checkPendingDepths(pool, depths)).toEqual([])
    const { updatedAt } = (await req(ONE, { params: { routeId } })).body as any
    const res = await req('/api/v1/boats/{boatId}/routes/{routeId}/line', { method: 'PUT', params: { routeId }, body: { coordinates: BESIDE_DIKE, updatedAt } })
    expect(res.status).toBe(200)
    expect((await way(routeId)).depths.status).toBe('pending')
    expect(((await req(LIST)).body as any).routes[0].tooShallow).toBe(0)
    expect(await checkPendingDepths(pool, depths)).toEqual([boatId])
    expect((await way(routeId)).depths).toMatchObject({ status: 'ready', stretches: [], tooShallow: 0 })
  })

  it('depths out of reach do not hold up the bridges, nor bridges the depths', async () => {
    await setDraft(1.9)
    const routeId = await importRoute(KORNWERDERZAND)
    const log = { info() {}, warn() {}, error() {}, debug() {} } as never
    const run = async (opts: object) => {
      const worker = new BackgroundWorker({ pool, log, ...opts })
      await worker.runOnce()
      await worker.idle()
    }
    await run({ seamap: seamapTiles, depths: failing() })
    expect(await way(routeId)).toMatchObject({ status: 'ready', bridges: [{}], depths: { status: 'pending' } })
    await pool.query('UPDATE planned_routes SET features_checked_at = NULL')
    await pool.query('TRUNCATE seamap_tiles')
    await run({ seamap: new SeamapTiles({ pool, source: async () => Promise.reject(new Error('offline')) }), depths })
    expect(await way(routeId)).toMatchObject({ status: 'pending', depths: { status: 'ready' } })
  })

  it('rocks near the route: those close together as one, the deep ones left out for the boat\'s draft', async () => {
    await setDraft(1.9)
    const routeId = await importRoute(KIEL)
    await checkPendingRoutes(pool, seamapTiles)
    const rocks = (await way(routeId)).rocks
    expect(rocks.length).toBeGreaterThan(0)
    for (const r of rocks) {
      expect(r.off).toBeLessThanOrEqual(100)
      expect(r.types).toEqual(['rock'])
      expect(r.depth === null || r.depth < 3.9).toBe(true)
    }
    const count = (list: any[]) => list.reduce((n, r) => n + r.count, 0)
    await setDraft(null)
    const all = count((await way(routeId)).rocks)
    expect(all).toBe((await pool.query("SELECT count(*)::int AS n FROM route_features WHERE kind = 'rock'")).rows[0].n)
    await setDraft(0.2)
    expect(count((await way(routeId)).rocks)).toBeLessThan(all)
    // an obstruction says nothing to a skipper: only on the map (owner, 2026-12-26)
    await setDraft(null)
    await pool.query(`UPDATE route_features SET details = details || '{"type": "obstruction"}' WHERE id = $1`, [rocks[0].id])
    const without = (await way(routeId)).rocks
    expect(count(without)).toBe(all - 1)
    expect(without.flatMap((r: any) => r.types)).not.toContain('obstruction')
    // a rock is no bridge: it cannot be renamed or removed
    const res = await req('/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}', { method: 'PATCH', params: { routeId, featureId: rocks[0].id }, body: { hidden: true } })
    expect(res.status).toBe(422)
  })

  it('a line being drawn: its depths and rocks at once; tiles out of reach leave the bridges', async () => {
    await setDraft(1.9)
    const check = async (at: string, coordinates: number[][]) => (await call(at, CHECK, { cookie, method: 'POST', body: { coordinates }, params: { boatId } })).body as any
    // over the flats, for 1.9 m too shallow even at high water; for a dinghy the tide solves it
    const flats = (await check(url, WADDEN)).depths
    expect(flats).toMatchObject({ status: 'ready', stretches: [{ kind: 'shallow', highWater: true }, { kind: 'shallow', highWater: true }] })
    expect(flats.tooShallow).toBeGreaterThan(1852)
    await setDraft(0.4)
    expect((await check(url, WADDEN)).depths).toMatchObject({ tooShallow: 0, tide: expect.any(Number), stretches: expect.arrayContaining([expect.objectContaining({ kind: 'tide' })]) })
    await setDraft(1.9)
    expect((await check(url, BESIDE_DIKE)).depths).toMatchObject({ status: 'ready', stretches: [] })
    expect((await check(url, KIEL)).rocks.length).toBeGreaterThan(0)
    expect((await pool.query('SELECT 1 FROM route_depths')).rowCount).toBe(0)

    await pool.query('TRUNCATE seascape_tiles')
    const server = await startServer(pool, {}, false, undefined, { depths: failing(), seamapTiles })
    try {
      expect(await check(server.url, KORNWERDERZAND)).toMatchObject({ status: 'ready', bridges: [{}], depths: { status: 'failed', stretches: [] } })
    } finally {
      await server.app.close()
    }
  })

  it('a route over land: found with its bridges, without a draft, on its page, in the list and while drawn', async () => {
    // across the Afsluitdijk beside the locks, and through them
    const OVER = [[5.345, 53.085], [5.35, 53.07]]
    const over = await importRoute(OVER)
    const past = await importRoute([[5.331, 53.084], [5.333, 53.079], [5.3358, 53.0721]])
    await checkPendingRoutes(pool, seamapTiles)
    const { land } = await way(over)
    expect(land).toEqual([{ id: expect.any(String), distance: expect.any(Number), length: expect.any(Number), position: expect.any(Object), line: expect.any(Array) }])
    expect(land[0].length).toBeGreaterThan(100)
    expect(land[0].length).toBeLessThan(250)
    expect(land[0].position.latitude).toBeCloseTo(53.0767, 3)
    expect((await way(past)).land).toEqual([])
    const list = ((await req(LIST)).body as any).routes
    expect(list.map((r: any) => [r.id, r.crossesLand]).sort()).toEqual([[over, Math.round(land[0].length)], [past, 0]].sort())
    const drawn = (await req(CHECK, { method: 'POST', body: { coordinates: OVER } })).body as any
    expect(drawn.land).toMatchObject([{ distance: land[0].distance, length: land[0].length }])
  })

  it('a route over a breakwater: on its page, in the list and while drawn', async () => {
    // the one south of the Houtribsluizen, way 230945690
    const OVER = [[5.4313, 52.5232], [5.4324, 52.5232]]
    const over = await importRoute(OVER)
    await checkPendingRoutes(pool, seamapTiles)
    const { breakwaters } = await way(over)
    expect(breakwaters).toEqual([{ id: expect.any(String), name: null, distance: expect.any(Number), position: { latitude: expect.closeTo(52.5232, 4), longitude: expect.closeTo(5.43183, 4) } }])
    expect(((await req(LIST)).body as any).routes[0].crossesBreakwaters).toBe(1)
    expect(((await req(CHECK, { method: 'POST', body: { coordinates: OVER } })).body as any).breakwaters).toHaveLength(1)
  })

  it('each switch for itself: depths without bridges and rocks, bridges without depths', async () => {
    await setDraft(1.9)
    const routeId = await importRoute(WADDEN)
    await checkPendingDepths(pool, depths)
    const only = await startServer(pool, { seamapEnabled: false }, false, undefined, { depths })
    try {
      const route = (await call(only.url, ONE, { cookie, params: { boatId, routeId } })).body as any
      expect(route.onTheWay).toMatchObject({ status: 'off', bridges: [], depths: { status: 'ready', stretches: [{}] } })
      expect(route.onTheWay).not.toHaveProperty('rocks')
      const list = ((await call(only.url, LIST, { cookie, params: { boatId } })).body as any).routes[0]
      expect(list.tooShallow).toBeGreaterThan(0)
      expect(list).not.toHaveProperty('tooLow')
      expect(list).not.toHaveProperty('crossesLand')
      const drawn = (await call(only.url, CHECK, { cookie, method: 'POST', body: { coordinates: WADDEN }, params: { boatId } })).body as any
      expect(drawn).toMatchObject({ status: 'off', depths: { status: 'ready' } })
    } finally {
      await only.app.close()
    }
    const without = await startServer(pool, {}, false, undefined, { seamapTiles })
    try {
      const route = (await call(without.url, ONE, { cookie, params: { boatId, routeId } })).body as any
      expect(route.onTheWay).not.toHaveProperty('depths')
      expect(route.onTheWay.rocks).toBeUndefined() // pending
    } finally {
      await without.app.close()
    }
  })

  it('another user\'s boat: unknown', async () => {
    const routeId = await importRoute(WADDEN)
    expect((await call(url, ONE, { cookie, params: { boatId: '999999', routeId } })).status).toBe(404)
  })
})
