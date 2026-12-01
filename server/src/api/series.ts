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
  values: Record<string, Array<number | null>>
}

/** Bucket width giving at most `maxPoints` buckets, rounded up to whole minutes. */
export function bucketSecondsFor(from: Date, to: Date, maxPoints: number): number {
  const seconds = Math.ceil((to.getTime() - from.getTime()) / 1000 / maxPoints)
  return Math.max(60, Math.ceil(seconds / 60) * 60)
}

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
  const num = (i: number) => `CASE WHEN jsonb_typeof(data->$${i + 4}) = 'number' THEN (data->>$${i + 4})::float8 END`
  const columns = paths.map((p, i) => {
    if (raw) return `${num(i)} AS v${i}`
    const kind = angleKind(p)
    if (kind) {
      const mean = `atan2(avg(sin(${num(i)})), avg(cos(${num(i)})))`
      // atan2 gives −π…π; unsigned angles are mapped back to 0…2π
      return kind === 'signed' ? `${mean} AS v${i}` : `${mean} - 2 * pi() * floor(${mean} / (2 * pi())) AS v${i}`
    }
    return `avg(${num(i)}) AS v${i}`
  })
  const sql = raw
    ? `SELECT ts, ${columns.join(', ')} FROM records WHERE boat_id = $1 AND ts >= $2 AND ts < $3
         AND NOT is_hidden(boat_id, ts) ORDER BY ts`
    : `SELECT date_bin(make_interval(secs => ${bucketSeconds}), ts, $2) AS ts, ${columns.join(', ')}
         FROM records WHERE boat_id = $1 AND ts >= $2 AND ts < $3 AND NOT is_hidden(boat_id, ts)
        GROUP BY 1 ORDER BY 1`
  const { rows } = await pool.query<Record<string, unknown> & { ts: Date }>(sql, [boatId, from, to, ...paths])

  const values: SeriesDto['values'] = {}
  paths.forEach((p, i) => {
    values[p] = rows.map((r) => (r[`v${i}`] as number | null) ?? null)
  })
  return { from: from.toISOString(), to: to.toISOString(), bucketSeconds, ts: rows.map((r) => r.ts.toISOString()), values }
}
