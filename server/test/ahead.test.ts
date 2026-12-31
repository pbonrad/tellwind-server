import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import type { TileSource } from '../src/geo/tiles.ts'
import { upsertBoat } from '../src/keys.ts'
import { RoutingTiles, tilesAhead } from '../src/routing/ahead.ts'
import { areaAround } from '../src/routing/grid.ts'
import { SeamapTiles } from '../src/seamap/tiles.ts'
import { SeascapeTiles } from '../src/seascape/tiles.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'

/** Tiles for suggested routes before anybody asks (owner, 2026-12-31). */
const ENKHUIZEN: [number, number] = [5.3, 52.7]
const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

let pool: Pool
let boatId: string
let asked: string[]
let broken: boolean
const source = (name: string): TileSource => async (z, x, y) => {
  if (broken) throw new Error(`${name} tiles: HTTP 503`)
  asked.push(`${name}/${z}/${x}/${y}`)
  return new Uint8Array([1])
}
const ahead = () =>
  new RoutingTiles({ pool, seascape: new SeascapeTiles({ pool, depths: source('depths'), coverage: source('coverage') }), seamap: new SeamapTiles({ pool, source: source('seamap') }) })
const home = (place: [number, number] | null) => pool.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography WHERE id = $1', [boatId, place?.[0] ?? null, place?.[1] ?? null])

beforeAll(async () => {
  pool = await testPool()
})
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, 'urn:mrn:imo:mmsi:244000001', 'Blue Haven')).id
  asked = []
  broken = false
})

describe('tiles for suggested routes, ahead of them', () => {
  it('has all a search from home needs, within 40 nm', () => {
    const { area } = tilesAhead([ENKHUIZEN], [])
    const have = new Set(area.map((t) => `${t.x}/${t.y}`))
    const box = areaAround(ENKHUIZEN, [5.3, 52.7 + 39 / 60])!
    for (let x = 0; x < box.columns; x++) for (let y = 0; y < box.rows; y++) expect(have.has(`${box.x + x}/${box.y + y}`)).toBe(true)
  })

  it('of a route the whole area between its ends, of a long one the water along it; never more than the most, homes first', () => {
    const [from, to]: [number, number][] = [[10.2, 54.4], [10.7, 54.85]]
    const box = areaAround(from!, to!)!
    expect(tilesAhead([], [[from!, to!]]).area).toHaveLength(box.columns * box.rows)
    const long = tilesAhead([], [[[1, 51], [1, 58]]])
    expect(long.area.length).toBeGreaterThan(100)
    expect(long.area.length).toBeLessThan(1000)
    const few = tilesAhead([ENKHUIZEN], [[from!, to!]], { area: 10, marks: 20 })
    expect([few.area.length, few.marks.length]).toEqual([10, 20])
    expect(few.area).toEqual(tilesAhead([ENKHUIZEN], []).area.slice(0, 10))
  })

  it('nothing without a home harbour or route; once with one; again only what has become old', async () => {
    const tiles = ahead()
    const now = new Date('2026-07-01T00:00:00Z')
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000)
    expect(await tiles.load(now)).toBe(0)
    await home(ENKHUIZEN)
    const first = await tiles.load(now)
    const { area, marks } = tilesAhead([ENKHUIZEN], [])
    expect(first).toBe(asked.length)
    expect(new Set(asked).size).toBe(asked.length)
    expect(asked.filter((a) => a.startsWith('seamap/14/'))).toHaveLength(marks.length)
    for (const kind of ['seamap', 'depths']) expect(asked.filter((a) => a.startsWith(`${kind}/11/`))).toHaveLength(area.length)
    expect(await tiles.load(now)).toBe(0)
    // the server started anew
    expect(await ahead().load(later(2))).toBe(0)
    // after 30 days the marks, not yet the depths
    asked = []
    await tiles.load(later(31))
    expect(asked).toHaveLength(area.length + marks.length)
    expect(asked.every((a) => a.startsWith('seamap/'))).toBe(true)
  }, 60_000)

  it('out of reach: goes on later with what is missing, and ends with the worker', async () => {
    await home(ENKHUIZEN)
    broken = true
    await expect(ahead().load()).rejects.toThrow('HTTP 503')
    broken = false
    const worker = new BackgroundWorker({ pool, log: quiet, ahead: ahead() })
    await worker.runOnce()
    const began = Date.now()
    while (!asked.length && Date.now() - began < 5000) await new Promise((resolve) => setTimeout(resolve, 5))
    await worker.stop()
    const part = asked.length
    expect(part).toBeGreaterThan(0)
    expect(part).toBeLessThan(tilesAhead([ENKHUIZEN], []).marks.length)
    const before = new Set(asked)
    asked = []
    await ahead().load()
    expect(asked.some((a) => before.has(a))).toBe(false)
  }, 60_000)
})
