import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireUser, sessionStillValid } from '../auth/routes.ts'
import type { Pool } from '../db.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import { HttpError } from '../errors.ts'
import { deleteTrack, mergeTracks, updatePlaces, type PlaceUpdate } from '../tracks/edit.ts'
import type { LiveHub } from '../live/hub.ts'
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
  pool: Pool
  hub: LiveHub
  /** Keep-alive comment interval of event streams; also how often their session is re-checked. */
  pingMs?: number
}

type Query = Record<string, string | undefined>

const validateTrackUpdate = apiSpec.compile({ $ref: '#/components/schemas/TrackUpdate' })
const validateMerge = apiSpec.compile({ $ref: '#/components/schemas/MergeRequest' })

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
    const track = await getTrack(pool, boat.id, (req.params as { trackId: string }).trackId)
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
    return (await getTrack(pool, boat.id, trackId))!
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
    return (await getTrack(pool, boat.id, id))!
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
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx: do not buffer the stream
    })
    res.write('retry: 5000\n\n')

    let id = 0
    let closed = false
    let unsubscribe: (() => void) | undefined
    const end = () => {
      if (closed) return
      closed = true
      clearInterval(ping)
      unsubscribe?.()
      res.end()
    }
    const send = (event: string, data: unknown) => {
      if (!closed) res.write(`id: ${++id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    const ping = setInterval(() => {
      sessionStillValid(pool, req).then(
        (valid) => (valid ? res.write(': ping\n\n') : end()),
        () => res.write(': ping\n\n'), // database hiccup: keep the stream, check again next time
      )
    }, opts.pingMs ?? 25_000)
    req.raw.on('close', end)

    try {
      unsubscribe = await hub.subscribe(boat.id, send, end)
      if (closed) unsubscribe()
    } catch (err) {
      req.log.warn({ err: { message: (err as Error).message } }, 'event stream failed to start')
      end()
    }
  })
}
