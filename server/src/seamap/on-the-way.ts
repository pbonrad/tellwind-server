import type { Pool } from '../db.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { correctionJoin, FEATURE_OWNER, type FeatureTable } from './corrections.ts'
import type { SeamapTiles } from './tiles.ts'
import { featuresAlong, TRACK_FEATURES_KEY, type FeatureRow, type BridgeDetails, type HarbourDetails } from './features.ts'

/**
 * What a planned route passes (release 0.22, the route page's "On the way" tab): its bridges and locks, the harbours
 * at its start and end and (0.23) the borders it crosses, from `route_features` (worked out by the worker,
 * seamap/features.ts); and what a track passed (0.23, the track page's tab), from `track_features`. Each route
 * bridge's verdict is worked out on reading, against the boat's air height as it is now (a track's bridges are not
 * checked, owner's decision: the boat has passed them; always `unknown`):
 * - fits: its clearance (closed) is at least the air height
 * - mustOpen: lower, but it opens
 * - tooLow: lower, and fixed (owner's decision: a warning on the route page and in the routes list)
 * - unknown: no air height, no clearance, or lower and not known whether it opens
 *
 * Bridges and locks come with the boat's corrections (owner's decisions 2026-12-18, seamap/corrections.ts): a new
 * name (`mappedName` keeps OpenStreetMap's), or removed: then only in `removed`, and never counted as too low.
 */
export type Verdict = 'fits' | 'mustOpen' | 'tooLow' | 'unknown'

export interface BridgeDto {
  id: string
  name: string | null
  /** The name as mapped in OpenStreetMap (`name` may be the boat's own). */
  mappedName: string | null
  position: { latitude: number; longitude: number }
  distance: number
  osmId: number | null
  osmType: 'node' | 'way' | null
  category: string | null
  opens: boolean | null
  clearance: number | null
  clearanceOpen: number | null
  width: number | null
  vhf: string | null
  openingHours: string | null
  note: string | null
  verdict: Verdict
}

export interface LockDto {
  id: string
  name: string | null
  mappedName: string | null
  position: { latitude: number; longitude: number }
  distance: number
}

/** The harbour at the route's start or end: name and kind only (owner's decision 2026-12-18). */
export interface HarbourDto {
  id: string
  name: string | null
  /** OpenStreetMap's `seamark:harbour:category`: marina, fishing, ferry … */
  category: string | null
  end: 'start' | 'end'
  position: { latitude: number; longitude: number }
  distance: number
  osmId: number | null
  osmType: 'node' | 'way' | null
}

/** Where the line enters another country (0.23), or leaves one for international waters (null): ISO 3166-1 alpha-2 codes. */
export interface BorderDto {
  id: string
  from: string | null
  to: string | null
  position: { latitude: number; longitude: number }
  distance: number
}

/** A bridge or lock the owner or crew removed (wrong, or listed twice): can be restored. */
export interface RemovedDto {
  id: string
  kind: 'bridge' | 'lock'
  name: string | null
  distance: number
}

export interface OnTheWayDto {
  /** underway: a track still under way (looked at once it has ended). */
  status: 'pending' | 'underway' | 'ready'
  bridges: BridgeDto[]
  locks: LockDto[]
  harbours: HarbourDto[]
  borders: BorderDto[]
  removed: RemovedDto[]
  /** Fixed bridges lower than the air height. */
  tooLow: number
}

export function verdictOf(d: Pick<BridgeDetails, 'clearance' | 'opens'>, airHeight: number | null): Verdict {
  if (airHeight === null || d.clearance === null) return 'unknown'
  if (d.clearance >= airHeight) return 'fits'
  return d.opens === true ? 'mustOpen' : d.opens === false ? 'tooLow' : 'unknown'
}

interface Row {
  id: string
  owner_id: string
  kind: 'bridge' | 'lock' | 'harbour' | 'border'
  osm_id: string | null
  name: string | null
  lat: number
  lon: number
  distance_m: number
  details: Partial<BridgeDetails> & Partial<Pick<HarbourDetails, 'end'>> & { from?: string; to?: string }
  /** The boat's correction: its name (null: as mapped) and whether removed. */
  corrected_name: string | null
  hidden: boolean
}

const bridge = (r: Row, airHeight: number | null): BridgeDto => {
  const d: BridgeDetails = {
    category: r.details.category ?? null,
    opens: r.details.opens ?? null,
    clearance: r.details.clearance ?? null,
    clearanceOpen: r.details.clearanceOpen ?? null,
    width: r.details.width ?? null,
    vhf: r.details.vhf ?? null,
    openingHours: r.details.openingHours ?? null,
    note: r.details.note ?? null,
    osmType: r.details.osmType ?? null,
  }
  return {
    id: r.id,
    name: r.corrected_name ?? r.name,
    mappedName: r.name,
    position: { latitude: r.lat, longitude: r.lon },
    distance: r.distance_m,
    osmId: r.osm_id === null ? null : Number(r.osm_id),
    ...d,
    verdict: verdictOf(d, airHeight),
  }
}

/** The columns of `Row` but its ids, of feature `f` with its correction `c`. */
const ROW = `f.kind, f.osm_id::text, f.name, ST_Y(f.position::geometry) AS lat, ST_X(f.position::geometry) AS lon,
            f.distance_m, f.details, c.name AS corrected_name, coalesce(c.hidden, false) AS hidden`

async function rowsOf(pool: Pool, table: FeatureTable, ids: string[], kind?: 'bridge'): Promise<Row[]> {
  const owner = FEATURE_OWNER[table]
  const { rows } = await pool.query<Row>(
    `SELECT f.id::text, f.${owner.column}::text AS owner_id, ${ROW}
       FROM ${table} f JOIN ${owner.table} o ON o.id = f.${owner.column}
       ${correctionJoin('o.boat_id')}
      WHERE f.${owner.column} = ANY($1::bigint[]) ${kind ? 'AND f.kind = $2' : ''} ORDER BY f.${owner.column}, f.distance_m, f.id`,
    kind ? [ids, kind] : [ids],
  )
  return rows
}

const EMPTY = { bridges: [], locks: [], harbours: [], borders: [], removed: [], tooLow: 0 }

/** A stored harbour row as the DTO (also from `trackSelect`'s JSON, api/queries.ts). */
export type HarbourRow = Pick<Row, 'id' | 'name' | 'osm_id' | 'lat' | 'lon' | 'distance_m' | 'details'>
export const harbourOf = (r: HarbourRow): HarbourDto => ({
  id: r.id,
  name: r.name,
  category: r.details.category ?? null,
  end: r.details.end === 'end' ? 'end' : 'start',
  position: { latitude: r.lat, longitude: r.lon },
  distance: r.distance_m,
  osmId: r.osm_id === null ? null : Number(r.osm_id),
  osmType: r.details.osmType ?? null,
})

/** The DTO from stored rows; bridges checked against `airHeight` (null: not checked). */
function dtoOf(all: Row[], airHeight: number | null): OnTheWayDto {
  const features = all.filter((r) => !r.hidden)
  const bridges = features.filter((r) => r.kind === 'bridge').map((r) => bridge(r, airHeight))
  const locks = features
    .filter((r) => r.kind === 'lock')
    .map((r) => ({ id: r.id, name: r.corrected_name ?? r.name, mappedName: r.name, position: { latitude: r.lat, longitude: r.lon }, distance: r.distance_m }))
  const removed = all
    .filter((r) => r.hidden && (r.kind === 'bridge' || r.kind === 'lock'))
    .map((r) => ({ id: r.id, kind: r.kind as 'bridge' | 'lock', name: r.corrected_name ?? r.name, distance: r.distance_m }))
  const harbours = features
    .filter((r) => r.kind === 'harbour')
    .map(harbourOf)
    .sort((a, b) => Number(a.end === 'end') - Number(b.end === 'end'))
  const borders = features
    .filter((r) => r.kind === 'border' && (r.details.from || r.details.to))
    .map((r) => ({ id: r.id, from: r.details.from ?? null, to: r.details.to ?? null, position: { latitude: r.lat, longitude: r.lon }, distance: r.distance_m }))
  return { status: 'ready', bridges, locks, harbours, borders, removed, tooLow: bridges.filter((b) => b.verdict === 'tooLow').length }
}

/** A route's bridges and locks in route order; pending while the worker has not looked yet. */
export async function onTheWay(pool: Pool, routeId: string, airHeight: number | null): Promise<OnTheWayDto> {
  const { rows } = await pool.query<{ checked: boolean }>('SELECT features_checked_at IS NOT NULL AS checked FROM planned_routes WHERE id = $1', [routeId])
  if (!rows[0]?.checked) return { status: 'pending', ...EMPTY }
  return dtoOf(await rowsOf(pool, 'route_features', [routeId]), airHeight)
}

/**
 * What a track passed (0.23): underway while it has not ended, pending until the worker has looked at its line as it
 * is now (after a trim, split or merge again). Bridges unchecked. Undefined: no such track of this boat.
 */
export async function trackOnTheWay(pool: Pool, boatId: string, trackId: string, now: Date = new Date()): Promise<OnTheWayDto | undefined> {
  const { rows } = await pool.query<{ finished: boolean; checked: boolean }>(
    `SELECT (ended OR end_ts < $3) AS finished, features_key IS NOT DISTINCT FROM ${TRACK_FEATURES_KEY} AS checked
       FROM tracks WHERE boat_id = $1 AND id = $2`,
    [boatId, trackId, new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)],
  )
  const track = rows[0]
  if (!track) return undefined
  if (!track.finished) return { status: 'underway', ...EMPTY }
  if (!track.checked) return { status: 'pending', ...EMPTY }
  return dtoOf(await rowsOf(pool, 'track_features', [trackId]), null)
}

/** An id that stays while the line around the feature is moved; the same one passed twice gets a number. */
function drawnIds(features: FeatureRow[]): string[] {
  const seen = new Map<string, number>()
  return features.map((f) => {
    const id = `${f.kind}:${f.osmId ?? `${f.lon.toFixed(5)},${f.lat.toFixed(5)}`}`
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return n === 1 ? id : `${id}:${n}`
  })
}

/**
 * What a line being drawn passes (2026-12-24), worked out at once and stored nowhere, with the boat's corrections. Until
 * `signal` is aborted: then pending, and asked again it goes on from the tiles fetched so far. Throws when tiles could
 * not be fetched.
 */
export async function drawnOnTheWay(pool: Pool, tiles: SeamapTiles, boatId: string, line: number[][], airHeight: number | null, signal: AbortSignal): Promise<OnTheWayDto> {
  const late = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }))
  const found = await Promise.race([featuresAlong(pool, tiles, line, signal), late])
  if (!found) return { status: 'pending', ...EMPTY }
  const ids = drawnIds(found.rows)
  const { rows } = await pool.query<Row>(
    `SELECT f.id, '' AS owner_id, ${ROW}
       FROM (SELECT e->>'id' AS id, e->>'kind' AS kind, (e->>'osmId')::bigint AS osm_id, e->>'name' AS name,
                    ST_SetSRID(ST_MakePoint((e->>'lon')::float8, (e->>'lat')::float8), 4326)::geography AS position,
                    (e->>'along')::float8 AS distance_m, e->'details' AS details
               FROM jsonb_array_elements($2::jsonb) AS e) f
       ${correctionJoin('$1::bigint')}
      ORDER BY f.distance_m, f.id`,
    [boatId, JSON.stringify(found.rows.map((r, i) => ({ ...r, id: ids[i] })))],
  )
  return dtoOf(rows, airHeight)
}

/** Each route's fixed bridges lower than the air height (the routes list's warning). */
export async function tooLowCounts(pool: Pool, routeIds: string[], airHeight: number | null): Promise<Map<string, number>> {
  const counts = new Map<string, number>(routeIds.map((id) => [id, 0]))
  if (airHeight === null || !routeIds.length) return counts
  for (const r of await rowsOf(pool, 'route_features', routeIds, 'bridge')) {
    if (!r.hidden && bridge(r, airHeight).verdict === 'tooLow') counts.set(r.owner_id, (counts.get(r.owner_id) ?? 0) + 1)
  }
  return counts
}
