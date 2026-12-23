import { randomBytes } from 'node:crypto'
import { mergeDetails, type BoatDetails } from '../boats/details.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import {
  alongTrack,
  getLatest,
  statusDto,
  getTrack,
  getTrackOnly,
  sumEngine,
  listTracksWithin,
  latestWeatherIn,
  listWeather,
  motoringLines,
  type MultiLine,
  type LatestDto,
  type StatusDto,
  type TrackDto,
  type WeatherDto,
} from '../api/queries.ts'
import { getDestination, type SharedDestinationDto } from '../planned/destination.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { getMooring, type MooringDto } from '../tracks/moored.ts'
import { DEFAULT_TRACK_PARAMS } from '../tracks/params.ts'
import { getBoatStatus } from '../tracks/status.ts'
import { legsOf, sharedLeg, type SharedLegDto } from '../trips/legs.ts'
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
  /** Visitors may open each track (charts, weather). */
  trackDetails: boolean
  /** Visitors see the trip's planned legs. */
  showPlan: boolean
  createdAt: string
}

interface ShareRow {
  id: string
  boat_id: string
  token: string
  trip_id: string | null
  track_id: string | null
  expires_at: Date | null
  track_details: boolean
  show_plan: boolean
  created_at: Date
}

const COLUMNS = 'id::text, boat_id::text, token, trip_id::text, track_id::text, expires_at, track_details, show_plan, created_at'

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
    trackDetails: r.track_details,
    showPlan: r.show_plan,
    createdAt: r.created_at.toISOString(),
  }
}

const checkExpiry = (expiresAt: Date | null, now: Date) => {
  if (expiresAt && expiresAt <= now) throw new HttpError(400, 'bad_request', 'expiresAt must be in the future')
}

/**
 * The link of a trip or track: one each (owner's decision), so a second one is refused with 409;
 * change the expiry of the existing link instead. (Merging two shared tracks may leave the merged
 * track with two links: both keep working, none is created here.)
 */
export async function createShare(
  pool: Pool,
  boatId: string,
  target: { tripId: string } | { trackId: string },
  expiresAt: Date | null,
  trackDetails = true,
  now = new Date(),
  /** The user making it: their links go when they leave the crew (crew/crew.ts). */
  createdBy: string | null = null,
  /** A trip's planned legs, for visitors too: they tell where the boat will be, so only when asked for. */
  showPlan = false,
): Promise<ShareRow> {
  checkExpiry(expiresAt, now)
  const trip = 'tripId' in target
  const id = trip ? target.tripId : target.trackId
  if (!ID.test(id)) throw new HttpError(404, 'not_found', trip ? 'Unknown trip' : 'Unknown track')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // the row lock makes a second, simultaneous request wait and then see the first link
    const found = await client.query(`SELECT 1 FROM ${trip ? 'trips' : 'tracks'} WHERE boat_id = $1 AND id = $2 FOR UPDATE`, [boatId, id])
    if (!found.rowCount) throw new HttpError(404, 'not_found', trip ? 'Unknown trip' : 'Unknown track')
    const existing = await client.query(`SELECT 1 FROM share_links WHERE ${trip ? 'trip_id' : 'track_id'} = $1`, [id])
    if (existing.rowCount) {
      throw new HttpError(409, 'conflict', `This ${trip ? 'trip' : 'track'} already has a link; change its expiry or delete it first`)
    }
    const { rows } = await client.query<ShareRow>(
      `INSERT INTO share_links (boat_id, token, trip_id, track_id, expires_at, track_details, created_by, show_plan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
      [boatId, newToken(), trip ? id : null, trip ? null : id, expiresAt, trackDetails, createdBy, trip && showPlan],
    )
    await client.query('COMMIT')
    return rows[0]!
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/**
 * Changes a link: its expiry (also revives an expired one), whether visitors may open the
 * tracks and/or see a trip's planned legs. Its URL stays the same.
 */
export async function updateShare(
  pool: Pool,
  boatId: string,
  shareId: string,
  change: { expiresAt?: Date | null; trackDetails?: boolean; showPlan?: boolean },
  now = new Date(),
): Promise<ShareRow | undefined> {
  if (!ID.test(shareId)) return undefined
  if (change.expiresAt !== undefined) checkExpiry(change.expiresAt, now)
  const { rows } = await pool.query<ShareRow>(
    `UPDATE share_links
        SET expires_at = CASE WHEN $3 THEN $4::timestamptz ELSE expires_at END,
            track_details = coalesce($5, track_details),
            show_plan = trip_id IS NOT NULL AND coalesce($6, show_plan)
      WHERE boat_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
    [boatId, shareId, change.expiresAt !== undefined, change.expiresAt ?? null, change.trackDetails ?? null, change.showPlan ?? null],
  )
  return rows[0]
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
  trackDetails: boolean
  /** Name and the details visitors may see: never MMSI or call sign (they would let anyone follow the boat on AIS sites). */
  boat: { name: string | null } & Omit<BoatDetails, 'mmsi' | 'callsign'>
  trip: { title: string; description: string; start: string; end: string; state: TripState } | null
  summary: TripSummaryDto
  tracks: TrackDto[]
  track: TrackDto | null
  status: StatusDto | null
  latest: LatestDto | null
  weather: WeatherDto[]
  /** A shared track's stretches under engine (for the map); null for trips, without any, or without engine detection. */
  motoring: MultiLine | null
  /** Mooring mode for a current trip while the boat lies still (its position inside the trip); else null. */
  mooring: MooringDto | null
  /**
   * Where the boat is bound for, only while it is under way inside the window, and only the way still
   * ahead; never which route it is, nor the next destination while moored (owner's decision).
   */
  destination: SharedDestinationDto | null
  /** The trip's planned legs, only where the link shows them and until the trip is over; never which routes they are. */
  plan: SharedLegDto[] | null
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
export async function sharedView(pool: Pool, share: ShareRow, now = new Date(), geocoder?: Geocoder): Promise<SharedViewDto | undefined> {
  const boatId = share.boat_id
  const boat = await pool.query<{ name: string | null; details: Record<string, unknown>; signalk_details: Record<string, unknown> }>(
    'SELECT name, details, signalk_details FROM boats WHERE id = $1',
    [boatId],
  )

  let windowStart: Date
  let windowEnd: Date
  let live: boolean
  let trip: SharedViewDto['trip'] = null
  let plan: SharedLegDto[] | null = null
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
    if (share.show_plan && state !== 'past') plan = (await legsOf(pool, boatId, [t], now)).get(t.id)?.map(sharedLeg) ?? null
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
    engine: sumEngine(all.map((x) => x.engine)),
  }

  let status: StatusDto | null = null
  let latest: LatestDto | null = null
  let mooring: MooringDto | null = null
  let destination: SharedDestinationDto | null = null
  if (live) {
    const boatStatus = await getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now)
    status = statusDto(boatStatus)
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
    // a trip only: a shared track is live only under way; only a position inside the trip
    if (share.trip_id && latest?.position) {
      const last = current ?? finished[finished.length - 1] ?? null
      mooring = await getMooring(pool, boatId, boatStatus, latest, last, geocoder)
    }
    if (boatStatus.moving && latest?.position) {
      const d = await getDestination(pool, boatId, boatStatus, latest.position, current)
      if (d) destination = { place: d.place, position: d.position, home: d.home, distance: d.distance, eta: d.eta, line: d.line, asOf: d.asOf }
    }
  }

  const weatherEnd = new Date(Math.min(windowEnd.getTime(), now.getTime()) + 1)
  // a track: its weather list (the page shows it, and a track is short); a trip: only the newest
  // observation, the one the page shows (a season would be thousands, resent with every live update)
  const weather =
    weatherEnd <= windowStart
      ? []
      : share.trip_id
        ? [await latestWeatherIn(pool, boatId, windowStart, weatherEnd)].filter((w) => w !== null)
        : await alongTrack(pool, boatId, windowStart, weatherEnd, await listWeather(pool, boatId, windowStart, weatherEnd))
  const shown = share.trip_id ? null : (current ?? finished[0] ?? null)
  const motoring = shown?.engine?.motorSeconds ? await motoringLines(pool, boatId, new Date(shown.start.ts), new Date(shown.end.ts)) : null

  return {
    kind: share.trip_id ? 'trip' : 'track',
    live,
    expiresAt: share.expires_at?.toISOString() ?? null,
    trackDetails: share.track_details,
    boat: publicBoat(boat.rows[0]),
    trip,
    summary,
    tracks: finished,
    track: current,
    status,
    latest,
    weather,
    motoring,
    mooring,
    destination,
    plan,
  }
}

/**
 * One track behind a share link, for its own page: only while the link lets visitors open tracks,
 * and only a track the shared view itself shows (a trip's tracks, or the shared track). Full
 * geometry and the weather during it. Undefined otherwise.
 */
export async function sharedTrack(
  pool: Pool,
  share: ShareRow,
  trackId: string,
  now = new Date(),
): Promise<Awaited<ReturnType<typeof getTrack>>> {
  if (!share.track_details) return undefined
  const view = await sharedView(pool, share, now)
  if (!view) return undefined
  const visible = [...view.tracks, ...(view.track ? [view.track] : [])].some((t) => t.id === trackId)
  // sailed/motored and the motored stretches are shown (owner's decision); battery values never are
  return visible ? getTrack(pool, share.boat_id, trackId, now) : undefined
}

type PlaceJson = { name: string; state?: string; country: string } | null

/** What a link shares, for the owner's overview: the trip's title, or the track's places; both with times. */
export interface ShareSubjectDto {
  title: string | null
  start: string
  end: string
  startPlace: PlaceJson
  endPlace: PlaceJson
}

/**
 * Every link of a boat with what it shares, for the overview page: working links first (newest
 * first), then expired ones.
 */
export async function listSharesWithSubjects(
  pool: Pool,
  boatId: string,
  baseUrl: string,
  now = new Date(),
): Promise<Array<ShareDto & { subject: ShareSubjectDto }>> {
  const { rows } = await pool.query<ShareRow & { title: string | null; start_ts: Date; end_ts: Date; start_place: PlaceJson; end_place: PlaceJson }>(
    `SELECT s.id::text, s.boat_id::text, s.token, s.trip_id::text, s.track_id::text, s.expires_at, s.track_details, s.show_plan, s.created_at,
            tr.title, coalesce(tr.start_ts, tk.start_ts) AS start_ts, coalesce(tr.end_ts, tk.end_ts) AS end_ts,
            tk.start_place, tk.end_place
       FROM share_links s
       LEFT JOIN trips tr ON tr.id = s.trip_id
       LEFT JOIN tracks tk ON tk.id = s.track_id
      WHERE s.boat_id = $1 AND (tr.id IS NOT NULL OR tk.id IS NOT NULL)
      ORDER BY (s.expires_at IS NOT NULL AND s.expires_at <= $2), s.created_at DESC, s.id DESC`,
    [boatId, now],
  )
  return rows.map((r) => ({
    ...shareDto(r, baseUrl, now),
    subject: {
      title: r.title,
      start: r.start_ts.toISOString(),
      end: r.end_ts.toISOString(),
      startPlace: r.start_place,
      endPlace: r.end_place,
    },
  }))
}

/** What a share page shows about the boat: the same as the dashboard, without MMSI and call sign. */
function publicBoat(row: { name: string | null; details: Record<string, unknown>; signalk_details: Record<string, unknown> } | undefined): SharedViewDto['boat'] {
  const { details } = mergeDetails(row?.details ?? {}, row?.signalk_details ?? {})
  const { mmsi: _mmsi, callsign: _callsign, ...visible } = details
  return { name: row?.name ?? null, ...visible }
}
