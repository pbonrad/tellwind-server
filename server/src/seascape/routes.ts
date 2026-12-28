import type { Pool } from '../db.ts'
import { distances, part } from '../geo/line.ts'
import { believed, BERTH_M, BESIDE_M, JOIN_M, OUTER_M, stretches, unsureAt, type Beside, type Depths, type DepthSamples, type Stretch } from './along.ts'
import { highWaterRise } from './datum.ts'

/**
 * Depths along planned routes (release 0.33), beside their bridges and locks: worked out by the worker once per line
 * and kept in `route_depths` as they are; what is tight or too shallow follows from the boat's draft as it is now, on
 * reading. A line being drawn is worked out at once and stored nowhere.
 */
export interface DepthDto {
  id: string
  /** tide: too shallow at the lowest tide, enough at an ordinary high water (a line being drawn or suggested). */
  kind: Stretch['kind'] | 'tide'
  /** From the route's start along its line to where it begins (m), and how long it is. */
  distance: number
  length: number
  /** Least depth at the lowest tide (m, 0 or less: falls dry), at an ordinary high water with `highWater`, and where. */
  depth: number
  /** Half of the stretch is deeper than this (m). */
  usual: number
  position: { latitude: number; longitude: number }
  /** The stretch's line. */
  line: [number, number][]
  highWater?: true
  /** kind tide: how much of it is needed (m). */
  tide?: number
}

export interface RouteDepths {
  /** no_draft: worked out, but the boat's draft is not known; failed: tiles out of reach (a line being drawn). */
  status: 'ready' | 'pending' | 'no_draft' | 'failed'
  stretches: DepthDto[]
  /** How much of the line has no depth (m). */
  noDepth: number
  /** How much of it is too shallow (m). */
  tooShallow: number
  /** A line being drawn or suggested, judged at high water: how much higher than at the lowest tide the water has to stand (m); null: no more. */
  tide?: number | null
}

const empty = (status: RouteDepths['status']): RouteDepths => ({ status, stretches: [], noDepth: 0, tooShallow: 0 })
const round = (v: number, digits: number) => Number(v.toFixed(digits))
const lengthOf = (list: Stretch[]) => list.reduce((sum, s) => (s.kind === 'shallow' ? sum + s.to - s.from : sum), 0)

/** The locks, bridges and end harbours beside which too little water is not believed, from what a line passes. */
export const besideOf = (way: { locks: { distance: number }[]; bridges: { distance: number }[]; harbours: { distance: number; end?: 'start' | 'end'; within?: number }[] }): Beside[] => [
  ...way.locks.map((l) => ({ at: l.distance, reach: BESIDE_M.lock, outer: OUTER_M })),
  ...way.bridges.map((b) => ({ at: b.distance, reach: BESIDE_M.bridge })),
  // 500 m from where the line leaves the harbour, not from the berth (2026-12-26, Seaport Marina, IJmuiden: its entrance is 510 m from one)
  ...way.harbours.map(({ distance, end, within = 0 }) => ({ at: distance + ((end === 'end' ? -1 : 1) * within) / 2, reach: BESIDE_M.harbour + within / 2, harbour: true as const })),
]
/** The same of routes, in SQL: `r` is the route. */
const WITHIN = "coalesce((f.details->>'within')::float8, 0)"
const BESIDE = `(SELECT coalesce(json_agg(CASE f.kind
                     WHEN 'lock' THEN json_build_object('at', f.distance_m, 'reach', ${BESIDE_M.lock}, 'outer', ${OUTER_M})
                     WHEN 'harbour' THEN json_build_object('at', f.distance_m + CASE f.details->>'end' WHEN 'end' THEN -0.5 ELSE 0.5 END * ${WITHIN}, 'reach', ${BESIDE_M.harbour} + ${WITHIN} / 2, 'harbour', true)
                     ELSE json_build_object('at', f.distance_m, 'reach', ${BESIDE_M.bridge}) END), '[]')
                   FROM route_features f WHERE f.route_id = r.id AND f.kind IN ('lock', 'bridge', 'harbour')) AS beside`

/** What is tight or too shallow along a line, from its samples. */
export function depthsOf(samples: DepthSamples, line: number[][], draft: number | null, beside: Beside[] = []): RouteDepths {
  // without a draft everything counts as deep: only what is not known is left
  const { stretches: list, noDepth } = stretches(samples, draft ?? -1000, beside)
  const along = distances(line)
  const seen = new Map<string, number>()
  /** Stays while the line behind it is moved; the same place passed twice gets a number. */
  const idOf = (kind: string, lon: number, lat: number) => {
    const id = `${kind}:${lon.toFixed(4)},${lat.toFixed(4)}`
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return n === 1 ? id : `${id}:${n}`
  }
  return {
    status: draft === null ? 'no_draft' : 'ready',
    noDepth: Math.round(noDepth),
    tooShallow: Math.round(lengthOf(list)),
    stretches: list.map((s) => {
      const [lon, lat] = part(line, along, s.depthAt, s.depthAt)[0]!
      return {
        id: idOf(s.kind, lon, lat),
        kind: s.kind,
        distance: s.from,
        length: s.to - s.from,
        depth: round(s.depth, 2),
        usual: round(s.usual, 2),
        position: { latitude: round(lat, 6), longitude: round(lon, 6) },
        line: part(line, along, s.from, s.to).map(([x, y]) => [round(x, 6), round(y, 6)]),
      }
    }),
  }
}

/** How much higher (cm) the water stands at high water than a depth at the lowest tide says, by its uncertainty; 0: no tide. */
export type RiseAt = (lat: number, lon: number, uncertainty: number) => number

/**
 * The same of a line being drawn or suggested (owner, 2026-12-27: whether it can be sailed at all, not at every tide): where there is a tide,
 * at the highest water of the coming week by the gauges (`riseAt`, planned/water.ts `highestWater`), else at an ordinary high water. The berth is
 * left out, as for a saved route (owner, 2026-12-28: red while planning, gone once saved). Too shallow is only what is so even then; what the tide solves says how much of it is needed, and tight
 * water there is none. Nothing says that there is enough at one departure for all of them: that is the saved route's (planned/water.ts).
 */
export function depthsAtHighWater(samples: DepthSamples, line: number[][], draft: number | null, beside: Beside[] = [], riseAt: RiseAt = highWaterRise): RouteDepths {
  const low = depthsOf(samples, line, draft, beside)
  if (draft === null) return { ...low, tide: null }
  const { length, depths, uncertainty } = samples
  const need = Math.round(draft * 100)
  const step = depths.length > 1 ? length / (depths.length - 1) : 0
  const along = distances(line)
  const believes = believed(samples, draft, beside)
  const counts = (i: number) => believes(i) && i * step >= BERTH_M && length - i * step >= BERTH_M
  const unsure = unsureAt(samples, draft, beside)
  const rise = depths.map((d, i) => {
    if (d === null || !counts(i)) return 0
    const [lon, lat] = part(line, along, i * step, i * step)[0]!
    return riseAt(lat!, lon!, uncertainty[i]!)
  })
  /** The stretches of some samples alone: `depth` gives theirs (cm), null leaves one out. */
  const only = (depth: (d: number, i: number) => number | null) =>
    depthsOf({ length, uncertainty, depths: depths.map((d, i) => (d === null || !counts(i) ? null : (depth(d, i) ?? DEEP))) }, line, draft).stretches
  const high = (d: number, i: number) => d + rise[i]!
  const marks = only((d, i) => (unsure[i] || (rise[i] && high(d, i) >= need) ? null : high(d, i))).map((s) => (riseIn(s) ? { ...s, highWater: true as const } : s))
  const shallow = marks.filter((s) => s.kind === 'shallow')
  const doubtful = only((d, i) => (unsure[i] && high(d, i) < need ? high(d, i) : null)).filter((s) => s.kind === 'shallow').map((s) => ({ ...s, id: `unsure:${s.id}`, kind: 'unsure' as const }))
  const solved = only((d, i) => (!unsure[i] && rise[i] && d < need && high(d, i) >= need ? d : null)).filter((s) => s.kind === 'shallow')
  // the slopes of a shoal that stays too shallow are no news of their own
  const slope = (s: DepthDto) => shallow.some((r) => s.distance - (r.distance + r.length) < JOIN_M && r.distance - (s.distance + s.length) < JOIN_M)
  const tide = solved.filter((s) => !slope(s)).map((s) => ({ ...s, id: `tide:${s.id}`, kind: 'tide' as const, tide: needed(draft, s.depth) }))
  return {
    ...low,
    stretches: [...marks, ...doubtful, ...tide].sort((a, b) => a.distance - b.distance),
    tooShallow: shallow.reduce((sum, s) => sum + Math.round(s.length), 0),
    tide: solved.length ? needed(draft, Math.min(...solved.map((s) => s.depth))) : null,
  }

  function riseIn(s: DepthDto) {
    return rise.some((r, i) => r > 0 && i * step >= s.distance && i * step <= s.distance + s.length)
  }
}
/** Deeper than any draft needs (cm). */
const DEEP = 100_000
/** How much tide a depth at the lowest tide needs (m): rather a little more than too little. */
const needed = (draft: number, depth: number) => Math.ceil((draft - depth) * 10 - 1e-6) / 10

interface Row {
  id: string
  length_m: number
  depths: (number | null)[]
  uncertainty: number[]
  marked: boolean[]
  sounded: boolean[]
  beside: Beside[]
}
const samplesOf = (r: Row): DepthSamples => ({ length: r.length_m, depths: r.depths, uncertainty: r.uncertainty, marked: r.marked, sounded: r.sounded })

/** A route's depths as they were worked out; null until the worker has looked at its line as it is. */
export async function storedDepths(pool: Pool, routeId: string): Promise<{ samples: DepthSamples; line: number[][]; beside: Beside[] } | null> {
  const { rows } = await pool.query<Row & { line: { coordinates: number[][] } }>(
    `SELECT r.id::text, d.length_m, d.depths, d.uncertainty, d.marked, d.sounded, ${BESIDE}, ST_AsGeoJSON(r.geom::geometry, 7)::json AS line
       FROM planned_routes r JOIN route_depths d ON d.route_id = r.id AND d.geom_hash = r.geom_hash WHERE r.id = $1`,
    [routeId],
  )
  const row = rows[0]
  return row ? { samples: samplesOf(row), line: row.line.coordinates, beside: row.beside } : null
}

/** A route's tight and too shallow stretches; pending until they are worked out. */
export async function routeDepths(pool: Pool, routeId: string, draft: number | null): Promise<RouteDepths> {
  const stored = await storedDepths(pool, routeId)
  return stored ? depthsOf(stored.samples, stored.line, draft, stored.beside) : empty('pending')
}

/** How much of each route is too shallow (m), for the routes list; none without a draft. */
export async function shallowParts(pool: Pool, routeIds: string[], draft: number | null): Promise<Map<string, number>> {
  if (draft === null || !routeIds.length) return new Map()
  // most routes have none: their samples stay in the database
  const { rows } = await pool.query<Row>(
    `SELECT r.id::text, d.length_m, d.depths, d.uncertainty, d.marked, d.sounded, ${BESIDE}
       FROM planned_routes r JOIN route_depths d ON d.route_id = r.id AND d.geom_hash = r.geom_hash
      WHERE r.id = ANY($1::bigint[]) AND (SELECT min(v) FROM unnest(d.depths) AS v) < $2`,
    [routeIds, Math.round(draft * 100)],
  )
  return new Map(rows.map((r) => [r.id, Math.round(lengthOf(stretches(samplesOf(r), draft, r.beside).stretches))]))
}

/** The depths of a line being drawn, `beside` once its locks and bridges are known (none when they cannot be had): pending once `signal` is aborted, failed (and `onError`) when tiles are out of reach. */
export async function drawnDepths(depths: Depths, line: number[][], draft: number | null, way: Promise<Parameters<typeof besideOf>[0]>, signal: AbortSignal, onError: (err: Error) => void, highest?: (samples: DepthSamples) => Promise<RiseAt>): Promise<RouteDepths> {
  const late = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }))
  try {
    const samples = await Promise.race([depths.along(line, signal), late])
    if (!samples) return empty('pending')
    const beside = await way.then(besideOf, () => [])
    const riseAt = highest && (await Promise.race([highest(samples), late]))
    if (riseAt === null) return empty('pending')
    return depthsAtHighWater(samples, line, draft, beside, riseAt)
  } catch (err) {
    if (signal.aborted) return empty('pending')
    onError(err as Error)
    return empty('failed')
  }
}

/** Works out the depths of routes without them or with a changed line, at most `limit`. Returns the boats changed. */
export async function checkPendingDepths(pool: Pool, depths: Depths, limit = 5): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; boat_id: string; hash: string; line: { coordinates: number[][] } }>(
    `SELECT r.id::text, r.boat_id::text, r.geom_hash AS hash, ST_AsGeoJSON(r.geom::geometry, 7)::json AS line
       FROM planned_routes r LEFT JOIN route_depths d ON d.route_id = r.id
      WHERE d.geom_hash IS DISTINCT FROM r.geom_hash OR d.retry_at < now() ORDER BY r.updated_at, r.id LIMIT $1`,
    [limit],
  )
  const boats = new Set<string>()
  for (const r of rows) {
    const s = await depths.along(r.line.coordinates)
    // only for the line it was worked out for; the route may be gone or changed meanwhile (then it is still due)
    await pool.query(
      `INSERT INTO route_depths (route_id, geom_hash, length_m, depths, uncertainty, marked, retry_at, sounded)
       SELECT id, geom_hash, $3, $4::smallint[], $5::smallint[], $6::boolean[], CASE WHEN $7 THEN now() + interval '1 hour' END, $8::boolean[] FROM planned_routes WHERE id = $1 AND geom_hash = $2 FOR SHARE
       ON CONFLICT (route_id) DO UPDATE SET geom_hash = EXCLUDED.geom_hash, length_m = EXCLUDED.length_m,
              depths = EXCLUDED.depths, uncertainty = EXCLUDED.uncertainty, marked = EXCLUDED.marked, retry_at = EXCLUDED.retry_at, sounded = EXCLUDED.sounded, checked_at = now()`,
      [r.id, r.hash, s.length, s.depths, s.uncertainty, s.marked ?? [], s.incomplete ?? false, s.sounded ?? []],
    )
    boats.add(r.boat_id)
  }
  return [...boats]
}
