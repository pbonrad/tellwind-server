import type { Pool } from '../db.ts'
import type { BridgeDetails, HarbourDetails } from '../seamap/features.ts'

/**
 * What a planned route passes (release 0.22, the route page's "On the way" tab): its bridges and locks, and the
 * harbours at its start and end, from `route_features` (worked out by the worker, seamap/features.ts). Each bridge's verdict is worked out on reading,
 * against the boat's air height as it is now:
 * - fits: its clearance (closed) is at least the air height
 * - mustOpen: lower, but it opens
 * - tooLow: lower, and fixed (owner's decision: a warning on the route page and in the routes list)
 * - unknown: no air height, no clearance, or lower and not known whether it opens
 */
export type Verdict = 'fits' | 'mustOpen' | 'tooLow' | 'unknown'

export interface BridgeDto {
  id: string
  name: string | null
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

export interface OnTheWayDto {
  status: 'pending' | 'ready'
  bridges: BridgeDto[]
  locks: LockDto[]
  harbours: HarbourDto[]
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
  route_id: string
  kind: 'bridge' | 'lock' | 'harbour'
  osm_id: string | null
  name: string | null
  lat: number
  lon: number
  distance_m: number
  details: Partial<BridgeDetails> & Partial<Pick<HarbourDetails, 'end'>>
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
    name: r.name,
    position: { latitude: r.lat, longitude: r.lon },
    distance: r.distance_m,
    osmId: r.osm_id === null ? null : Number(r.osm_id),
    ...d,
    verdict: verdictOf(d, airHeight),
  }
}

async function rowsOf(pool: Pool, routeIds: string[], kind?: 'bridge'): Promise<Row[]> {
  const { rows } = await pool.query<Row>(
    `SELECT id::text, route_id::text, kind, osm_id::text, name, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, distance_m, details
       FROM route_features WHERE route_id = ANY($1::bigint[]) ${kind ? 'AND kind = $2' : ''} ORDER BY route_id, distance_m, id`,
    kind ? [routeIds, kind] : [routeIds],
  )
  return rows
}

/** A route's bridges and locks in route order; pending while the worker has not looked yet. */
export async function onTheWay(pool: Pool, routeId: string, airHeight: number | null): Promise<OnTheWayDto> {
  const { rows } = await pool.query<{ checked: boolean }>('SELECT features_checked_at IS NOT NULL AS checked FROM planned_routes WHERE id = $1', [routeId])
  if (!rows[0]?.checked) return { status: 'pending', bridges: [], locks: [], harbours: [], tooLow: 0 }
  const features = await rowsOf(pool, [routeId])
  const bridges = features.filter((r) => r.kind === 'bridge').map((r) => bridge(r, airHeight))
  const locks = features.filter((r) => r.kind === 'lock').map((r) => ({ id: r.id, name: r.name, position: { latitude: r.lat, longitude: r.lon }, distance: r.distance_m }))
  const harbours = features
    .filter((r) => r.kind === 'harbour')
    .map((r) => ({
      id: r.id,
      name: r.name,
      category: r.details.category ?? null,
      end: r.details.end === 'end' ? ('end' as const) : ('start' as const),
      position: { latitude: r.lat, longitude: r.lon },
      distance: r.distance_m,
      osmId: r.osm_id === null ? null : Number(r.osm_id),
      osmType: r.details.osmType ?? null,
    }))
    .sort((a, b) => Number(a.end === 'end') - Number(b.end === 'end'))
  return { status: 'ready', bridges, locks, harbours, tooLow: bridges.filter((b) => b.verdict === 'tooLow').length }
}

/** Each route's fixed bridges lower than the air height (the routes list's warning). */
export async function tooLowCounts(pool: Pool, routeIds: string[], airHeight: number | null): Promise<Map<string, number>> {
  const counts = new Map<string, number>(routeIds.map((id) => [id, 0]))
  if (airHeight === null || !routeIds.length) return counts
  for (const r of await rowsOf(pool, routeIds, 'bridge')) {
    if (bridge(r, airHeight).verdict === 'tooLow') counts.set(r.route_id, (counts.get(r.route_id) ?? 0) + 1)
  }
  return counts
}
