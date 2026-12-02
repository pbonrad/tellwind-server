import { randomBytes } from 'node:crypto'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import {
  getLatest,
  getStatus,
  getTrackOnly,
  listTracksWithin,
  listWeather,
  type LatestDto,
  type StatusDto,
  type TrackDto,
  type WeatherDto,
} from '../api/queries.ts'
import { getTripRow, tripState, type TripState, type TripSummaryDto } from '../trips/trips.ts'

const ID = /^\d{1,18}$/

export interface ShareDto {
  id: string
  kind: 'trip' | 'track'
  tripId: string | null
  trackId: string | null
  token: string
  url: string
  expiresAt: string | null
  expired: boolean
  createdAt: string
}

interface ShareRow {
  id: string
  boat_id: string
  token: string
  trip_id: string | null
  track_id: string | null
  expires_at: Date | null
  created_at: Date
}

const COLUMNS = 'id::text, boat_id::text, token, trip_id::text, track_id::text, expires_at, created_at'

/** 128 random bits, URL-safe. */
export const newToken = () => randomBytes(16).toString('base64url')

/** Public page of a link: `<server>/share/<token>` (served by the web app). */
export function shareDto(r: ShareRow, baseUrl: string, now = new Date()): ShareDto {
  return {
    id: r.id,
    kind: r.trip_id ? 'trip' : 'track',
    tripId: r.trip_id,
    trackId: r.track_id,
    token: r.token,
    url: `${baseUrl}/share/${r.token}`,
    expiresAt: r.expires_at?.toISOString() ?? null,
    expired: r.expires_at !== null && r.expires_at <= now,
    createdAt: r.created_at.toISOString(),
  }
}

export async function createShare(
  pool: Pool,
  boatId: string,
  target: { tripId: string } | { trackId: string },
  expiresAt: Date | null,
  now = new Date(),
): Promise<ShareRow> {
  if (expiresAt && expiresAt <= now) throw new HttpError(400, 'bad_request', 'expiresAt must be in the future')
  if ('tripId' in target) {
    if (!(await getTripRow(pool, boatId, target.tripId))) throw new HttpError(404, 'not_found', 'Unknown trip')
  } else {
    const ok = ID.test(target.trackId) && (await pool.query('SELECT 1 FROM tracks WHERE boat_id = $1 AND id = $2', [boatId, target.trackId])).rowCount
    if (!ok) throw new HttpError(404, 'not_found', 'Unknown track')
  }
  const { rows } = await pool.query<ShareRow>(
    `INSERT INTO share_links (boat_id, token, trip_id, track_id, expires_at) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [boatId, newToken(), 'tripId' in target ? target.tripId : null, 'trackId' in target ? target.trackId : null, expiresAt],
  )
  return rows[0]!
}

export async function listShares(
  pool: Pool,
  boatId: string,
  filter: { tripId?: string; trackId?: string } = {},
): Promise<ShareRow[]> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT ${COLUMNS} FROM share_links
      WHERE boat_id = $1 AND ($2::bigint IS NULL OR trip_id = $2) AND ($3::bigint IS NULL OR track_id = $3)
      ORDER BY created_at DESC, id DESC`,
    [boatId, filter.tripId ?? null, filter.trackId ?? null],
  )
  return rows
}

export async function deleteShare(pool: Pool, boatId: string, shareId: string): Promise<boolean> {
  if (!ID.test(shareId)) return false
  const { rowCount } = await pool.query('DELETE FROM share_links WHERE boat_id = $1 AND id = $2', [boatId, shareId])
  return (rowCount ?? 0) > 0
}

/** The link behind a token, unless unknown or expired. */
export async function resolveShare(pool: Pool, token: string, now = new Date()): Promise<ShareRow | undefined> {
  if (!/^[\w-]{16,64}$/.test(token)) return undefined
  const { rows } = await pool.query<ShareRow>(`SELECT ${COLUMNS} FROM share_links WHERE token = $1`, [token])
  const r = rows[0]
  if (!r || (r.expires_at && r.expires_at <= now)) return undefined
  return r
}

export interface SharedViewDto {
  kind: 'trip' | 'track'
  live: boolean
  expiresAt: string | null
  boat: { name: string | null }
  trip: { title: string; description: string; start: string; end: string; state: TripState } | null
  summary: TripSummaryDto
  tracks: TrackDto[]
  track: TrackDto | null
  status: StatusDto | null
  latest: LatestDto | null
  weather: WeatherDto[]
}

/** Values visitors never see: batteries and everything electrical. */
export function publicValues(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([k]) => !k.startsWith('electrical.')))
}

/**
 * What a visitor of a share link sees. Only data within the shared window: a trip's [start, end]
 * and the tracks lying in it, or the shared track itself; never electrical values. Live data
 * (status, newest snapshot) only while the trip is current or the boat is under way on the track.
 * Undefined when the shared trip/track no longer exists.
 */
export async function sharedView(pool: Pool, share: ShareRow, now = new Date()): Promise<SharedViewDto | undefined> {
  const boatId = share.boat_id
  const boat = await pool.query<{ name: string | null }>('SELECT name FROM boats WHERE id = $1', [boatId])

  let windowStart: Date
  let windowEnd: Date
  let live: boolean
  let trip: SharedViewDto['trip'] = null
  let finished: TrackDto[]
  let current: TrackDto | null = null

  if (share.trip_id) {
    const t = await getTripRow(pool, boatId, share.trip_id)
    if (!t) return undefined
    const state = tripState(t.start_ts, t.end_ts, now)
    trip = { title: t.title, description: t.description, start: t.start_ts.toISOString(), end: t.end_ts.toISOString(), state }
    windowStart = t.start_ts
    windowEnd = t.end_ts
    live = state === 'current'
    const simplified = await listTracksWithin(pool, boatId, t.start_ts, t.end_ts, 'simplified', now)
    finished = simplified.filter((x) => x.ended)
    const running = simplified.find((x) => !x.ended)
    if (running && live) current = (await getTrackOnly(pool, boatId, running.id, now)) ?? null
    else if (running) finished = simplified // trip over: show it as it is
  } else {
    const track = await getTrackOnly(pool, boatId, share.track_id!, now)
    if (!track) return undefined
    windowStart = new Date(track.start.ts)
    live = !track.ended
    // a live track keeps growing: its window runs until now
    windowEnd = live ? now : new Date(track.end.ts)
    finished = live ? [] : [track]
    current = live ? track : null
  }

  const all = current ? [...finished, current] : finished
  const summary: TripSummaryDto = {
    trackCount: all.length,
    distance: all.reduce((s, x) => s + x.distance, 0),
    underwaySeconds: all.reduce((s, x) => s + x.durationSeconds, 0),
  }

  let status: StatusDto | null = null
  let latest: LatestDto | null = null
  if (live) {
    status = await getStatus(pool, boatId, now)
    const l = await getLatest(pool, boatId)
    const inWindow = (iso: string) => {
      const t = Date.parse(iso)
      return t >= windowStart.getTime() && t <= Math.max(windowEnd.getTime(), now.getTime())
    }
    if (l && inWindow(l.ts)) {
      latest = {
        ts: l.ts,
        intervalSeconds: l.intervalSeconds,
        values: publicValues(l.values),
        position: l.position && inWindow(l.position.ts) ? l.position : null,
      }
    }
  }

  const weatherEnd = new Date(Math.min(windowEnd.getTime(), now.getTime()) + 1)
  const weather = weatherEnd > windowStart ? await listWeather(pool, boatId, windowStart, weatherEnd) : []

  return {
    kind: share.trip_id ? 'trip' : 'track',
    live,
    expiresAt: share.expires_at?.toISOString() ?? null,
    boat: { name: boat.rows[0]?.name ?? null },
    trip,
    summary,
    tracks: finished,
    track: current,
    status,
    latest,
    weather,
  }
}
