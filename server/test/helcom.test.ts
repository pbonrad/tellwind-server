import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { upsertBoat } from '../src/keys.ts'
import type { Pool } from '../src/db.ts'
import { BalticRoutes, officialRoutes, parseHelcom } from '../src/seamap/helcom.ts'
import { shipRoutes } from '../src/seamap/ship-routes.ts'
import { resetData, testPool } from './helpers/db.ts'

const NOW = new Date('2026-12-30T12:00:00Z')
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000)

/** As HELCOM answers, with invented squares: `named` first, then enough others. */
const answer = (...named: [name: string | null, zone: string][]) => ({
  type: 'FeatureCollection',
  features: [...named, ...Array.from({ length: 100 }, (): [string, string] => ['Off Somewhere', 'Precautionary area'])].map(([Name, ZoneType], i) => ({
    type: 'Feature',
    properties: { Name, ZoneType },
    geometry: { type: 'Polygon', coordinates: [[[12 + i / 100, 55], [12.01 + i / 100, 55], [12.01 + i / 100, 55.1], [12 + i / 100, 55]]] },
  })),
})

describe('what HELCOM answers', () => {
  it('becomes schemes by name, two-way and recommended routes, and deep-water routes', () => {
    const { areas, deep, edges, zones } = parseHelcom(answer(['Off Falsterbo Part 2', 'Traffic lane'], ['In the Sound Part', 'Traffic separation zone'], ['Noraa Kvarken', 'Traffic lane '], [' ', 'Traffic lane'], ['Salvorev', 'Two-way route'], ['Recommended track between GD and NP buoys', 'Recommended route'], ['North-east of Gedser', 'Deep-water route'], ['Off Gotland Island', 'Deep-water route'], ['South Åland Sea', 'Deep-water route'], [' ', 'Deep-water route']))
    expect(areas.map((a) => [a.type, a.name])).toEqual([['scheme', 'Off Falsterborev'], ['scheme', 'In the Sound'], ['scheme', 'Norra Kvarken'], ['scheme', null], ['shipping', 'Salvorev'], ['shipping', 'between GD and NP buoys']])
    expect(deep.map((d) => d.name)).toEqual(['north-east of Gedser', 'off Gotland', 'South Åland Sea', null])
    expect([edges, zones]).toEqual([[], []])
  })

  it('may have an area without a shape', () => {
    const some = answer(['Off Falsterbo Part 1', 'Traffic lane'], ['Off Falsterbo Part 2', 'Traffic lane'])
    some.features[0]!.geometry.coordinates = []
    expect(parseHelcom(some).areas).toHaveLength(1)
  })

  it('is refused when it is not what it was', () => {
    expect(() => parseHelcom({ error: { code: 500 } })).toThrow('HELCOM')
    expect(() => parseHelcom({ features: answer(['A', 'Traffic lane']).features.slice(0, 9) })).toThrow('HELCOM')
    expect(() => parseHelcom(answer())).toThrow('no lanes')
    const broken = answer(['A', 'Traffic lane'])
    broken.features[0]!.geometry.coordinates = [[[12, 55]]]
    expect(() => parseHelcom(broken)).toThrow('shape')
  })
})

describe('the Baltic routes', () => {
  let pool: Pool
  beforeAll(async () => {
    pool = await testPool()
  })
  beforeEach(async () => {
    await resetData(pool)
  })
  afterAll(async () => {
    await pool.end()
  })

  const route = async (lon: number) => {
    const boat = await upsertBoat(pool, 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d')
    await pool.query(
      `INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, source, geom_hash, features_checked_at)
       SELECT $1, g, 2, 1000, ST_StartPoint(g::geometry), ST_EndPoint(g::geometry), 'file', md5($2), now() FROM (SELECT ST_GeogFromText($2) AS g) x`,
      [boat.id, `LINESTRING(${lon} 55, ${lon + 0.05} 55)`],
    )
  }
  const checked = async () => (await pool.query('SELECT 1 FROM planned_routes WHERE features_checked_at IS NOT NULL')).rowCount

  it('are fetched only once a planned route lies there, twice a year, and the routes looked at again when they changed', async () => {
    let asked = 0
    let body: unknown = answer(['Adlergrund', 'Traffic lane'])
    const baltic = new BalticRoutes(pool, async () => (asked++, body))
    await route(5)
    await baltic.refresh(NOW)
    expect(asked).toBe(0)
    await route(12.5)
    await baltic.refresh(NOW)
    expect([asked, await checked()]).toEqual([1, 1])
    await pool.query('UPDATE planned_routes SET features_checked_at = now()')
    await baltic.refresh(later(100))
    expect(asked).toBe(1)
    // the same again: nothing to look at
    await baltic.refresh(later(181))
    expect([asked, await checked()]).toEqual([2, 2])
    // nonsense: what is there stays
    body = {}
    await expect(baltic.refresh(later(400))).rejects.toThrow('HELCOM')
    expect((await officialRoutes(pool, [[12, 55], [13, 55]])).areas.at(-1)?.name).toBe('Adlergrund')
    body = answer(['Off Rügen', 'Traffic lane'])
    await baltic.refresh(later(400))
    expect(await checked()).toBe(1)
  })

  it('go with those in the image for a line in the Baltic only', async () => {
    expect(await officialRoutes(pool, [[12, 55], [13, 55]])).toBe(shipRoutes())
    await route(12.5)
    await new BalticRoutes(pool, async () => answer(['Adlergrund', 'Traffic lane'], [null, 'Deep-water route'])).refresh(NOW)
    const bundled = shipRoutes()
    const both = await officialRoutes(pool, [[4, 53], [13, 55]])
    expect([both.areas.length, both.deep.length]).toEqual([bundled.areas.length + 1, bundled.deep.length + 1])
    expect(await officialRoutes(pool, [[4, 53], [5, 53]])).toBe(bundled)
  })
})
