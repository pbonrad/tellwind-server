import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireUser, sessionStillValid } from '../auth/routes.ts'
import type { Pool } from '../db.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import { HttpError } from '../errors.ts'
import { deleteTrack, mergeTracks, updatePlaces, type PlaceUpdate } from '../tracks/edit.ts'
import { createShare, deleteShare, listShares, shareDto } from '../shares/shares.ts'
import { createTrip, deleteTrip, getTrip, listTrips, updateTrip, type TripInput } from '../trips/trips.ts'
import { loadExport } from '../export/data.ts'
import { exportFileName, FORMATS, toCsv, toGpx, toJson, toTxt, type Format } from '../export/formats.ts'
import type { Feed, LiveHub } from '../live/hub.ts'
import { streamFeed } from './sse.ts'
import {
  getBoat,
  getDashboard,
  getTrack,
  listBoats,
  listTrackMonths,
  listTracks,
  listWeather,
  type BoatDto,
} from './queries.ts'
import { getSeries, parsePaths } from './series.ts'

export interface ApiOptions {
  /** Background work is due for this boat (e.g. a place name to look up again): kicks the worker. */
  onWorkDue?: (boatId: string) => void
  pool: Pool
  hub: LiveHub
  /** Keep-alive comment interval of event streams; also how often their session is re-checked. */
  pingMs?: number
}

type Query = Record<string, string | undefined>

/** The owner's dashboard of a boat, as a live feed. */
export function dashboardFeed(pool: Pool, boatId: string): Feed {
  return {
    key: 'dashboard',
    load: async () => {
      const boat = await getBoat(pool, boatId)
      return boat ? ({ ...(await getDashboard(pool, boat)) } as Record<string, unknown>) : undefined
    },
    sections: ['status', 'latest', 'weather', 'track'],
    initialEvent: 'dashboard',
  }
}

/** Base URL of this server as the client sees it (for share links). */
export const baseUrl = (req: FastifyRequest) => `${req.protocol}://${req.host}`

const validateTrackUpdate = apiSpec.compile({ $ref: '#/components/schemas/TrackUpdate' })
const validateMerge = apiSpec.compile({ $ref: '#/components/schemas/MergeRequest' })
const validateTripInput = apiSpec.compile({ $ref: '#/components/schemas/TripInput' })
const validateTripUpdate = apiSpec.compile({ $ref: '#/components/schemas/TripUpdate' })
const validateShareCreate = apiSpec.compile({ $ref: '#/components/schemas/ShareCreate' })

function validBody<T>(validate: ReturnType<typeof apiSpec.compile>, body: unknown): T {
  if (!validate(body)) throw new HttpError(400, 'bad_request', describeErrors(validate.errors))
  return body as T
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function parseRange(q: Query): { from: Date; to: Date } {
  const parse = (name: 'from' | 'to') => {
    const v = q[name]
    if (!v || !ISO.test(v) || Number.isNaN(Date.parse(v))) {
      throw new HttpError(400, 'bad_request', `${name}: ISO 8601 date-time required`)
    }
    return new Date(v)
  }
  const from = parse('from')
  const to = parse('to')
  if (!(from < to)) throw new HttpError(400, 'bad_request', 'from must be before to')
  return { from, to }
}

function validTimeZone(tz: string | undefined): string {
  try {
    if (tz) {
      new Intl.DateTimeFormat('en', { timeZone: tz })
      return tz
    }
  } catch {}
  throw new HttpError(400, 'bad_request', 'tz: IANA time zone required, e.g. Europe/Berlin')
}

/**
 * Read API for the web app (contract/api.yaml). Every logged-in user may read every boat for
 * now; per-user boat access comes with user management (see `boatFor`).
 */
export async function apiRoutes(app: FastifyInstance, opts: ApiOptions): Promise<void> {
  const { pool, hub } = opts
  const auth = { preHandler: requireUser(pool) }

  /** The boat named in the URL, if the user may see it. */
  async function trackDetail(req: FastifyRequest, boatId: string, trackId: string) {
    const track = await getTrack(pool, boatId, trackId)
    if (!track) return undefined
    const shares = (await listShares(pool, boatId, { trackId })).map((r) => shareDto(r, baseUrl(req)))
    return { ...track, shares }
  }

  async function tripDetail(req: FastifyRequest, boatId: string, tripId: string) {
    const trip = await getTrip(pool, boatId, tripId)
    if (!trip) return undefined
    const shares = (await listShares(pool, boatId, { tripId })).map((r) => shareDto(r, baseUrl(req)))
    return { ...trip, shares }
  }

  async function boatFor(req: FastifyRequest): Promise<BoatDto> {
    const boat = await getBoat(pool, (req.params as { boatId: string }).boatId)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    return boat
  }

  app.get('/api/v1/boats', auth, async () => ({ boats: await listBoats(pool) }))

  app.get('/api/v1/boats/:boatId', auth, async (req) => boatFor(req))

  app.get('/api/v1/boats/:boatId/dashboard', auth, async (req) => getDashboard(pool, await boatFor(req)))

  app.get('/api/v1/boats/:boatId/tracks', auth, async (req) => {
    const boat = await boatFor(req)
    const { from, to } = parseRange(req.query as Query)
    return { tracks: await listTracks(pool, boat.id, from, to) }
  })

  app.get('/api/v1/boats/:boatId/tracks/months', auth, async (req) => {
    const boat = await boatFor(req)
    const tz = validTimeZone((req.query as Query).tz)
    try {
      return { months: await listTrackMonths(pool, boat.id, tz) }
    } catch (err) {
      // a zone the browser knows but the database does not
      if ((err as { code?: string }).code === '22023') throw new HttpError(400, 'bad_request', `tz: unknown time zone ${tz}`)
      throw err
    }
  })

  app.get('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req) => {
    const boat = await boatFor(req)
    const track = await trackDetail(req, boat.id, (req.params as { trackId: string }).trackId)
    if (!track) throw new HttpError(404, 'not_found', 'Unknown track')
    return track
  })

  // Track editing. Changes go to open dashboards right away.
  app.patch('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    const update = validBody<PlaceUpdate>(validateTrackUpdate, req.body)
    if (!(await updatePlaces(pool, boat.id, trackId, update))) throw new HttpError(404, 'not_found', 'Unknown track')
    hub.notify(boat.id)
    // back to automatic: look the name up now, not at the worker's next round
    if (update.startPlace === null || update.endPlace === null) opts.onWorkDue?.(boat.id)
    return (await trackDetail(req, boat.id, trackId))!
  })

  app.delete('/api/v1/boats/:boatId/tracks/:trackId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { trackId } = req.params as { trackId: string }
    if (!(await deleteTrack(pool, boat.id, trackId))) throw new HttpError(404, 'not_found', 'Unknown track')
    req.log.info({ boatId: boat.id, trackId }, 'track deleted')
    hub.notify(boat.id)
    return reply.code(204).send()
  })

  app.post('/api/v1/boats/:boatId/tracks/merge', auth, async (req) => {
    const boat = await boatFor(req)
    const { trackIds } = validBody<{ trackIds: string[] }>(validateMerge, req.body)
    const id = await mergeTracks(pool, boat.id, trackIds)
    req.log.info({ boatId: boat.id, trackIds, into: id }, 'tracks merged')
    hub.notify(boat.id)
    return (await trackDetail(req, boat.id, id))!
  })

  // Trips: a time window grouping the tracks lying in it.
  app.get('/api/v1/boats/:boatId/trips', auth, async (req) => ({ trips: await listTrips(pool, (await boatFor(req)).id) }))

  app.post('/api/v1/boats/:boatId/trips', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const input = validBody<TripInput>(validateTripInput, req.body)
    const id = await createTrip(pool, boat.id, input)
    return reply.code(201).send(await tripDetail(req, boat.id, id))
  })

  app.get('/api/v1/boats/:boatId/trips/:tripId', auth, async (req) => {
    const boat = await boatFor(req)
    const trip = await tripDetail(req, boat.id, (req.params as { tripId: string }).tripId)
    if (!trip) throw new HttpError(404, 'not_found', 'Unknown trip')
    return trip
  })

  app.patch('/api/v1/boats/:boatId/trips/:tripId', auth, async (req) => {
    const boat = await boatFor(req)
    const { tripId } = req.params as { tripId: string }
    const input = validBody<Partial<TripInput>>(validateTripUpdate, req.body)
    if (!(await updateTrip(pool, boat.id, tripId, input))) throw new HttpError(404, 'not_found', 'Unknown trip')
    hub.notify(boat.id) // shared pages of this trip may change (window, title)
    return (await tripDetail(req, boat.id, tripId))!
  })

  app.delete('/api/v1/boats/:boatId/trips/:tripId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteTrip(pool, boat.id, (req.params as { tripId: string }).tripId))) {
      throw new HttpError(404, 'not_found', 'Unknown trip')
    }
    hub.notify(boat.id) // ends shared pages of the trip
    return reply.code(204).send()
  })

  // Share links.
  const expiry = (body: unknown) => {
    const { expiresAt } = validBody<{ expiresAt?: string | null }>(validateShareCreate, body ?? {})
    return expiresAt ? new Date(expiresAt) : null
  }

  app.post('/api/v1/boats/:boatId/trips/:tripId/shares', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const row = await createShare(pool, boat.id, { tripId: (req.params as { tripId: string }).tripId }, expiry(req.body))
    return reply.code(201).send(shareDto(row, baseUrl(req)))
  })

  app.post('/api/v1/boats/:boatId/tracks/:trackId/shares', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const row = await createShare(pool, boat.id, { trackId: (req.params as { trackId: string }).trackId }, expiry(req.body))
    return reply.code(201).send(shareDto(row, baseUrl(req)))
  })

  app.get('/api/v1/boats/:boatId/shares', auth, async (req) => {
    const boat = await boatFor(req)
    return { shares: (await listShares(pool, boat.id)).map((r) => shareDto(r, baseUrl(req))) }
  })

  app.delete('/api/v1/boats/:boatId/shares/:shareId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteShare(pool, boat.id, (req.params as { shareId: string }).shareId))) {
      throw new HttpError(404, 'not_found', 'Unknown share link')
    }
    hub.notify(boat.id) // ends pages open on the link
    return reply.code(204).send()
  })

  // Export: a file download of tracks (or a trip's tracks).
  app.get('/api/v1/boats/:boatId/export', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const q = req.query as Query
    const format = q.format as Format
    if (!format || !Object.hasOwn(FORMATS, format)) throw new HttpError(400, 'bad_request', 'format: gpx, csv, txt or json')
    if ((q.tracks === undefined) === (q.trip === undefined)) throw new HttpError(400, 'bad_request', 'either tracks or trip')
    const tz = q.tz === undefined ? 'UTC' : validTimeZone(q.tz)
    const data = await loadExport(pool, boat, q.trip !== undefined ? { tripId: q.trip } : { trackIds: q.tracks!.split(',') })
    const body = format === 'gpx' ? toGpx(data) : format === 'csv' ? toCsv(data) : format === 'txt' ? toTxt(data, tz) : toJson(data)
    return reply
      .header('Content-Type', FORMATS[format].contentType)
      .header('Content-Disposition', `attachment; filename="${exportFileName(data, format)}"`)
      .header('Cache-Control', 'no-store')
      .send(body)
  })

  app.get('/api/v1/boats/:boatId/records', auth, async (req) => {
    const boat = await boatFor(req)
    const q = req.query as Query
    const { from, to } = parseRange(q)
    const paths = parsePaths(q.paths)
    const maxPoints = q.maxPoints === undefined ? 500 : Number(q.maxPoints)
    if (!Number.isInteger(maxPoints) || maxPoints < 10 || maxPoints > 5000) {
      throw new HttpError(400, 'bad_request', 'maxPoints: integer 10–5000')
    }
    return getSeries(pool, boat.id, from, to, paths, maxPoints)
  })

  app.get('/api/v1/boats/:boatId/weather', auth, async (req) => {
    const boat = await boatFor(req)
    const { from, to } = parseRange(req.query as Query)
    return { observations: await listWeather(pool, boat.id, from, to) }
  })

  // Live dashboard: Server-Sent Events.
  app.get('/api/v1/boats/:boatId/events', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await streamFeed(req, reply, {
      hub,
      boatId: boat.id,
      feed: dashboardFeed(pool, boat.id),
      pingMs: opts.pingMs ?? 25_000,
      stillValid: () => sessionStillValid(pool, req),
    })
  })
}
