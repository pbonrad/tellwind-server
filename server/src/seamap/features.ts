import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import type { Pool } from '../db.ts'
import { bordersAlong } from '../geo/countries.ts'
import { distances, part, tooLong } from '../geo/line.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { bridgeFromRegister, joinCarriageways, Listed, lockFromRegister, withRegister } from '../registers/merge.ts'
import { objectsAlong } from '../registers/register.ts'
import { breakwatersAlong } from './breakwaters.ts'
import { fairwaysAlong } from './named-fairways.ts'
import { landAlong } from './land.ts'
import { overOtherWater } from './other-water.ts'
import { restrictedAlong } from './restricted.ts'
import { LANES_WITHIN_M, lanesAlong } from './schemes.ts'
import { withOfficial } from './ship-routes.ts'
import { officialRoutes } from './helcom.ts'
import { WATERWAYS_ZOOM } from './waterways.ts'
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
 * - rocks, wrecks and obstructions (0.33, routes only): `seamark` features of those types within `ROCK_NEAR_M`, each with
 *   its mapped depth where there is one; on-the-way.ts gathers those close together and leaves out the deep ones and the obstructions
 * - land (0.33, routes only): where the line crosses it, from the tiles' `land` areas (land.ts)
 * - breakwaters (2026-12-25, routes only): where the line crosses one (breakwaters.ts)
 * - areas (0.33, routes only): where it lies in one with entry prohibited or restricted (restricted.ts)
 * - borders (0.23): where the line enters another country, from the bundled country map (geo/countries.ts)
 *
 * A bridge belongs to the route when it lies within `NEAR_M` of the line: towns have a bridge every 100–200 m, so
 * anything wider would count the bridges of the canal next door. Locks are few and their chambers large: `LOCK_NEAR_M`. Spans of one bridge (same name, or the same unnamed
 * kind of bridge close together) and the chambers of one lock become one entry, at the member nearest the line.
 * Not for navigation: OpenStreetMap may miss a bridge or have an old clearance; the web app says so.
 */
export const NEAR_M = 60
export const LOCK_NEAR_M = 100
export const ROCK_NEAR_M = 100
/** Tiles are fetched this far around the line (a feature's nearest point may lie in the next tile). */
const TILE_BUFFER_M = 150
/** An official register's bridges and locks are read this far around the line: a long bridge is one place there. */
const REGISTER_NEAR_M = 1500
/** Spans of one named bridge lie within this distance of each other; unnamed ones within `SAME_UNNAMED_M`. */
const SAME_NAMED_M = 300
const SAME_UNNAMED_M = 60
/** Bridges this close where the line passes are one, whatever their names: a seamark node on the road's way often
 * has its own spelling (Sonderborg: "Kong Christian X's Bro" opens, "Kong Christian D. X's Bro" says nothing). */
const SAME_SPOT_M = 30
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
  /** From an official register (registers/, 0.34): the bridge there, and its phone number. */
  phone?: string | null
  register?: RegisterRef
  /** The line passes a fixed span, but another one of this bridge opens: how far beside (m), and the fixed one's clearance. */
  openingAside?: number
  fixedClearance?: number | null
}

export interface RegisterRef {
  source: string
  ref: string
  /** Openings that move, chambers: each can be out of service by itself (registers/register.ts). */
  parts: number
  /** The bridges of the road's other carriageways, shown as one with this (registers/merge.ts, `joinCarriageways`). */
  others?: RegisterRef[]
}

export type RockType = 'rock' | 'wreck' | 'obstruction'

export interface RockDetails {
  type: RockType
  /** Mapped depth (m); null: not mapped. */
  depth: number | null
  /** OpenStreetMap's water level: submerged, awash, covers, dry … */
  waterLevel: string | null
  /** How far from the line (m). */
  off?: number
}

/** A lock's chamber (the one nearest the line): a point inside it, [longitude, latitude]. */
export interface LockDetails {
  anchor?: [number, number]
  /** From an official register (0.37). */
  vhf?: string | null
  /** From an official register (registers/, 0.34). */
  phone?: string | null
  note?: string | null
  /** Not worked for boats passing through. */
  unused?: boolean
  /** Normally stands open: not counted. */
  open?: boolean
  register?: RegisterRef
}

export interface HarbourDetails {
  /** OpenStreetMap's `seamark:harbour:category`: marina, fishing, ferry … */
  category: string | null
  /** Which end of the route it is at. */
  end: 'start' | 'end'
  osmType: 'node' | 'way' | null
  /** How much of a planned route from that end lies in it (m); none: only a point is mapped, or the end lies outside. */
  within?: number
}

export interface Candidate {
  kind: 'bridge' | 'lock' | 'harbour' | 'rock'
  osmId: number | null
  name: string | null
  details: BridgeDetails | Omit<HarbourDetails, 'end'> | LockDetails | RockDetails | Record<string, never>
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

/** The bridges, locks, harbours and rocks in one tile; a tile that cannot be read gives none. */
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
    if (type === 'rock' || type === 'wreck' || type === 'obstruction') {
      const depth = Number(p.depth ?? NaN)
      out.push({
        kind: 'rock',
        osmId: Number.isSafeInteger(osm) && osm > 0 ? osm : null,
        name: text(p.name ?? p['seamark:name']),
        details: { type, depth: Number.isFinite(depth) ? depth : null, waterLevel: text(p[`seamark:${type}:water_level`])?.toLowerCase() ?? null },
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
  let namers: Namer[] | undefined
  for (let i = 0; water && i < water.length; i++) {
    const f = water.feature(i)
    const p = f.properties as Props
    if (p.water !== 'lock') continue
    let name = text(p.name)
    if (!name) {
      namers ??= lockNamers(tile)
      name = nameFromAround(f.loadGeometry(), namers, LOCK_NAME_NEAR_M / tileMetres(y, z, water.extent))
    }
    out.push({ kind: 'lock', osmId: null, name, details: {}, geometry: f.toGeoJSON(x, y, z).geometry })
  }
  return out
}

/**
 * Names for unnamed lock chambers (owner's wish 2026-12-18: many Dutch locks came up as "Lock"). In OpenStreetMap the
 * chamber's area is often unnamed; the name sits on the canal way through it (`lock_name`, which the tiles drop, but
 * its `name` is usually the chamber's), the lock gates, a lock basin, or the bridge over the lock head. Nearby names
 * are often something else ("Rommelhaven", "Leeuwenbrug", "IJsselmeer"), so a name only counts when it contains a lock
 * word, and a gate's or bridge's only in the "<lock>, <part>" form ("Grote Sluis, Harlingen, brug over binnenhoofd").
 */
const LOCK_WORDS = /sluis|sluiz|kolk|schleuse|lock|ecluse|sluse|sluss|sluza|chiusa|esclusa/
/** A feature names a chamber when all of it lies inside or within this distance of the chamber. */
const LOCK_NAME_NEAR_M = 15

/** Where a name comes from: a line in the chamber (canal, river, fairway, lock basin) or a part of it (gate, bridge). */
export type LockNameSource = 'water' | 'part'

/** A lock's name from a nearby feature's name, or null when it does not name a lock. */
export function lockNameFrom(name: string | null, source: LockNameSource): string | null {
  if (!name) return null
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (!LOCK_WORDS.test(plain.replace(/ś/g, 's'))) return null
  const comma = name.indexOf(',')
  if (source === 'part' && comma < 0) return null
  return text(comma < 0 ? name : name.slice(0, comma))
}

type Pt = { x: number; y: number }
interface Namer {
  name: string
  rank: number
  points: Pt[]
}

/** Metres per tile unit at the tile's latitude. */
function tileMetres(y: number, z: number, extent: number): number {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)))
  return (40_075_016 * Math.cos(lat)) / 2 ** z / extent
}

/** The tile's named features that may name a lock, best first: lines in a chamber, then gates and basins, then bridges. */
function lockNamers(tile: VectorTile): Namer[] {
  const out: Namer[] = []
  const add = (raw: unknown, source: LockNameSource, rank: number, geometry: Pt[][]) => {
    const name = lockNameFrom(text(raw), source)
    if (name) out.push({ name, rank, points: geometry.flat() })
  }
  const ways = tile.layers.waterway
  for (let i = 0; ways && i < ways.length; i++) {
    const f = ways.feature(i)
    const c = f.properties.category
    if (c === 'canal' || c === 'river' || c === 'fairway') add(f.properties.name, 'water', 0, f.loadGeometry())
    else if (c === 'lock_gate') add(f.properties.name, 'part', 1, f.loadGeometry())
  }
  const seamark = tile.layers.seamark
  for (let i = 0; seamark && i < seamark.length; i++) {
    const f = seamark.feature(i)
    const p = f.properties as Props
    const type = p['seamark:type'] ?? p.type
    const name = p.name ?? p['seamark:name']
    if (type === 'lock_basin') add(name, 'water', 1, f.loadGeometry())
    else if (type === 'gate') add(name, 'part', 1, f.loadGeometry())
    else if (type === 'bridge') add(name, 'part', 2, f.loadGeometry())
  }
  return out.sort((a, b) => a.rank - b.rank)
}

function inRings(rings: Pt[][], p: Pt): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!
      const b = ring[j]!
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
    }
  }
  return inside
}

function toRings(rings: Pt[][], p: Pt): number {
  let best = Infinity
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!
      const b = ring[i]!
      const dx = b.x - a.x
      const dy = b.y - a.y
      const l = dx * dx + dy * dy
      const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy))
    }
  }
  return best
}

/** The best name among the features lying wholly in or at the chamber (`near` in tile units). */
function nameFromAround(rings: Pt[][], namers: Namer[], near: number): string | null {
  for (const n of namers) {
    if (n.points.length && n.points.every((p) => inRings(rings, p) || toRings(rings, p) <= near)) return n.name
  }
  return null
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
  out.osmId ??= rest.find((r) => r.osmId !== null)?.osmId ?? null
  // a fixed span right beside one that opens: boats go through that one, "too low" would be wrong (Alphen, Dr. Albert Schweitzerbrug)
  if (out.kind === 'bridge' && (out.details as BridgeDetails).opens === false) {
    const opens = rest.find((r) => (r.details as BridgeDetails).opens === true && apart(r.position, out.position) <= SAME_UNNAMED_M)
    if (opens) out.details = { ...opens.details }
  }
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
        // two bridges of a register are two, however near (Amsterdam, the A10 and the metro over the Schinkel), but a road's
        // carriageways: `joinCarriageways`
        const [a, b] = [(m.details as BridgeDetails).register, (f.details as BridgeDetails).register]
        if (a && b && f.kind === 'bridge') return a.source === b.source && a.ref === b.ref
        if (f.kind === 'lock') return apart(m.position, f.position) <= SAME_LOCK_M
        if (apart(m.position, f.position) <= SAME_SPOT_M) return true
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

/** A line that comes this close to a bridge or lock reaches it, wherever it ends (m). */
const REACHED_M = 15

/**
 * Whether a bridge or lock lies past an end of the line, which stops before it (2026-12-25, Workum: a route ending in front of the
 * sea lock listed the lock and its bridge). The line's nearest point is then its end, or so close to it that less of the
 * line is left than half the distance to the bridge (a last bend into a berth).
 */
export const pastTheEnd = (f: { off: number; along: number }, length: number): boolean =>
  f.off > REACHED_M && Math.min(f.along, length - f.along) < f.off / 2

/** The bridges within `NEAR_M`, locks within `LOCK_NEAR_M` and rocks within `ROCK_NEAR_M` of a line, with their distance along it from the start. */
async function nearLine(pool: Pool, line: number[][], all: Candidate[]): Promise<Found[]> {
  const candidates = all.filter((c) => c.kind !== 'harbour')
  if (!candidates.length) return []
  const { rows } = await pool.query<{ i: number; off: number; along: number; lat: number; lon: number; clat: number; clon: number; length: number }>(
    `WITH r AS (SELECT ${LINE} AS g),
          c AS (SELECT n::int - 1 AS i, ST_SetSRID(ST_GeomFromGeoJSON(e), 4326) AS f
                  FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS a(e, n)),
          near AS (SELECT c.i, c.f, r.g, ST_Distance(c.f::geography, r.g::geography) AS off FROM c, r
                    WHERE ST_DWithin(c.f::geography, r.g::geography, $3))
     SELECT i, off, ST_Length(ST_LineSubstring(g, 0, ST_LineLocatePoint(g, ST_ClosestPoint(g, f)))::geography) AS along,
            ST_Y(ST_ClosestPoint(f, g)) AS lat, ST_X(ST_ClosestPoint(f, g)) AS lon,
            ST_Y(ST_PointOnSurface(f)) AS clat, ST_X(ST_PointOnSurface(f)) AS clon, ST_Length(g::geography) AS length
       FROM near`,
    [lineJson(line), JSON.stringify(candidates.map((c) => c.geometry)), Math.max(...Object.values(NEAR))],
  )
  return rows
    .filter((r) => candidates[r.i]!.kind === 'rock' || !pastTheEnd(r, r.length))
    .map((r) => {
      const c = candidates[r.i]!
      // a lock's point nearest the line is where the line enters its chamber, at either end depending on the direction:
      // its chamber's own point is where it is, the same for every line (corrections match it, seamap/corrections.ts)
      const details = c.kind === 'lock' ? { anchor: [round6(r.clon), round6(r.clat)] as [number, number] } : c.details
      return { ...c, details, off: r.off, along: r.along, position: { latitude: r.lat, longitude: r.lon } }
    })
    .filter((f) => f.off <= NEAR[f.kind as keyof typeof NEAR])
}

const NEAR = { bridge: NEAR_M, lock: LOCK_NEAR_M, rock: ROCK_NEAR_M }

const round6 = (v: number) => Math.round(v * 1e6) / 1e6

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
export interface FeatureRow {
  kind: 'bridge' | 'lock' | 'harbour' | 'border' | 'rock' | 'land' | 'area' | 'breakwater' | 'lanes' | 'fairway'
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

/** Out of a harbour's area for less than this it is still in it (m): a quay, or the edge of a tile. */
const HARBOUR_GAP_M = 100
/** No further than this (m): whole ports are mapped as one harbour, with fairways in them worth their marks. */
const HARBOUR_MOST_M = 2000

/** How far a line lies in the areas of a harbour from its start on (m, to 10 m). */
export function withinHarbour(line: number[][], harbour: Pick<Candidate, 'geometry'>[]): number {
  const areas = harbour.flatMap(({ geometry }) => {
    const g = geometry as { type: string; coordinates: unknown }
    return g.type === 'Polygon' ? [g.coordinates as number[][][]] : g.type === 'MultiPolygon' ? (g.coordinates as number[][][][]) : []
  })
  if (!areas.length) return 0
  const along = distances(line)
  let within = 0
  for (let d = 0; d <= Math.min(along.at(-1)!, HARBOUR_MOST_M) && d - within <= HARBOUR_GAP_M; d += 10) {
    const [x, y] = part(line, along, d, d)[0]!
    const inside = areas.some((rings) => {
      let odd = false
      for (const ring of rings) {
        for (let i = 1; i < ring.length; i++) {
          const [[ax, ay], [bx, by]] = [ring[i - 1] as [number, number], ring[i] as [number, number]]
          if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) odd = !odd
        }
      }
      return odd
    })
    if (inside) within = d
  }
  return within
}

const harbourRow = (h: HarbourAtEnd): FeatureRow => ({ kind: 'harbour', osmId: h.osmId, name: h.name, lon: h.position.longitude, lat: h.position.latitude, along: h.along, details: h.details })

/** Each rock near a line once: tiles repeat those at their edges. */
function rocksOf(found: Found[]): Found[] {
  const once = new Map<string, Found>()
  for (const f of found) {
    if (f.kind !== 'rock') continue
    const key = f.osmId !== null ? `osm:${f.osmId}` : `${f.position.latitude.toFixed(5)},${f.position.longitude.toFixed(5)}`
    const known = once.get(key)
    if (!known || f.off < known.off) once.set(key, f)
  }
  return [...once.values()].map((f) => ({ ...f, details: { ...(f.details as RockDetails), off: Math.round(f.off) } })).sort((a, b) => a.along - b.along)
}

/**
 * What a line passes: its bridges and locks, the harbours at its ends, the borders it crosses and, for a planned
 * route (`planned`), the rocks near it, where it crosses land, breakwaters and restricted areas, and the named fairways it goes along. Throws when tiles could not be fetched.
 */
export async function featuresAlong(pool: Pool, tiles: SeamapTiles, line: number[][], opts: { planned: boolean; signal?: AbortSignal | undefined }): Promise<{ rows: FeatureRow[]; counts: FeatureCounts }> {
  if (tooLong(line)) return { rows: [], counts: { bridges: 0, locks: 0, harbours: 0, borders: 0 } }
  const wanted = new Map<string, TileId>()
  for (const t of [...tilesAlong(line, TILE_BUFFER_M), ...tilesAlong([line[0]!], HARBOUR_NEAR_M), ...tilesAlong([line[line.length - 1]!], HARBOUR_NEAR_M)]) {
    wanted.set(`${t.x}/${t.y}`, t)
  }
  const fetched = await tiles.get([...wanted.values()], new Date(), opts.signal)
  const listed = new Listed(await objectsAlong(pool, line, REGISTER_NEAR_M))
  const candidates = withRegister(
    fetched.flatMap((t) => (t.data ? decodeTile(t.data, t.x, t.y) : [])).filter((c) => opts.planned || c.kind !== 'rock'),
    listed,
  )
  const elsewhere = overOtherWater(line, fetched)
  const near = (await nearLine(pool, line, candidates)).filter((f) => (f.kind !== 'bridge' && f.kind !== 'lock') || !elsewhere(f.kind, f.position, f.off))
  const found = joinCarriageways(groupFound(near.filter((f) => f.kind !== 'rock')).map((f) => (f.kind === 'bridge' ? bridgeFromRegister(f, listed) : lockFromRegister(f, listed))))
  const harbours = await harboursAtEnds(pool, line, candidates)
  if (opts.planned) {
    for (const h of harbours) {
      const within = withinHarbour(h.details.end === 'start' ? line : line.toReversed(), candidates.filter((c) => c.kind === 'harbour' && c.osmId !== null && c.osmId === h.osmId))
      if (within) h.details.within = within
    }
  }
  const borders = bordersAlong(line)
  const land = opts.planned ? landAlong(line, fetched) : []
  const breakwaters = opts.planned ? breakwatersAlong(line, fetched) : []
  const areas = opts.planned ? restrictedAlong(line, fetched) : []
  const fairways = opts.planned ? fairwaysAlong(line, fetched) : []
  let lanes: ReturnType<typeof withOfficial> = []
  if (opts.planned) {
    const official = await officialRoutes(pool, line)
    lanes = withOfficial(line, lanesAlong(line, await tiles.get(tilesAlong(line, LANES_WITHIN_M, WATERWAYS_ZOOM), new Date(), opts.signal, WATERWAYS_ZOOM), WATERWAYS_ZOOM, official), official)
  }
  const rows: FeatureRow[] = [
    ...[...found, ...rocksOf(near)].map((f) => ({ kind: f.kind, osmId: f.osmId, name: f.name, lon: f.position.longitude, lat: f.position.latitude, along: f.along, details: f.details })),
    ...harbours.map(harbourRow),
    ...borders.map((b) => ({ kind: 'border' as const, osmId: null, name: null, lon: b.position.longitude, lat: b.position.latitude, along: b.distance, details: { from: b.from, to: b.to } })),
    ...land.map((l) => ({ kind: 'land' as const, osmId: null, name: null, lon: l.middle[0], lat: l.middle[1], along: l.from, details: { length: l.to - l.from, line: l.line } })),
    ...breakwaters.map((b) => ({ kind: 'breakwater' as const, osmId: b.osmId, name: b.name, lon: b.position[0], lat: b.position[1], along: b.along, details: {} })),
    ...areas.map((a) => ({ kind: 'area' as const, osmId: a.osmId, name: a.name, lon: a.middle[0], lat: a.middle[1], along: a.from, details: { entry: a.entry, categories: a.categories, length: a.to - a.from, line: a.line } })),
    ...lanes.map((l) => ({ kind: 'lanes' as const, osmId: null, name: l.name, lon: l.middle[0], lat: l.middle[1], along: l.from, details: { length: l.to - l.from, line: l.line, route: l.type } })),
    ...fairways.map((f) => ({ kind: 'fairway' as const, osmId: null, name: f.name, lon: f.middle[0], lat: f.middle[1], along: f.from, details: { length: f.length, line: f.line } })),
  ]
  return {
    rows,
    counts: { bridges: found.filter((f) => f.kind === 'bridge').length, locks: found.filter((f) => f.kind === 'lock' && !(f.details as LockDetails).open).length, harbours: harbours.length, borders: borders.length },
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
  const { rows: features, counts } = await featuresAlong(pool, tiles, route.line.coordinates, { planned: true })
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
/** The same while the track is still under way: only the harbour it started in is known, and it stays while the line grows. */
export const TRACK_START_KEY = "('start:' || md5(ST_AsBinary(ST_StartPoint(geom::geometry))))"

/** The harbour a track still under way started in (2026-12-25), as `harboursAtEnds` finds it; none: no harbour mapped there. */
async function harbourAtStart(pool: Pool, tiles: SeamapTiles, start: number[]): Promise<FeatureRow[]> {
  const fetched = await tiles.get(tilesAlong([start], HARBOUR_NEAR_M), new Date())
  const harbours = await harboursAtEnds(pool, [start, start], fetched.flatMap((t) => (t.data ? decodeTile(t.data, t.x, t.y) : [])))
  return harbours.filter((h) => h.details.end === 'start').map(harbourRow)
}

/** Finds and stores it. Returns the boat; undefined: the track is gone or its start changed meanwhile (it stays due). */
async function findTrackStart(pool: Pool, tiles: SeamapTiles, trackId: string): Promise<string | undefined> {
  const { rows } = await pool.query<{ boat_id: string; key: string; start: { coordinates: number[] } }>(
    `SELECT boat_id::text, ${TRACK_START_KEY} AS key, ST_AsGeoJSON(ST_StartPoint(geom::geometry), 7)::json AS start
       FROM tracks WHERE id = $1 AND geom IS NOT NULL`,
    [trackId],
  )
  const track = rows[0]
  if (!track) return undefined
  const found = await harbourAtStart(pool, tiles, track.start.coordinates)
  return withTrackLock(pool, track.boat_id, async (client) => {
    const { rowCount } = await client.query(`UPDATE tracks SET features_key = $2 WHERE id = $1 AND ${TRACK_START_KEY} = $2`, [trackId, track.key])
    if (!rowCount) return undefined
    await storeFeatures(client, 'track_features', 'track_id', trackId, found)
    return track.boat_id
  })
}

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
  const found = line.length >= 2 ? await featuresAlong(pool, tiles, line, { planned: false }) : { rows: [], counts: { bridges: 0, locks: 0, harbours: 0, borders: 0 } }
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
 * tracks catch up over a few runs without flooding Seamap); of one still under way the harbour it started in.
 * Returns the boats changed.
 */
export async function checkPendingTracks(pool: Pool, tiles: SeamapTiles, now: Date = new Date(), limit = 5): Promise<string[]> {
  const finishedBefore = new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)
  const { rows } = await pool.query<{ id: string; finished: boolean }>(
    `SELECT id::text, (ended OR end_ts < $1) AS finished FROM tracks
      WHERE geom IS NOT NULL
        AND features_key IS DISTINCT FROM CASE WHEN ended OR end_ts < $1 THEN ${TRACK_FEATURES_KEY} ELSE ${TRACK_START_KEY} END
      ORDER BY end_ts DESC LIMIT $2`,
    [finishedBefore, limit],
  )
  const boats = new Set<string>()
  for (const r of rows) {
    const boat = r.finished ? (await findOnTrack(pool, tiles, r.id))?.boatId : await findTrackStart(pool, tiles, r.id)
    if (boat) boats.add(boat)
  }
  return [...boats]
}
