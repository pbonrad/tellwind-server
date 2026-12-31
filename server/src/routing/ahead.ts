import type { Pool } from '../db.ts'
import { tilesAlong, type TileId } from '../geo/tiles.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import { SEAMAP_ZOOM, type SeamapTiles } from '../seamap/tiles.ts'
import { DEPTH_ZOOM, type SeascapeTiles } from '../seascape/tiles.ts'
import { areaAround, MARGIN_M } from './grid.ts'

/**
 * The tiles suggested routes are likely to need, fetched before anybody asks (owner, 2026-12-31): the first search in an area waited
 * 20 s and more for them. Not with the image, which would grow, nor at the first start, when nobody has said where the boat
 * sails: in the background, once a home harbour is set or a route saved, and again when they are old.
 */
const NM = 1852
export const AHEAD = {
  /** Each way from a home harbour: what the search itself is made of (zoom 11). */
  home: 50 * NM,
  /** Each way from a home harbour: the marks, rocks and land read along every line it tries (zoom 14, 64 tiles for one of the others). */
  marks: 20 * NM,
  /** To both sides of a saved route: the same. A search reads up to 1000 m from its lines. */
  beside: 1500,
  /** At most so many tiles of each kind; home harbours first, then the routes changed last. */
  most: { area: 2000, marks: 12_000 },
  /** So often it looks for tiles that have become old. */
  everyMs: 86_400_000,
}

type Place = [number, number]

/** What to fetch, the most wanted first: around homes, then for each route its whole search area and its line. */
export function tilesAhead(homes: Place[], routes: Place[][], most = AHEAD.most): { area: TileId[]; marks: TileId[] } {
  const [area, marks] = [new Map<string, TileId>(), new Map<string, TileId>()]
  const add = (to: Map<string, TileId>, tiles: TileId[], limit: number) => {
    for (const t of tiles) if (to.size < limit) to.set(`${t.x}/${t.y}`, t)
  }
  for (const home of homes) {
    add(area, tilesAlong([home], AHEAD.home, DEPTH_ZOOM), most.area)
    add(marks, tilesAlong([home], AHEAD.marks, SEAMAP_ZOOM), most.marks)
  }
  for (const line of routes) {
    if (area.size >= most.area && marks.size >= most.marks) break
    const box = areaAround(line[0]!, line.at(-1)!)
    // too long for one search: its parts lie along the line
    add(area, box ? Array.from({ length: box.columns * box.rows }, (_, i) => ({ x: box.x + (i % box.columns), y: box.y + Math.floor(i / box.columns) })) : tilesAlong(line, MARGIN_M, DEPTH_ZOOM), most.area)
    add(marks, tilesAlong(line, AHEAD.beside, SEAMAP_ZOOM), most.marks)
  }
  return { area: [...area.values()], marks: [...marks.values()] }
}

export class RoutingTiles {
  readonly #opts: { pool: Pool; seascape: SeascapeTiles; seamap?: SeamapTiles | undefined }
  /** What the last complete round was for, and when. */
  #done = { for: '', at: 0 }

  constructor(opts: { pool: Pool; seascape: SeascapeTiles; seamap?: SeamapTiles | undefined }) {
    this.#opts = opts
  }

  /** Fetches what is missing or old; how many tiles, 0 when nothing changed since the last time today. Throws when they are out of reach: those fetched are kept. */
  async load(now = new Date(), signal?: AbortSignal): Promise<number> {
    const { pool, seascape, seamap } = this.#opts
    const { rows } = await pool.query<{ homes: string | null; routes: string | null }>(
      `SELECT (SELECT string_agg(ST_AsText(home_position), ';' ORDER BY id) FROM boats WHERE home_position IS NOT NULL) AS homes,
              (SELECT string_agg(id || ' ' || geom_hash, ';' ORDER BY id) FROM planned_routes) AS routes`,
    )
    const wanted = JSON.stringify(rows[0])
    if (wanted === this.#done.for && now.getTime() - this.#done.at < AHEAD.everyMs) return 0
    const homes = await pool.query<{ place: Place }>('SELECT ARRAY[ST_X(home_position::geometry), ST_Y(home_position::geometry)] AS place FROM boats WHERE home_position IS NOT NULL ORDER BY id')
    const routes = await pool.query<{ line: Place[] }>(`SELECT ST_AsGeoJSON(geom)::jsonb->'coordinates' AS line FROM planned_routes ORDER BY updated_at DESC, id DESC LIMIT 200`)
    const { area, marks } = tilesAhead(homes.rows.map((r) => r.place), routes.rows.map((r) => r.line))
    let fetched = await seascape.load(area, now, signal)
    if (seamap) {
      fetched += await seamap.load(area, WATERWAYS_ZOOM, now, signal)
      fetched += await seamap.load(marks, SEAMAP_ZOOM, now, signal)
    }
    this.#done = { for: wanted, at: now.getTime() }
    return fetched
  }
}
