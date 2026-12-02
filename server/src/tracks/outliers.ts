import type pg from 'pg'
import type { Pool } from '../db.ts'
import { haversine, type LatLon } from './geo.ts'
import { KNOT } from './params.ts'

/**
 * GPS glitches: a fix that is suddenly far away (often on land) and then back. A fix is an
 * outlier when reaching it from the last good fix would need more than `maxSpeed`, and one of
 * the next `lookahead` fixes contradicts it: reachable from the last good fix, but not from the
 * jump (the track "comes back").
 * If none comes back, the boat really is elsewhere (data gap, trailer): the new fix is accepted.
 * The newest fixes cannot be judged yet: an implausible one is an outlier until later fixes show
 * otherwise (so live views never show a jump).
 */
export interface OutlierParams {
  /** Fastest plausible speed over ground, m/s. */
  maxSpeed: number
  /** Allowance for GPS jitter between close fixes, m. */
  slack: number
  /** Fixes to look ahead for the track coming back. */
  lookahead: number
}

export const outlierParams = (maxSpeedKnots = 25): OutlierParams => ({ maxSpeed: maxSpeedKnots * KNOT, slack: 200, lookahead: 5 })
export const DEFAULT_OUTLIER_PARAMS = outlierParams()

export interface Fix extends LatLon {
  ts: number
}

const plausible = (a: Fix, b: Fix, p: OutlierParams) => haversine(a, b) <= p.maxSpeed * ((b.ts - a.ts) / 1000) + p.slack

/**
 * Outlier flags for time-ordered fixes. `anchor` is the last good fix before them (if any);
 * `atEnd`: the fixes end with the boat's newest one (missing lookahead then means "not yet known").
 */
export function classifyOutliers(fixes: Fix[], p: OutlierParams, opts: { anchor?: Fix; atEnd?: boolean } = {}): boolean[] {
  const flags: boolean[] = []
  let good = opts.anchor
  for (let i = 0; i < fixes.length; i++) {
    const f = fixes[i]!
    if (!good || plausible(good, f, p)) {
      flags.push(false)
      good = f
      continue
    }
    const ahead = fixes.slice(i + 1, i + 1 + p.lookahead)
    // a later fix contradicts the jump: reachable from the last good fix, but not from the jump
    // (just "reachable from the last good fix" would let anything through as time passes)
    const comesBack = ahead.some((n) => plausible(good!, n, p) && !plausible(f, n, p))
    const undecided = ahead.length < p.lookahead && opts.atEnd
    if (comesBack || undecided) {
      flags.push(true)
    } else {
      flags.push(false) // the boat really moved: start again from here
      good = f
    }
  }
  return flags
}

/**
 * (Re)classifies a boat's positions from `from` to `to` in the database, including the last
 * `lookahead` fixes before `from` (their verdict may depend on the new ones). Must run inside a
 * transaction. Returns the earliest time whose flag changed, if any (for the track rebuild).
 */
export async function classifyPositions(
  client: pg.PoolClient,
  boatId: string,
  from: Date,
  to: Date,
  p: OutlierParams,
): Promise<Date | undefined> {
  const before = await client.query<{ ts: Date }>(
    `SELECT ts FROM records WHERE boat_id = $1 AND position IS NOT NULL AND ts < $2 ORDER BY ts DESC LIMIT $3`,
    [boatId, from, p.lookahead],
  )
  const start = before.rows.at(-1)?.ts ?? from
  const anchorRow = await client.query<{ ts: Date; lat: number; lon: number }>(
    `SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon FROM records
      WHERE boat_id = $1 AND position IS NOT NULL AND NOT position_outlier AND ts < $2 ORDER BY ts DESC LIMIT 1`,
    [boatId, start],
  )
  const { rows } = await client.query<{ ts: Date; lat: number; lon: number; position_outlier: boolean }>(
    `(SELECT ts, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lon, position_outlier FROM records
       WHERE boat_id = $1 AND position IS NOT NULL AND ts >= $2 AND ts <= $3)
     UNION ALL
     (SELECT ts, ST_Y(position::geometry), ST_X(position::geometry), position_outlier FROM records
       WHERE boat_id = $1 AND position IS NOT NULL AND ts > $3 ORDER BY ts LIMIT $4 + 1)
     ORDER BY ts`,
    [boatId, start, to, p.lookahead],
  )
  const inWindow = rows.filter((r) => r.ts <= to).length
  const atEnd = rows.length - inWindow <= p.lookahead // fewer than lookahead + 1 after the window
  const a = anchorRow.rows[0]
  const fixes = rows.map((r) => ({ ts: r.ts.getTime(), lat: r.lat, lon: r.lon }))
  const flags = classifyOutliers(fixes, p, { ...(a ? { anchor: { ts: a.ts.getTime(), lat: a.lat, lon: a.lon } } : {}), atEnd })

  const set: Date[] = []
  const clear: Date[] = []
  rows.forEach((r, i) => {
    // fixes after the window have a cut-off look-ahead: only judged here when they are the newest
    if (r.ts > to && !atEnd) return
    if (flags[i] !== r.position_outlier) (flags[i] ? set : clear).push(r.ts)
  })
  if (set.length) {
    await client.query('UPDATE records SET position_outlier = true WHERE boat_id = $1 AND ts = ANY($2::timestamptz[])', [boatId, set])
  }
  if (clear.length) {
    await client.query('UPDATE records SET position_outlier = false WHERE boat_id = $1 AND ts = ANY($2::timestamptz[])', [boatId, clear])
  }
  const changed = [...set, ...clear].sort((x, y) => x.getTime() - y.getTime())
  return changed[0]
}

/**
 * Checks all existing positions once per setting (e.g. after the upgrade that introduced the
 * check, or a new MAX_SPEED_KN) and rebuilds the tracks of boats where something changed.
 */
export async function checkAllPositions(
  pool: Pool,
  p: OutlierParams,
  rebuild: (client: pg.PoolClient, boatId: string, from: Date, to: Date) => Promise<unknown>,
  withLock: <T>(pool: Pool, boatId: string, fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>,
): Promise<number> {
  const job = `position-outliers:v1:${p.maxSpeed.toFixed(4)}`
  const done = await pool.query('SELECT 1 FROM maintenance WHERE name = $1', [job])
  if (done.rowCount) return 0
  const { rows: boats } = await pool.query<{ id: string; min: Date | null; max: Date | null }>(
    'SELECT b.id::text, min(r.ts) AS min, max(r.ts) AS max FROM boats b LEFT JOIN records r ON r.boat_id = b.id GROUP BY b.id',
  )
  let changedBoats = 0
  for (const b of boats) {
    if (!b.min || !b.max) continue
    const changed = await withLock(pool, b.id, async (client) => {
      const first = await classifyPositions(client, b.id, b.min!, b.max!, p)
      if (first) await rebuild(client, b.id, first, b.max!)
      return first !== undefined
    })
    if (changed) changedBoats++
  }
  await pool.query('INSERT INTO maintenance (name) VALUES ($1) ON CONFLICT DO NOTHING', [job])
  return changedBoats
}
