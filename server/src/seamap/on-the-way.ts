import type { Pool } from '../db.ts'
import { closureOf, closuresOf, keyOf, type Effect } from '../registers/register.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import type { ShipRoute } from './ship-routes.ts'
import { correctionJoin, FEATURE_OWNER, type FeatureTable } from './corrections.ts'
import type { SeamapTiles } from './tiles.ts'
import { featuresAlong, TRACK_FEATURES_KEY, TRACK_START_KEY, type FeatureRow, type BridgeDetails, type HarbourDetails, type LockDetails, type RegisterRef, type RockDetails, type RockType } from './features.ts'
import type { Entry } from './restricted.ts'
import type { RouteDepths } from '../seascape/routes.ts'

/**
 * What a planned route passes (release 0.22, the route page's "On the way" tab): its bridges and locks, the harbours
 * at its start and end and (0.23) the borders it crosses, from `route_features` (worked out by the worker,
 * seamap/features.ts); and what a track passed (0.23, the track page's tab), from `track_features`. Each route
 * bridge's verdict is worked out on reading, against the boat's air height as it is now (a track's bridges are not
 * checked, owner's decision: the boat has passed them; always `unknown`):
 * - fits: its clearance (closed) is at least the air height
 * - mustOpen: lower, but it opens; also one that opens whose clearance is not mapped (0.34: Lindaunis on the Schlei)
 * - tooLow: lower, and fixed (owner's decision: a warning on the route page and in the routes list)
 * - unknown: no air height, a fixed bridge without clearance, or lower and not known whether it opens
 *
 * Bridges and locks come with the boat's corrections (owner's decisions 2026-12-18, seamap/corrections.ts): a new
 * name (`mappedName` keeps OpenStreetMap's), or removed: then only in `removed`, and never counted as too low.
 */
/** A bridge or lock out of service (`noService`) or closed to boats, now or within 30 days, by an official register (0.34). */
export interface ClosureDto {
  effect: Effect
  from: string
  /** null: until further notice. */
  until: string | null
}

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
  /** From an official register (0.34), as what follows. */
  phone: string | null
  /** The line passes a fixed span; the one that opens is so far beside (m). null: the line passes there. */
  openingAside: number | null
  closure: ClosureDto | null
  verdict: Verdict
}

export interface LockDto {
  id: string
  name: string | null
  mappedName: string | null
  position: { latitude: number; longitude: number }
  distance: number
  /** From an official register (0.34; the VHF channel 0.37). */
  phone: string | null
  vhf: string | null
  note: string | null
  /** Not worked for boats passing through. */
  unused: boolean
  /** Normally stands open: listed, not counted as a lock. */
  open: boolean
  closure: ClosureDto | null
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
  /** How much of a planned route from that end lies in it (m). */
  within?: number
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

/** Mapped rocks and wrecks within 100 m of a planned route (0.33); those close together are one. */
export interface RockDto {
  id: string
  types: Exclude<RockType, 'obstruction'>[]
  count: number
  /** Only of a single one. */
  name: string | null
  /** The nearest one: how far from the line (m), where, and how far along the route. */
  off: number
  position: { latitude: number; longitude: number }
  distance: number
  /** The least mapped depth (m); null when one of them has none. */
  depth: number | null
}

/** Where a planned route crosses land (0.33); `position` is the middle of the stretch. */
export interface LandDto {
  id: string
  /** From the route's start to where it begins (m), and how long it is. */
  distance: number
  length: number
  position: { latitude: number; longitude: number }
  line: [number, number][]
}

/** Where a planned route crosses a breakwater, mole, groyne or training wall (2026-12-25). */
export interface BreakwaterDto {
  id: string
  name: string | null
  distance: number
  position: { latitude: number; longitude: number }
}

/** Where a planned route lies in an area with entry prohibited (`closed`) or restricted (`limited`), 0.33. */
/** What ships' route it is: null = lanes only OpenStreetMap knows. `name`: where it is sure. */
export interface LanesDto extends LandDto, ShipRoute {}

/** `length`: how much of the route lies in it. */
export interface FairwayDto extends LandDto {
  name: string
}

export interface AreaDto extends LandDto {
  name: string | null
  entry: Entry
  /** As mapped: military, nature_reserve, seal_sanctuary … */
  categories: string[]
}

export interface OnTheWayDto {
  /** underway: a track still under way (looked at once it has ended); off: SEAMAP_ENABLED=false, only the depths are there. */
  status: 'pending' | 'underway' | 'ready' | 'off'
  bridges: BridgeDto[]
  locks: LockDto[]
  harbours: HarbourDto[]
  borders: BorderDto[]
  removed: RemovedDto[]
  /** Fixed bridges lower than the air height. */
  tooLow: number
  /** Routes only (0.33). */
  rocks?: RockDto[]
  land?: LandDto[]
  /** Routes only (2026-12-25). */
  breakwaters?: BreakwaterDto[]
  /** Routes only (0.33). */
  areas?: AreaDto[]
  /** Routes only (0.38): the ships' routes it crosses, one entry for each. */
  lanes?: LanesDto[]
  /** Routes only (2027-01-02): the fairways it goes along that have a name on the map. */
  fairways?: FairwayDto[]
  /** Routes only (0.33); absent: DEPTHS_ENABLED=false. */
  depths?: RouteDepths
}

export function verdictOf(d: Pick<BridgeDetails, 'clearance' | 'opens'>, airHeight: number | null): Verdict {
  if (airHeight === null) return 'unknown'
  if (d.clearance === null) return d.opens === true ? 'mustOpen' : 'unknown'
  if (d.clearance >= airHeight) return 'fits'
  return d.opens === true ? 'mustOpen' : d.opens === false ? 'tooLow' : 'unknown'
}

interface Row {
  id: string
  owner_id: string
  kind: 'bridge' | 'lock' | 'harbour' | 'border' | 'rock' | 'land' | 'area' | 'breakwater' | 'lanes' | 'fairway'
  osm_id: string | null
  name: string | null
  lat: number
  lon: number
  distance_m: number
  details: Partial<BridgeDetails> & Partial<Pick<HarbourDetails, 'end' | 'within'>> & Partial<RockDetails> & Partial<Pick<LockDetails, 'unused' | 'open'>> & { from?: string; to?: string; length?: number; line?: [number, number][]; entry?: Entry; categories?: string[]; route?: LanesDto['type'] }
  /** The boat's correction: its name (null: as mapped) and whether removed. */
  corrected_name: string | null
  hidden: boolean
}

/** By a row's id. */
type Closures = Map<string, ClosureDto>

/** What is out of service of these rows' bridges and locks, as it is now: it changes while the rows stay. */
async function closuresFor(pool: Pool, rows: Row[], now = new Date()): Promise<Closures> {
  const listed = rows.flatMap((r) => [r.details.register, ...(r.details.register?.others ?? [])].flatMap((l) => (l ? [{ ...(l as RegisterRef), id: r.id }] : [])))
  const known = await closuresOf(pool, listed, now)
  const found: Closures = new Map()
  for (const l of listed) {
    const c = closureOf(known.get(keyOf(l)), l.parts, now)
    if (!c) continue
    // of a road's two bridges the one out of service first
    const other = found.get(l.id)
    if (!other || c.from.toISOString() < other.from) found.set(l.id, { effect: c.effect, from: c.from.toISOString(), until: c.until?.toISOString() ?? null })
  }
  return found
}

const bridge = (r: Row, airHeight: number | null, closures: Closures): BridgeDto => {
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
  // no need to wait for the span that opens
  const { fixedClearance = null } = r.details
  const under = airHeight !== null && fixedClearance !== null && fixedClearance >= airHeight && verdictOf(d, airHeight) !== 'fits'
  if (under) d.clearance = fixedClearance
  return {
    id: r.id,
    name: r.corrected_name ?? r.name,
    mappedName: r.name,
    position: { latitude: r.lat, longitude: r.lon },
    distance: r.distance_m,
    osmId: r.osm_id === null ? null : Number(r.osm_id),
    ...d,
    phone: r.details.phone ?? null,
    openingAside: under ? null : (r.details.openingAside ?? null),
    closure: closures.get(r.id) ?? null,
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
  ...(r.details.within ? { within: r.details.within } : {}),
  osmId: r.osm_id === null ? null : Number(r.osm_id),
  osmType: r.details.osmType ?? null,
})

/** Rocks this near each other along the route are one entry (m). */
const ROCKS_TOGETHER_M = 200
/**
 * One mapped at least this much deeper than the draft is left out (m): a wreck on 20 m is no news to a yacht. More than
 * the depths' own spare: how deep it lies is mapped against levels not always known.
 */
export const ROCK_SPARE_M = 2

/**
 * Without obstructions (owner's decision 2026-12-26): the map hardly ever says what one is or how deep, so the word tells a
 * skipper nothing. They stay on the map, and suggested routes keep clear of them (routing/obstacles.ts).
 */
function rocksOf(rows: Row[], draft: number | null): RockDto[] {
  const groups: Row[][] = []
  for (const r of rows) {
    if (r.kind !== 'rock' || r.details.type === 'obstruction') continue
    if (draft !== null && r.details.depth != null && r.details.depth >= draft + ROCK_SPARE_M) continue
    const last = groups[groups.length - 1]
    if (last && r.distance_m - last[last.length - 1]!.distance_m <= ROCKS_TOGETHER_M) last.push(r)
    else groups.push([r])
  }
  return groups.map((g) => {
    const nearest = g.reduce((a, b) => ((b.details.off ?? 0) < (a.details.off ?? 0) ? b : a))
    const depths = g.map((r) => r.details.depth ?? null)
    return {
      id: nearest.id,
      types: [...new Set(g.map((r) => (r.details.type === 'wreck' ? 'wreck' as const : 'rock' as const)))].sort(),
      count: g.length,
      name: g.length === 1 ? nearest.name : null,
      off: nearest.details.off ?? 0,
      position: { latitude: nearest.lat, longitude: nearest.lon },
      distance: nearest.distance_m,
      depth: depths.includes(null) ? null : Math.min(...(depths as number[])),
    }
  })
}

const landOf = (rows: Row[], kind: 'land' | 'area' | 'lanes' | 'fairway' = 'land'): LandDto[] =>
  rows
    .filter((r) => r.kind === kind)
    .map((r) => ({ id: r.id, distance: r.distance_m, length: r.details.length ?? 0, position: { latitude: r.lat, longitude: r.lon }, line: r.details.line ?? [] }))

const lanesOf = (rows: Row[]): LanesDto[] => {
  const lanes = rows.filter((r) => r.kind === 'lanes')
  return landOf(rows, 'lanes').map((l, i) => ({ ...l, type: lanes[i]!.details.route ?? null, name: lanes[i]!.name }))
}

const fairwaysOf = (rows: Row[]): FairwayDto[] => {
  const fairways = rows.filter((r) => r.kind === 'fairway')
  return landOf(rows, 'fairway').map((f, i) => ({ ...f, name: fairways[i]!.name ?? '' }))
}

const breakwatersOf = (rows: Row[]): BreakwaterDto[] =>
  rows.filter((r) => r.kind === 'breakwater').map((r) => ({ id: r.id, name: r.name, distance: r.distance_m, position: { latitude: r.lat, longitude: r.lon } }))

const areasOf = (rows: Row[]): AreaDto[] => {
  const areas = rows.filter((r) => r.kind === 'area')
  return landOf(rows, 'area').map((a, i) => ({ ...a, name: areas[i]!.name, entry: areas[i]!.details.entry ?? 'limited', categories: areas[i]!.details.categories ?? [] }))
}

/** The DTO from stored rows; bridges checked against `airHeight` (null: not checked). */
function dtoOf(all: Row[], airHeight: number | null, closures: Closures): OnTheWayDto {
  const features = all.filter((r) => !r.hidden)
  const bridges = features.filter((r) => r.kind === 'bridge').map((r) => bridge(r, airHeight, closures))
  const locks = features
    .filter((r) => r.kind === 'lock')
    .map((r) => ({ id: r.id, name: r.corrected_name ?? r.name, mappedName: r.name, position: { latitude: r.lat, longitude: r.lon }, distance: r.distance_m, phone: r.details.phone ?? null, vhf: r.details.vhf ?? null, note: r.details.note ?? null, unused: r.details.unused ?? false, open: r.details.open ?? false, closure: closures.get(r.id) ?? null }))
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

/** What a boat needs: its air height for bridges, its draft for rocks (null: not known). */
export interface BoatSize {
  airHeight: number | null
  draft: number | null
}

/** A route's bridges, locks and rocks in route order; pending while the worker has not looked yet. */
export async function onTheWay(pool: Pool, routeId: string, boat: BoatSize): Promise<OnTheWayDto> {
  const { rows } = await pool.query<{ checked: boolean }>('SELECT features_checked_at IS NOT NULL AS checked FROM planned_routes WHERE id = $1', [routeId])
  if (!rows[0]?.checked) return { status: 'pending', ...EMPTY }
  const all = await rowsOf(pool, 'route_features', [routeId])
  return { ...dtoOf(all, boat.airHeight, await closuresFor(pool, all)), rocks: rocksOf(all, boat.draft), land: landOf(all), breakwaters: breakwatersOf(all), areas: areasOf(all), lanes: lanesOf(all), fairways: fairwaysOf(all) }
}

/**
 * What a track passed (0.23): underway while it has not ended (then only the harbour it started in), pending until the worker has looked at its line as it
 * is now (after a trim, split or merge again). Bridges unchecked. Undefined: no such track of this boat.
 */
export async function trackOnTheWay(pool: Pool, boatId: string, trackId: string, now: Date = new Date()): Promise<OnTheWayDto | undefined> {
  const { rows } = await pool.query<{ finished: boolean; checked: boolean; started: boolean }>(
    `SELECT (ended OR end_ts < $3) AS finished, features_key IS NOT DISTINCT FROM ${TRACK_FEATURES_KEY} AS checked,
            features_key IS NOT DISTINCT FROM ${TRACK_START_KEY} AS started
       FROM tracks WHERE boat_id = $1 AND id = $2`,
    [boatId, trackId, new Date(now.getTime() - DEFAULT_TRACK_PARAMS.maxGap)],
  )
  const track = rows[0]
  if (!track) return undefined
  if (!track.finished) return { status: 'underway', ...EMPTY, harbours: track.started ? dtoOf(await rowsOf(pool, 'track_features', [trackId]), null, new Map()).harbours : [] }
  if (!track.checked) return { status: 'pending', ...EMPTY }
  // what is closed today says nothing about a track sailed
  return dtoOf(await rowsOf(pool, 'track_features', [trackId]), null, new Map())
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
export async function drawnOnTheWay(pool: Pool, tiles: SeamapTiles, boatId: string, line: number[][], boat: BoatSize, signal: AbortSignal): Promise<OnTheWayDto> {
  const late = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }))
  const found = await Promise.race([featuresAlong(pool, tiles, line, { planned: true, signal }), late])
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
  return { ...dtoOf(rows, boat.airHeight, await closuresFor(pool, rows)), rocks: rocksOf(rows, boat.draft), land: landOf(rows), breakwaters: breakwatersOf(rows), areas: areasOf(rows), lanes: lanesOf(rows), fairways: fairwaysOf(rows) }
}

/** The answer when bridges and locks are switched off: only the depths. */
export const WAY_OFF: OnTheWayDto = { status: 'off', ...EMPTY }

/** Each route's fixed bridges lower than the air height (the routes list's warning). */
export async function tooLowCounts(pool: Pool, routeIds: string[], airHeight: number | null): Promise<Map<string, number>> {
  const counts = new Map<string, number>(routeIds.map((id) => [id, 0]))
  if (airHeight === null || !routeIds.length) return counts
  for (const r of await rowsOf(pool, 'route_features', routeIds, 'bridge')) {
    if (!r.hidden && bridge(r, airHeight, new Map()).verdict === 'tooLow') counts.set(r.owner_id, (counts.get(r.owner_id) ?? 0) + 1)
  }
  return counts
}

/** How much of each route crosses land (m; the routes list's warning, 0.33); none when it does not. */
export async function landLengths(pool: Pool, routeIds: string[]): Promise<Map<string, number>> {
  const { rows } = await pool.query<{ id: string; metres: number }>(
    `SELECT route_id::text AS id, sum((details->>'length')::float8) AS metres FROM route_features WHERE route_id = ANY($1::bigint[]) AND kind = 'land' GROUP BY route_id`,
    [routeIds],
  )
  return new Map(rows.map((r) => [r.id, Math.round(r.metres)]))
}

/** How many breakwaters each route crosses (the routes list's warning, 2026-12-25); none when it does not. */
export async function breakwaterCounts(pool: Pool, routeIds: string[]): Promise<Map<string, number>> {
  const { rows } = await pool.query<{ id: string; n: number }>(
    `SELECT route_id::text AS id, count(*)::int AS n FROM route_features WHERE route_id = ANY($1::bigint[]) AND kind = 'breakwater' GROUP BY route_id`,
    [routeIds],
  )
  return new Map(rows.map((r) => [r.id, r.n]))
}
