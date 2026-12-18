import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import type { Pool } from '../db.ts'
import { bordersAlong } from '../geo/countries.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { SEAMAP_ZOOM, tilesAlong, type SeamapTiles, type TileId } from './tiles.ts'

/**
 * Bridges and locks along a planned route (release 0.22) and a track (0.23), from Open Waters Seamap tiles (OpenStreetMap data):
 *
 * - bridges: `seamark` features with `seamark:type=bridge` (points or lines; one point per span on large bridges),
 *   with clearance (closed / open), width, category, VHF channel, opening hours and a note where mapped
 * - locks: `water=lock` polygons (one per chamber; a named lock complex has several)
 * - harbours: `seamark` features with `seamark:type=harbour` (a polygon and a point each), only at the route's start
 *   and end (owner's decision 2026-12-18: name and kind, not the harbours passed): see `harboursAtEnds`
 *
 * - borders (0.23): where the line enters another country, from the bundled country map (geo/countries.ts)
 *
 * A bridge belongs to the route when it lies within `NEAR_M` of the line: towns have a bridge every 100–200 m, so
 * anything wider would count the bridges of the canal next door. Locks are few and their chambers large: `LOCK_NEAR_M`. Spans of one bridge (same name, or the same unnamed
 * kind of bridge close together) and the chambers of one lock become one entry, at the member nearest the line.
 * Not for navigation: OpenStreetMap may miss a bridge or have an old clearance; the web app says so.
 */
export const NEAR_M = 60
export const LOCK_NEAR_M = 100
/** Tiles are fetched this far around the line (a feature's nearest point may lie in the next tile). */
const TILE_BUFFER_M = 150
/** Spans of one named bridge lie within this distance of each other; unnamed ones within `SAME_UNNAMED_M`. */
const SAME_NAMED_M = 300
const SAME_UNNAMED_M = 60
/** Chambers and basins of one lock complex. */
const SAME_LOCK_M = 250
/** A route end belongs to the harbour it lies in, else to the nearest one within this distance. */
export const HARBOUR_NEAR_M = 300

export interface BridgeDetails {
  /** OpenStreetMap's `seamark:bridge:category`: fixed, opening, bascule, swing, lifting … */
  category: string | null
  /** true: it opens (moving bridge); false: fixed; null: not known. */
  opens: boolean | null
  /** Vertical clearance closed (a fixed bridge's clearance), m. */
  clearance: number | null
  /** Vertical clearance when open (lifting bridges), m. */
  clearanceOpen: number | null
  width: number | null
  vhf: string | null
  openingHours: string | null
  /** `seamark:information`, e.g. "no operation when windforce ≥ 7 Beaufort". */
  note: string | null
  /** The OpenStreetMap object's type (a point in the tile is a node, a line a way), for a link to it. */
  osmType: 'node' | 'way' | null
}

export interface HarbourDetails {
  /** OpenStreetMap's `seamark:harbour:category`: marina, fishing, ferry … */
  category: string | null
  /** Which end of the route it is at. */
  end: 'start' | 'end'
  osmType: 'node' | 'way' | null
}

export interface Candidate {
  kind: 'bridge' | 'lock' | 'harbour'
  osmId: number | null
  name: string | null
  details: BridgeDetails | Omit<HarbourDetails, 'end'> | Record<string, never>
  geometry: object
}

/** A harbour at one end of the route. */
export interface HarbourAtEnd {
  osmId: number | null
  name: string | null
  details: HarbourDetails
  along: number
  position: { latitude: number; longitude: number }
}

/** A candidate near the route: how far off the line, where along it, and its point nearest to the line. */
export interface Found extends Candidate {
  off: number
  along: number
  position: { latitude: number; longitude: number }
}

const OPENING = new Set(['opening', 'bascule', 'swing', 'lifting', 'rolling', 'draw', 'transporter', 'tilt', 'retractable', 'pontoon', 'floating', 'moveable', 'movable'])

type Props = Record<string, string | number | boolean>

const text = (v: unknown): string | null => {
  if (v === undefined || v === null) return null
  const s = String(v).trim()
  return s ? s.slice(0, 200) : null
}

/** "5.15", ".89", "7,1", "5.15 m" → metres; nonsense → null. */
export function metres(v: unknown): number | null {
  const s = text(v)
  if (!s) return null
  const n = Number(s.replace(',', '.').replace(/\s*m$/i, ''))
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null
}

export function bridgeDetails(p: Props): BridgeDetails {
  const category = text(p['seamark:bridge:category'] ?? p.category)?.toLowerCase().split(';')[0] ?? null
  const closed = metres(p['seamark:bridge:clearance_height_closed'])
  const fixed = metres(p['seamark:bridge:clearance_height'])
  const open = metres(p['seamark:bridge:clearance_height_open'])
  // a mapped closed / open clearance means a moving bridge; a plain clearance a fixed one
  const opens = category && OPENING.has(category) ? true : category === 'fixed' ? false : closed !== null || open !== null ? true : fixed !== null ? false : null
  const hours = Object.keys(p).find((k) => /opening_hours/.test(k))
  return {
    category,
    opens,
    clearance: closed ?? fixed,
    clearanceOpen: open,
    width: metres(p['seamark:bridge:clearance_width']),
    vhf: text(p.vhf ?? p['seamark:bridge:vhf'] ?? p['seamark:communication:channel']),
    openingHours: hours ? text(p[hours]) : null,
    note: text(p['seamark:information'] ?? p['seamark:bridge:information']),
    osmType: null,
  }
}

/** The bridges and locks in one tile; a tile that cannot be read gives none. */
export function decodeTile(data: Uint8Array, x: number, y: number, z = SEAMAP_ZOOM): Candidate[] {
  let tile: VectorTile
  try {
    tile = new VectorTile(new PbfReader(data))
  } catch {
    return []
  }
  const out: Candidate[] = []
  const seamark = tile.layers.seamark
  for (let i = 0; seamark && i < seamark.length; i++) {
    const f = seamark.feature(i)
    const p = f.properties as Props
    const type = p['seamark:type'] ?? p.type
    const osm = Number(p.osm_id)
    if (type === 'harbour') {
      out.push({
        kind: 'harbour',
        osmId: Number.isSafeInteger(osm) && osm > 0 ? osm : null,
        name: text(p.name ?? p['seamark:name']),
        details: { category: text(p['seamark:harbour:category'] ?? p.category)?.toLowerCase().split(';')[0] ?? null, osmType: f.type === 1 ? 'node' : 'way' },
        geometry: f.toGeoJSON(x, y, z).geometry,
      })
      continue
    }
    if (type !== 'bridge') continue
    out.push({
      kind: 'bridge',
      osmId: Number.isSafeInteger(osm) && osm > 0 ? osm : null,
      name: text(p.name ?? p['seamark:name']),
      details: { ...bridgeDetails(p), osmType: f.type === 1 ? 'node' : 'way' },
      geometry: f.toGeoJSON(x, y, z).geometry,
    })
  }
  const water = tile.layers.water
  for (let i = 0; water && i < water.length; i++) {
    const f = water.feature(i)
    const p = f.properties as Props
    if (p.water !== 'lock') continue
    out.push({ kind: 'lock', osmId: null, name: text(p.name), details: {}, geometry: f.toGeoJSON(x, y, z).geometry })
  }
  return out
}

/** Metres between two positions (good enough at these distances). */
function apart(a: Found['position'], b: Found['position']): number {
  const dy = (a.latitude - b.latitude) * 111_320
  const dx = (a.longitude - b.longitude) * 111_320 * Math.cos((((a.latitude + b.latitude) / 2) * Math.PI) / 180)
  return Math.hypot(dx, dy)
}

/** Gathers the members of one bridge or lock: the one nearest to the line, with gaps filled from the others. */
function merge(group: Found[]): Found {
  const [best, ...rest] = [...group].sort((a, b) => a.off - b.off)
  const out = { ...best!, details: { ...best!.details } }
  out.name ??= rest.find((r) => r.name)?.name ?? null
  if (out.kind === 'bridge') {
    const d = out.details as BridgeDetails
    for (const k of Object.keys(d) as Array<keyof BridgeDetails>) {
      if (d[k] === null) (d as unknown as Record<string, unknown>)[k] = rest.map((r) => (r.details as BridgeDetails)[k]).find((v) => v !== null) ?? null
    }
  }
  return out
}

/**
 * One entry per bridge and lock, in route order. The same OpenStreetMap object (cut by tile edges) once; spans of one
 * bridge and chambers of one lock together.
 */
export function groupFound(found: Found[]): Found[] {
  const byOsm = new Map<string, Found>()
  for (const f of found) {
    const key = f.osmId !== null ? `osm:${f.kind}:${f.osmId}` : `${f.kind}:${byOsm.size}`
    const known = byOsm.get(key)
    if (!known || f.off < known.off) byOsm.set(key, f)
  }
  const groups: Found[][] = []
  for (const f of [...byOsm.values()].sort((a, b) => a.along - b.along)) {
    const group = groups.find((g) =>
      g.some((m) => {
        if (m.kind !== f.kind) return false
        if (f.kind === 'lock') return apart(m.position, f.position) <= SAME_LOCK_M
        if (m.name !== f.name) return false
        if (f.name) return apart(m.position, f.position) <= SAME_NAMED_M
        return (m.details as BridgeDetails).category === (f.details as BridgeDetails).category && apart(m.position, f.position) <= SAME_UNNAMED_M
      }),
    )
    if (group) group.push(f)
    else groups.push([f])
  }
  return groups.map(merge).sort((a, b) => a.along - b.along)
}

/** A line as PostGIS reads it from GeoJSON. */
const LINE = 'ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)'
const lineJson = (line: number[][]) => JSON.stringify({ type: 'LineString', coordinates: line })

/** The bridges within `NEAR_M` and locks within `LOCK_NEAR_M` of a line, with their distance along it from the start. */
async function nearLine(pool: Pool, line: number[][], all: Candidate[]): Promise<Found[]> {
  const candidates = all.filter((c) => c.kind !== 'harbour')
  if (!candidates.length) return []
  const { rows } = await pool.query<{ i: number; off: number; along: number; lat: number; lon: number }>(
    `WITH r AS (SELECT ${LINE} AS g),
          c AS (SELECT n::int - 1 AS i, ST_SetSRID(ST_GeomFromGeoJSON(e), 4326) AS f
                  FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS a(e, n)),
          near AS (SELECT c.i, c.f, r.g, ST_Distance(c.f::geography, r.g::geography) AS off FROM c, r
                    WHERE ST_DWithin(c.f::geography, r.g::geography, $3))
     SELECT i, off, ST_Length(ST_LineSubstring(g, 0, ST_LineLocatePoint(g, ST_ClosestPoint(g, f)))::geography) AS along,
            ST_Y(ST_ClosestPoint(f, g)) AS lat, ST_X(ST_ClosestPoint(f, g)) AS lon
       FROM near`,
    [lineJson(line), JSON.stringify(candidates.map((c) => c.geometry)), Math.max(NEAR_M, LOCK_NEAR_M)],
  )
  return rows
    .map((r) => ({ ...candidates[r.i]!, off: r.off, along: r.along, position: { latitude: r.lat, longitude: r.lon } }))
    .filter((f) => f.off <= (f.kind === 'lock' ? LOCK_NEAR_M : NEAR_M))
}

const isPoint = (c: Candidate) => (c.geometry as { type?: string }).type === 'Point'

/**
 * The harbour at each end of a line (route or track): the one the end lies in, else the nearest within
 * `HARBOUR_NEAR_M`; a named one before an unnamed one. A harbour comes as a polygon and a point (and may be cut at
 * tile edges): one entry per OpenStreetMap object, placed at its point (else a point inside its polygon), so its
 * marker stays off the pin. At the start `along` is 0, at the end the line's length. A round trip has the same
 * harbour at both ends.
 */
export async function harboursAtEnds(pool: Pool, line: number[][], all: Candidate[]): Promise<HarbourAtEnd[]> {
  const candidates = all.filter((c) => c.kind === 'harbour')
  if (!candidates.length) return []
  const { rows } = await pool.query<{ e: 'start' | 'end'; along: number; i: number; off: number; lat: number; lon: number }>(
    `WITH r AS (SELECT ${LINE} AS g),
          ends AS (SELECT 'start' AS e, ST_StartPoint(g) AS p, 0::float8 AS along FROM r
                   UNION ALL SELECT 'end', ST_EndPoint(g), ST_Length(g::geography) FROM r),
          c AS (SELECT n::int - 1 AS i, ST_SetSRID(ST_GeomFromGeoJSON(e), 4326) AS f
                  FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS a(e, n))
     SELECT ends.e, ends.along, c.i, ST_Distance(c.f::geography, ends.p::geography) AS off,
            ST_Y(ST_PointOnSurface(c.f)) AS lat, ST_X(ST_PointOnSurface(c.f)) AS lon
       FROM ends, c WHERE ST_DWithin(c.f::geography, ends.p::geography, $3)`,
    [lineJson(line), JSON.stringify(candidates.map((c) => c.geometry)), HARBOUR_NEAR_M],
  )
  const out: HarbourAtEnd[] = []
  for (const end of ['start', 'end'] as const) {
    const near = rows.filter((r) => r.e === end)
    if (!near.length) continue
    const groups = new Map<string, typeof near>()
    for (const r of near) {
      const c = candidates[r.i]!
      const key = c.osmId !== null ? `osm:${c.osmId}` : `i:${r.i}`
      groups.set(key, [...(groups.get(key) ?? []), r])
    }
    const choices = [...groups.values()].map((g) => {
      const members = g.map((r) => candidates[r.i]!)
      const off = Math.min(...g.map((r) => r.off))
      const point = g.find((r) => isPoint(candidates[r.i]!)) ?? [...g].sort((a, b) => a.off - b.off)[0]!
      const first = members[0]!
      const category = members.map((m) => (m.details as Omit<HarbourDetails, 'end'>).category).find((v) => v !== null) ?? null
      const polygon = members.some((m) => !isPoint(m))
      return {
        off,
        harbour: {
          osmId: first.osmId,
          name: members.map((m) => m.name).find((n) => n !== null) ?? null,
          details: { category, end, osmType: first.osmId === null ? null : polygon ? ('way' as const) : ('node' as const) },
          along: g[0]!.along,
          position: { latitude: point.lat, longitude: point.lon },
        },
      }
    })
    // inside a harbour first, then a named one, then the nearest
    choices.sort((a, b) => Number(a.off > 1) - Number(b.off > 1) || Number(a.harbour.name === null) - Number(b.harbour.name === null) || a.off - b.off)
    out.push(choices[0]!.harbour)
  }
  return out
}

/** One row of `route_features` / `track_features`. */
interface FeatureRow {
  kind: 'bridge' | 'lock' | 'harbour' | 'border'
  osmId: number | null
  name: string | null
  lon: number
  lat: number
  along: number
  details: object
}

export interface FeatureCounts {
  bridges: number
  locks: number
  harbours: number
  borders: number
}

/** What a line passes: its bridges and locks, the harbours at its ends and the borders it crosses. Throws when tiles could not be fetched. */
async function featuresAlong(pool: Pool, tiles: SeamapTiles, line: number[][]): Promise<{ rows: FeatureRow[]; counts: FeatureCounts }> {
  const wanted = new Map<string, TileId>()
  for (const t of [...tilesAlong(line, TILE_BUFFER_M), ...tilesAlong([line[0]!], HARBOUR_NEAR_M), ...tilesAlong([line[line.length - 1]!], HARBOUR_NEAR_M)]) {
    wanted.set(`${t.x}/${t.y}`, t)
  }
  const fetched = await tiles.get([...wanted.values()])
  const candidates = fetched.flatMap((t) => (t.data ? decodeTile(t.data, t.x, t.y) : []))
  const found = groupFound(await nearLine(pool, line, candidates))
  const harbours = await harboursAtEnds(pool, line, candidates)
  const borders = bordersAlong(line)
  const rows: FeatureRow[] = [
    ...found.map((f) => ({ kind: f.kind, osmId: f.osmId, name: f.name, lon: f.position.longitude, lat: f.position.latitude, along: f.along, details: f.details })),
    ...harbours.map((h) => ({ kind: 'harbour' as const, osmId: h.osmId, name: h.name, lon: h.position.longitude, lat: h.position.latitude, along: h.along, details: h.details })),
    ...borders.map((b) => ({ kind: 'border' as const, osmId: null, name: null, lon: b.position.longitude, lat: b.position.latitude, along: b.distance, details: { from: b.from, to: b.to } })),
  ]
  return {
    rows,
    counts: { bridges: found.filter((f) => f.kind === 'bridge').length, locks: found.filter((f) => f.kind === 'lock').length, harbours: harbours.length, borders: borders.length },
  }
}

/** Replaces the features of one route or track (inside the caller's transaction). */
async function storeFeatures(client: Pick<Pool, 'query'>, table: 'route_features' | 'track_features', column: 'route_id' | 'track_id', id: string, rows: FeatureRow[]): Promise<void> {
  await client.query(`DELETE FROM ${table} WHERE ${column} = $1`, [id])
  if (!rows.length) return
  await client.query(
    `INSERT INTO ${table} (${column}, kind, osm_id, name, position, distance_m, details)
     SELECT $1, f->>'kind', (f->>'osmId')::bigint, f->>'name',
            ST_SetSRID(ST_MakePoint((f->>'lon')::float8, (f->>'lat')::float8), 4326)::geography, (f->>'along')::float8, f->'details'
       FROM jsonb_array_elements($2::jsonb) AS f`,
    [id, JSON.stringify(rows)],
  )
}

/**
 * Works out a route's bridges, locks, end harbours and borders and stores them (all or nothing). Undefined: the route
 * is gone, or its line changed meanwhile (then it is pending again and done in a later run). Throws when tiles could
 * not be fetched.
 */
export async function findOnRoute(pool: Pool, tiles: SeamapTiles, routeId: string): Promise<({ boatId: string } & FeatureCounts) | undefined> {
  const { rows } = await pool.query<{ boat_id: string; hash: string; line: { coordinates: number[][] } }>(
    `SELECT boat_id::text, geom_hash AS hash, ST_AsGeoJSON(geom::geometry, 7)::json AS line FROM planned_routes WHERE id = $1`,
    [routeId],
  )
  const route = rows[0]
  if (!route) return undefined
  const { rows: features, counts } = await featuresAlong(pool, tiles, route.line.coordinates)
  // under the boat's track lock like every route change, and only for the line it was worked out for
  const stored = await withTrackLock(pool, route.boat_id, async (client) => {
    const { rowCount } = await client.query('UPDATE planned_routes SET features_checked_at = now() WHERE id = $1 AND geom_hash = $2', [routeId, route.hash])
    if (!rowCount) return false
    await storeFeatures(client, 'route_features', 'route_id', routeId, features)
    return true
  })
  if (!stored) return undefined
  return { boatId: route.boat_id, ...counts }
}

/** Routes still to be checked, oldest change first: one after the other, at most `limit`. Returns the boats changed. */
export async function checkPendingRoutes(pool: Pool, tiles: SeamapTiles, limit = 5): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id::text FROM planned_routes WHERE features_checked_at IS NULL ORDER BY updated_at, id LIMIT $1',
    [limit],
  )
  const boats = new Set<string>()
  for (const r of rows) {
    const done = await findOnRoute(pool, tiles, r.id)
    if (done) boats.add(done.boatId)
  }
  return [...boats]
}

/** A track's line is simplified this far (degrees, about 20 m) first: fewer points, the same tiles. */
const TRACK_SIMPLIFY_DEG = 0.0002
/** The key of the line a track's features belong to (`tracks.features_key`). */
export const TRACK_FEATURES_KEY = 'md5(ST_AsBinary(geom))'

/**
 * Works out what a finished track passed (0.23: its bridges and locks, the harbours at its ends, the borders it
 * crossed) and stores it, for the line as it is now. Undefined: the track is gone or its line changed meanwhile (it
 * stays due). Throws when tiles could not be fetched.
 */
export async function findOnTrack(pool: Pool, tiles: SeamapTiles, trackId: string): Promise<({ boatId: string } & FeatureCounts) | undefined> {
  const { rows } = await pool.query<{ boat_id: string; key: string; line: { type: string; coordinates: number[][] } | null }>(
    `SELECT boat_id::text, ${TRACK_FEATURES_KEY} AS key,
            ST_AsGeoJSON(ST_Simplify(geom::geometry, ${TRACK_SIMPLIFY_DEG}), 7)::json AS line
       FROM tracks WHERE id = $1 AND geom IS NOT NULL`,
    [trackId],
  )
  const track = rows[0]
  if (!track) return undefined
  const line = track.line?.type === 'LineString' ? track.line.coordinates : []
  const found = line.length >= 2 ? await featuresAlong(pool, tiles, line) : { rows: [], counts: { bridges: 0, locks: 0, harbours: 0, borders: 0 } }
  const stored = await withTrackLock(pool, track.boat_id, async (client) => {
    const { rowCount } = await client.query(`UPDATE tracks SET features_key = $2 WHERE id = $1 AND ${TRACK_FEATURES_KEY} = $2`, [trackId, track.key])
    if (!rowCount) return false
    await storeFeatures(client, 'track_features', 'track_id', trackId, found.rows)
    return true
  })
  if (!stored) return undefined
  return { boatId: track.boat_id, ...found.counts }
}

/**
 * Finished tracks whose features are missing or belong to another line, newest first, at most `limit` (years of
 * tracks catch up over a few runs without flooding Seamap). Returns the boats changed.
 */
export async function checkPendingTracks(pool: Pool, tiles: SeamapTiles, now: Date = new Date(), limit = 5): Promise<string[]> {
  const finishedBefore = new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id::text FROM tracks
      WHERE (ended OR end_ts < $1) AND geom IS NOT NULL AND features_key IS DISTINCT FROM ${TRACK_FEATURES_KEY}
      ORDER BY end_ts DESC LIMIT $2`,
    [finishedBefore, limit],
  )
  const boats = new Set<string>()
  for (const r of rows) {
    const done = await findOnTrack(pool, tiles, r.id)
    if (done) boats.add(done.boatId)
  }
  return [...boats]
}
