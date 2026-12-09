import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { listTracksByIds, listTracksWithin, type BoatDto, type TrackDto } from '../api/queries.ts'
import { getTripRow, type TripRow } from '../trips/trips.ts'

export interface ExportRecord {
  /** End of the interval. */
  ts: Date
  intervalSeconds: number
  samples: number
  values: Record<string, unknown>
  /** The position is a GPS glitch. */
  positionOutlier: boolean
}

export interface ExportTrack extends TrackDto {
  records: ExportRecord[]
}

/** A recorded value's shape, which decides its CSV columns. */
export type PathShape = 'linear' | 'circular'

/**
 * What an export holds. Tracks come as summaries; their records load one track at a time
 * (`withRecords`), so a whole boat's export never sits in memory at once.
 */
export interface ExportData {
  boat: BoatDto
  /** The exported trip (a trip's export), else null. */
  trip: TripRow | null
  /** The trips written into Tellwind JSON: the exported trip, or every trip of a whole-boat export. */
  trips: TripRow[]
  /** Oldest first. */
  tracks: TrackDto[]
  exportedAt: Date
  /** The tracks with their visible records, one at a time, oldest first. */
  withRecords(): AsyncGenerator<ExportTrack>
  /** Every recorded Signal K path of the exported tracks with its shape (CSV columns), position left out. */
  paths(): Promise<Map<string, PathShape>>
}

export type ExportSelection = { trackIds: string[] } | { tripId: string } | { all: true }

export const MAX_EXPORT_TRACKS = 500

/** Every track of the boat: no upper limit worth naming (listTracksWithin stops at 5000). */
const ALL = { from: new Date(0), to: new Date('9999-12-31T00:00:00Z') }

/**
 * The selected tracks (by id, a trip's, or all of the boat's) and how to read their visible
 * snapshots, oldest first. Hidden ranges (deleted tracks) are never exported.
 */
export async function loadExport(pool: Pool, boat: BoatDto, selection: ExportSelection, now = new Date()): Promise<ExportData> {
  let trip: TripRow | null = null
  let trips: TripRow[] = []
  let tracks: TrackDto[]
  if ('all' in selection) {
    tracks = await listTracksWithin(pool, boat.id, ALL.from, ALL.to, 'simplified', now)
    trips = (
      await pool.query<TripRow>(
        'SELECT id::text, boat_id::text, title, description, start_ts, end_ts FROM trips WHERE boat_id = $1 ORDER BY start_ts, id',
        [boat.id],
      )
    ).rows
  } else if ('tripId' in selection) {
    trip = (await getTripRow(pool, boat.id, selection.tripId)) ?? null
    if (!trip) throw new HttpError(404, 'not_found', 'Unknown trip')
    trips = [trip]
    tracks = await listTracksWithin(pool, boat.id, trip.start_ts, trip.end_ts, 'simplified', now)
    if (tracks.length > MAX_EXPORT_TRACKS) throw new HttpError(400, 'bad_request', `at most ${MAX_EXPORT_TRACKS} tracks per export`)
  } else {
    const ids = [...new Set(selection.trackIds)]
    if (ids.length === 0 || ids.length > MAX_EXPORT_TRACKS || ids.some((id) => !/^\d{1,18}$/.test(id))) {
      throw new HttpError(400, 'bad_request', `tracks: 1–${MAX_EXPORT_TRACKS} comma-separated track ids`)
    }
    tracks = await listTracksByIds(pool, boat.id, ids, now)
    if (tracks.length !== ids.length) throw new HttpError(404, 'not_found', 'Unknown track')
  }

  async function* withRecords(): AsyncGenerator<ExportTrack> {
    for (const t of tracks) {
      const { rows } = await pool.query<{
        ts: Date
        interval_seconds: number
        samples: number
        data: Record<string, unknown>
        position_outlier: boolean
      }>(
        `SELECT ts, interval_seconds, samples, data, position_outlier FROM records
          WHERE boat_id = $1 AND ts BETWEEN $2 AND $3 AND NOT is_hidden(boat_id, ts) ORDER BY ts`,
        [boat.id, t.start.ts, t.end.ts],
      )
      yield {
        ...t,
        records: rows.map((r) => ({
          ts: r.ts,
          intervalSeconds: r.interval_seconds,
          samples: r.samples,
          values: r.data,
          positionOutlier: r.position_outlier,
        })),
      }
    }
  }

  async function paths(): Promise<Map<string, PathShape>> {
    if (!tracks.length) return new Map()
    // linear wins when a path was recorded in both shapes (as the first one seen used to)
    const { rows } = await pool.query<{ path: string; linear: boolean; circular: boolean }>(
      `SELECT kv.key AS path,
              bool_or(jsonb_typeof(kv.value->'avg') = 'number' AND jsonb_typeof(kv.value->'min') = 'number'
                      AND jsonb_typeof(kv.value->'max') = 'number') AS linear,
              bool_or(jsonb_typeof(kv.value->'mean') = 'number' AND jsonb_typeof(kv.value->'spread') = 'number') AS circular
         FROM unnest($2::timestamptz[], $3::timestamptz[]) w(s, e)
         JOIN records r ON r.boat_id = $1 AND r.ts BETWEEN w.s AND w.e
        CROSS JOIN LATERAL jsonb_each(r.data) kv
        WHERE NOT is_hidden(r.boat_id, r.ts) AND jsonb_typeof(kv.value) = 'object' AND kv.key <> 'navigation.position'
        GROUP BY kv.key`,
      [boat.id, tracks.map((t) => t.start.ts), tracks.map((t) => t.end.ts)],
    )
    const shapes = new Map<string, PathShape>()
    for (const r of rows) {
      if (r.linear) shapes.set(r.path, 'linear')
      else if (r.circular) shapes.set(r.path, 'circular')
    }
    return shapes
  }

  return { boat, trip, trips, tracks, exportedAt: now, withRecords, paths }
}
