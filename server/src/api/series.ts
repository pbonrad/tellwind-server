import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'

export const MAX_PATHS = 20
const PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/

/**
 * Angles in rad, whose average must be circular (350° and 10° average to 0°, not 180°).
 * 'unsigned': 0…2π (headings, course, wind direction); 'signed': −π…π (wind angles, port negative).
 */
export function angleKind(path: string): 'unsigned' | 'signed' | undefined {
  if (/^navigation\.(headingTrue|headingMagnetic|courseOverGroundTrue|courseOverGroundMagnetic)$/.test(path)) return 'unsigned'
  if (/^environment\.wind\.(directionTrue|directionMagnetic)$/.test(path)) return 'unsigned'
  if (/^environment\.wind\.(angleApparent|angleTrueWater|angleTrueGround)$/.test(path)) return 'signed'
  return undefined
}

export function parsePaths(raw: string | undefined): string[] {
  const paths = [...new Set((raw ?? '').split(',').map((p) => p.trim()).filter(Boolean))]
  if (paths.length === 0 || paths.length > MAX_PATHS) {
    throw new HttpError(400, 'bad_request', `paths: 1–${MAX_PATHS} comma-separated Signal K paths`)
  }
  for (const p of paths) {
    if (!PATH.test(p)) throw new HttpError(400, 'bad_request', `paths: invalid path ${p}`)
    if (p === 'navigation.position') throw new HttpError(400, 'bad_request', 'paths: positions are served as track geometry')
  }
  return paths
}

export interface SeriesDto {
  from: string
  to: string
  bucketSeconds: number
  ts: string[]
  /** Linear paths: the interval (or bucket) average; angles: the circular mean. */
  values: Record<string, Array<number | null>>
  /** Linear paths only: lowest and highest value within each interval (or bucket). */
  min: Record<string, Array<number | null>>
  max: Record<string, Array<number | null>>
  /**
   * Where the boat was, aligned with `ts` (0.17: a chart's crosshair shown on the map): the record's own fix, or a
   * bucket's first; [latitude, longitude], null without a good fix (none, or a GPS glitch).
   */
  positions: Array<[number, number] | null>
}

/** Bucket width giving at most `maxPoints` buckets, rounded up to whole minutes. */
export function bucketSecondsFor(from: Date, to: Date, maxPoints: number): number {
  const seconds = Math.ceil((to.getTime() - from.getTime()) / 1000 / maxPoints)
  return Math.max(60, Math.ceil(seconds / 60) * 60)
}

/**
 * Values of records (schemaVersion 2) over [from, to). As recorded when they fit in `maxPoints`,
 * else combined into equal time buckets: linear avg weighted by `n`, min of the mins, max of the
 * maxes; angles as the mean of unit vectors weighted by `n · (1 − spread)`.
 */
export async function getSeries(
  pool: Pool,
  boatId: string,
  from: Date,
  to: Date,
  paths: string[],
  maxPoints: number,
): Promise<SeriesDto> {
  const count = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM records WHERE boat_id = $1 AND ts >= $2 AND ts < $3 AND NOT is_hidden(boat_id, ts)',
    [boatId, from, to],
  )
  const raw = count.rows[0]!.n <= maxPoints
  const bucketSeconds = raw ? 0 : bucketSecondsFor(from, to, maxPoints)

  // Paths are bind parameters ($4, $5, …), never spliced into the SQL.
  const part = (i: number, key: string) =>
    `CASE WHEN jsonb_typeof(data->$${i + 4}->'${key}') = 'number' THEN (data->$${i + 4}->>'${key}')::float8 END`
  const columns: string[] = []
  paths.forEach((p, i) => {
    const kind = angleKind(p)
    if (kind) {
      if (raw) {
        columns.push(`${part(i, 'mean')} AS v${i}`)
        return
      }
      const w = `coalesce(${part(i, 'n')}, 1) * (1 - coalesce(${part(i, 'spread')}, 0))`
      const mean = `atan2(sum(${w} * sin(${part(i, 'mean')})), sum(${w} * cos(${part(i, 'mean')})))`
      // atan2 gives −π…π; unsigned angles are mapped back to 0…2π
      columns.push(kind === 'signed' ? `${mean} AS v${i}` : `${mean} - 2 * pi() * floor(${mean} / (2 * pi())) AS v${i}`)
      return
    }
    if (raw) {
      columns.push(`${part(i, 'avg')} AS v${i}`, `${part(i, 'min')} AS lo${i}`, `${part(i, 'max')} AS hi${i}`)
      return
    }
    const n = `coalesce(${part(i, 'n')}, 1)`
    columns.push(
      `sum(${part(i, 'avg')} * ${n}) / nullif(sum(CASE WHEN ${part(i, 'avg')} IS NOT NULL THEN ${n} END), 0) AS v${i}`,
      `min(${part(i, 'min')}) AS lo${i}`,
      `max(${part(i, 'max')}) AS hi${i}`,
    )
  })
  const good = 'position IS NOT NULL AND NOT position_outlier'
  if (raw) columns.push(`CASE WHEN ${good} THEN ST_Y(position::geometry) END AS lat`, `CASE WHEN ${good} THEN ST_X(position::geometry) END AS lon`)
  else
    columns.push(
      `(array_agg(ST_Y(position::geometry) ORDER BY ts) FILTER (WHERE ${good}))[1] AS lat`,
      `(array_agg(ST_X(position::geometry) ORDER BY ts) FILTER (WHERE ${good}))[1] AS lon`,
    )
  const sql = raw
    ? `SELECT ts, ${columns.join(', ')} FROM records WHERE boat_id = $1 AND ts >= $2 AND ts < $3
         AND NOT is_hidden(boat_id, ts) ORDER BY ts`
    : `SELECT date_bin(make_interval(secs => ${bucketSeconds}), ts, $2) AS ts, ${columns.join(', ')}
         FROM records WHERE boat_id = $1 AND ts >= $2 AND ts < $3 AND NOT is_hidden(boat_id, ts)
        GROUP BY 1 ORDER BY 1`
  const { rows } = await pool.query<Record<string, unknown> & { ts: Date }>(sql, [boatId, from, to, ...paths])

  const column = (name: string) => rows.map((r) => (r[name] as number | null) ?? null)
  const values: SeriesDto['values'] = {}
  const min: SeriesDto['min'] = {}
  const max: SeriesDto['max'] = {}
  paths.forEach((p, i) => {
    values[p] = column(`v${i}`)
    if (!angleKind(p)) {
      min[p] = column(`lo${i}`)
      max[p] = column(`hi${i}`)
    }
  })
  const positions = rows.map((r) => (r.lat == null || r.lon == null ? null : ([r.lat as number, r.lon as number] as [number, number])))
  return { from: from.toISOString(), to: to.toISOString(), bucketSeconds, ts: rows.map((r) => r.ts.toISOString()), values, min, max, positions }
}
