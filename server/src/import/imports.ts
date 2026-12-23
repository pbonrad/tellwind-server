import type pg from 'pg'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { insertRecords } from '../ingest/store.ts'
import { avgOf, SCHEMA_VERSION } from '../records.ts'
import { detectTracks, type TrackPoint } from '../tracks/detect.ts'
import type { LatLon } from '../tracks/geo.ts'
import { withTrackLock } from '../tracks/lock.ts'
import { classifyPositions, DEFAULT_OUTLIER_PARAMS, type OutlierParams } from '../tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { rebuildTracks } from '../tracks/rebuild.ts'
import { parseImport, type ImportFormat } from './parse.ts'
import { prepareImport, type PreparedImport } from './prepare.ts'

/** A note about an import's preview; numbers in seconds or counts. */
export type ImportNote =
  | { code: 'no_range' }
  | { code: 'speed_ignored' }
  | { code: 'existing'; count: number }
  | { code: 'nothing' }
  | { code: 'outliers'; count: number }
  | { code: 'spacing'; seconds: number; maxGapSeconds: number }
  | { code: 'thinned'; seconds: number }
  | { code: 'sparse'; seconds: number }

export interface ImportOptions {
  fileName: string
  format?: ImportFormat
  from?: Date
  to?: Date
  /** Length of the records the points are grouped into (seconds; default 300, like the plugin). */
  /** At most one point per this many seconds; 0 = every point; unset = chosen from the file's spacing. */
  minIntervalSeconds?: number
  outliers?: OutlierParams
}

export interface ImportDto {
  id: string
  fileName: string
  format: string
  from: string
  to: string
  points: number
  accepted: number
  duplicates: number
  createdAt: string
}

export interface ImportPreviewDto {
  format: ImportFormat
  fileName: string
  /** Time range of the snapshots that would be imported (null: none). */
  from: string | null
  to: string | null
  points: PreparedImport['counts'] & { alreadyStored: number }
  /** Snapshots already stored (plugin, earlier imports) between `from` and `to`. */
  existingInRange: number
  tracks: PreviewTrack[]
  /** Notes in English (CLI, API docs). */
  warnings: string[]
  /** The same notes as codes with their numbers, for apps that word them in their own language. */
  notes: ImportNote[]
  spacing: PreparedImport['spacing']
}

function read(data: Buffer, opts: ImportOptions) {
  const parsed = parseImport(data, { fileName: opts.fileName, ...(opts.format ? { format: opts.format } : {}) })
  const prepared = prepareImport(parsed.points, parsed.skipped, {
    ...(opts.from ? { from: opts.from } : {}),
    ...(opts.to ? { to: opts.to } : {}),
    ...(opts.minIntervalSeconds !== undefined ? { minIntervalSeconds: opts.minIntervalSeconds } : {}),
    ...(opts.outliers ? { outliers: opts.outliers } : {}),
  })
  return { parsed, prepared }
}

/** At most this many coordinates per preview track (enough for a map). */
const PREVIEW_POINTS = 500

export interface PreviewTrack {
  start: string
  end: string
  distance: number
  durationSeconds: number
  geometry: { type: 'LineString'; coordinates: number[][] }
}

/** The tracks these records alone would make; GPS glitches left out, like the stored tracks will. */
export function previewTracks(records: PreparedImport['records'], opts: { maxPoints?: number; home?: LatLon | null } = {}): PreviewTrack[] {
  const points: TrackPoint[] = records.filter((x) => !x.outlier).map((x) => {
    const p = x.values['navigation.position'] as { latitude: number; longitude: number }
    return { ts: Date.parse(x.ts), lat: p.latitude, lon: p.longitude, sog: avgOf(x.values['navigation.speedOverGround']) }
  })
  return detectTracks(points, DEFAULT_TRACK_PARAMS, { home: opts.home ?? null }).map((t) => {
    const pts = points.slice(t.start, t.end + 1)
    const step = Math.max(1, Math.ceil(pts.length / (opts.maxPoints ?? PREVIEW_POINTS)))
    const coords = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((p) => [p.lon, p.lat])
    return {
      start: new Date(points[t.start]!.ts).toISOString(),
      end: new Date(points[t.end]!.ts).toISOString(),
      distance: t.distance,
      durationSeconds: (points[t.end]!.ts - points[t.start]!.ts) / 1000,
      geometry: { type: 'LineString' as const, coordinates: coords },
    }
  })
}

/** What an import would do, without storing anything. */
export async function previewImport(pool: Pool, boatId: string, data: Buffer, opts: ImportOptions): Promise<ImportPreviewDto> {
  const { parsed, prepared } = read(data, opts)
  const recs = prepared.records
  const first = recs[0]?.ts ?? null
  const last = recs.at(-1)?.ts ?? null

  let alreadyStored = 0
  let existingInRange = 0
  if (first && last) {
    const r = await pool.query<{ stored: number; existing: number }>(
      `SELECT (SELECT count(*)::int FROM records WHERE boat_id = $1 AND ts = ANY($2::timestamptz[])) AS stored,
              (SELECT count(*)::int FROM records WHERE boat_id = $1 AND ts BETWEEN $3 AND $4 AND NOT is_hidden(boat_id, ts)) AS existing`,
      [boatId, recs.map((x) => x.ts), first, last],
    )
    alreadyStored = r.rows[0]!.stored
    existingInRange = r.rows[0]!.existing - alreadyStored
  }

  const tracks = previewTracks(recs)

  const warnings: string[] = []
  const notes: ImportNote[] = []
  const note = (n: ImportNote, text: string) => {
    notes.push(n)
    warnings.push(text)
  }
  if (!opts.from && !opts.to) {
    note({ code: 'no_range' }, 'No time range given: the whole file is imported. Phone trackers also record trips on land; choose the time on board.')
  }
  if (parsed.hadSpeed) note({ code: 'speed_ignored' }, 'Speeds in the file are not used: speed and course are derived from the positions and times.')
  if (existingInRange > 0) {
    note({ code: 'existing', count: existingInRange }, `${existingInRange} record(s) are already stored in this time range (plugin or earlier imports); tracks will be built from both.`)
  }
  if (prepared.counts.kept === 0) note({ code: 'nothing' }, 'Nothing to import: no valid points in the chosen time range.')
  if (prepared.counts.outliers > 0) {
    note({ code: 'outliers', count: prepared.counts.outliers }, `${prepared.counts.outliers} position(s) look like GPS glitches (impossible jumps): left out.`)
  }
  const sp = prepared.spacing
  if (sp.typicalSeconds !== null && prepared.counts.kept > 0) {
    note({ code: 'spacing', seconds: sp.typicalSeconds, maxGapSeconds: sp.maxGapSeconds }, `Points about every ${duration(sp.typicalSeconds)}: speed and course are derived across gaps up to ${duration(sp.maxGapSeconds)}; longer gaps count as the tracker being off.`)
    if (sp.autoThinned) {
      note({ code: 'thinned', seconds: sp.minIntervalSeconds }, `Dense points: one per ${duration(sp.minIntervalSeconds)} is kept, so GPS jitter doesn't show up as speed (minInterval 0 keeps every point).`)
    }
    if (sp.typicalSeconds * 1000 > DEFAULT_TRACK_PARAMS.maxGap) {
      note({ code: 'sparse', seconds: DEFAULT_TRACK_PARAMS.maxGap / 1000 }, `Points are more than ${duration(DEFAULT_TRACK_PARAMS.maxGap / 1000)} apart: tracks split at such gaps, so a trip may become several tracks.`)
    }
  }

  return {
    format: parsed.format,
    fileName: opts.fileName,
    from: first,
    to: last,
    points: { ...prepared.counts, alreadyStored },
    existingInRange,
    tracks,
    warnings,
    notes,
    spacing: sp,
  }
}

/** "4 min", "1.5 h", "10 s" */
function duration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`
  return `${Math.round(seconds / 360) / 10} h`
}

const COLUMNS = `id::text, file_name AS "fileName", format, from_ts, to_ts, point_count AS points, accepted, duplicates, created_at`

interface Row {
  id: string
  fileName: string
  format: string
  from_ts: Date
  to_ts: Date
  points: number
  accepted: number
  duplicates: number
  created_at: Date
}

const dto = (r: Row): ImportDto => ({
  id: r.id,
  fileName: r.fileName,
  format: r.format,
  from: r.from_ts.toISOString(),
  to: r.to_ts.toISOString(),
  points: r.points,
  accepted: r.accepted,
  duplicates: r.duplicates,
  createdAt: r.created_at.toISOString(),
})

/**
 * Stores records as one import (undoable as a whole), inside the caller's transaction. Existing timestamps are
 * skipped. Tracks follow through the background worker.
 */
export async function storeImport(
  client: pg.PoolClient,
  boatId: string,
  opts: { fileName: string; format: string; records: PreparedImport['records']; outliers?: OutlierParams },
): Promise<ImportDto> {
  const recs = opts.records
  if (recs.length === 0) throw new HttpError(422, 'unprocessable', 'Nothing to import: no valid points in the chosen time range')
  const from = recs[0]!.ts
  const to = recs.at(-1)!.ts
  const imp = await client.query<{ id: string }>(
    `INSERT INTO imports (boat_id, file_name, format, from_ts, to_ts, point_count, accepted, duplicates)
     VALUES ($1, $2, $3, $4, $5, $6, 0, 0) RETURNING id::text`,
    [boatId, opts.fileName, opts.format, from, to, recs.length],
  )
  const importId = imp.rows[0]!.id
  const batch = await client.query<{ id: string }>(
    `INSERT INTO ingest_batches (boat_id, api_key_id, sent_at, schema_version, record_count, accepted, duplicates, min_ts, max_ts, import_id)
     VALUES ($1, NULL, now(), ${SCHEMA_VERSION}, $2, 0, 0, $3, $4, $5) RETURNING id::text`,
    [boatId, recs.length, from, to, importId],
  )
  const accepted = await insertRecords(
    client,
    boatId,
    batch.rows[0]!.id,
    recs.map(({ outlier: _outlier, ...record }) => record),
  )
  await classifyPositions(client, boatId, new Date(from), new Date(to), opts.outliers ?? DEFAULT_OUTLIER_PARAMS)
  await client.query('UPDATE ingest_batches SET accepted = $2, duplicates = $3 WHERE id = $1', [batch.rows[0]!.id, accepted, recs.length - accepted])
  const { rows } = await client.query<Row>(`UPDATE imports SET accepted = $2, duplicates = $3 WHERE id = $1 RETURNING ${COLUMNS}`, [
    importId,
    accepted,
    recs.length - accepted,
  ])
  return dto(rows[0]!)
}

/** Stores the snapshots of a file in one transaction, as one import. */
export async function runImport(pool: Pool, boatId: string, data: Buffer, opts: ImportOptions): Promise<ImportDto> {
  const { parsed, prepared } = read(data, opts)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const stored = await storeImport(client, boatId, {
      fileName: opts.fileName,
      format: parsed.format,
      records: prepared.records,
      ...(opts.outliers ? { outliers: opts.outliers } : {}),
    })
    await client.query('COMMIT')
    return stored
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export async function listImports(pool: Pool, boatId: string): Promise<ImportDto[]> {
  const { rows } = await pool.query<Row>(`SELECT ${COLUMNS} FROM imports WHERE boat_id = $1 ORDER BY created_at DESC, id DESC`, [boatId])
  return rows.map(dto)
}

/**
 * Undoes an import: deletes exactly the snapshots it added (never the plugin's) and recomputes
 * the tracks of its time range. Returns false if the boat has no such import.
 */
export async function deleteImport(pool: Pool, boatId: string, importId: string): Promise<boolean> {
  if (!/^\d{1,18}$/.test(importId)) return false
  return withTrackLock(pool, boatId, async (client) => {
    const { rows } = await client.query<{ from_ts: Date; to_ts: Date; created_at: Date }>(
      'SELECT from_ts, to_ts, created_at FROM imports WHERE boat_id = $1 AND id = $2',
      [boatId, importId],
    )
    const imp = rows[0]
    if (!imp) return false
    await client.query('DELETE FROM records WHERE batch_id IN (SELECT id FROM ingest_batches WHERE import_id = $1)', [importId])
    await client.query('DELETE FROM imports WHERE id = $1', [importId]) // its batch goes with it
    // a search for tracks in Signal K since then did not ask for these times: its "nothing new" is no longer true
    await client.query('DELETE FROM track_requests WHERE boat_id = $1 AND requested_at >= $2', [boatId, imp.created_at])
    // weather fetched for the import's records (history) goes with them
    await client.query(
      `DELETE FROM weather_observations w WHERE boat_id = $1 AND record_ts BETWEEN $2 AND $3
         AND NOT EXISTS (SELECT 1 FROM records r WHERE r.boat_id = w.boat_id AND r.ts = w.record_ts)`,
      [boatId, imp.from_ts, imp.to_ts],
    )
    await rebuildTracks(client, boatId, imp.from_ts, imp.to_ts, DEFAULT_TRACK_PARAMS)
    return true
  })
}
