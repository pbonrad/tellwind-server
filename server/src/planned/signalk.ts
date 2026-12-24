import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { describeErrors, ingestSpec } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { openRequest, storePoints, type TracksPart } from '../import/signalk.ts'
import { checkBoat, pluginAuthentication } from '../ingest/plugin-auth.ts'
import type { LiveHub } from '../live/hub.ts'
import type { Place } from '../tracks/geocode.ts'
import { commandFor, noteSeen, storeReport, type CourseReport } from './course.ts'
import { alongRoute } from './destination.ts'
import { LONGEST_LINE_M, tooLong } from '../geo/line.ts'
import { clean, MAX_POINTS_PER_ROUTE } from './parse.ts'
import { deleteRoute, saveRoutes } from './routes.ts'

export interface BoatSyncOptions {
  pool: Pool
  hub: LiveHub
  rateLimitPerMinute: number
  /** Place names are to be looked up: kicks the worker. */
  onWorkDue: (boatId: string) => void
}

const MAX_WAIT = 55 // s; common proxies give up on a silent request after 60
const ROUTE_BYTES = 3 * 1024 * 1024
const TRACKS_BYTES = 1024 * 1024 // 5000 points
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const validateRoute = ingestSpec.compile({ $ref: '#/components/schemas/BoatRouteRequest' })
const validateTracks = ingestSpec.compile({ $ref: '#/components/schemas/BoatTracksRequest' })
const validateCourse = ingestSpec.compile({ $ref: '#/components/schemas/BoatCourseReport' })

interface RouteRow {
  row: string
  id: string
  provider: string | null
  hash: string
  start: Place | null
  end: Place | null
  slat: number
  slon: number
  elat: number
  elon: number
}

const COLUMNS = `id::text AS row, signalk_id::text AS id, signalk_provider AS provider, left(geom_hash, 16) AS hash, start_place AS start, end_place AS end,
  ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon, ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon`

const coordinate = (lat: number, lon: number) => `${Math.abs(lat).toFixed(2)}${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(2)}${lon < 0 ? 'W' : 'E'}`

/** "Lelystad - Stavoren": a route is named by its ends and runs both ways. */
const nameOf = (r: RouteRow) => `${r.start?.name ?? coordinate(r.slat, r.slon)} - ${r.end?.name ?? coordinate(r.elat, r.elon)}`

/** Routes are not shared on this boat: nothing but a search for tracks. */
async function tracksPlan(pool: Pool, boatId: string) {
  const plan = { routes: [], deleted: [], destination: null, tracks: await openRequest(pool, boatId) }
  return { rev: revOf([plan]), plan, command: null, rowOf: () => undefined, destinationRow: undefined }
}

const revOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16)

/** What the boat is to know. `rev` leaves out what changes by itself (how far along, the time left). */
async function boatPlan(pool: Pool, boatId: string) {
  const [routes, deleted, destination, command, tracks] = await Promise.all([
    pool.query<RouteRow>(`SELECT ${COLUMNS} FROM planned_routes WHERE boat_id = $1 ORDER BY planned_routes.id`, [boatId]),
    pool.query<{ id: string; provider: string }>(
      `SELECT signalk_id::text AS id, signalk_provider AS provider FROM route_deletions
        WHERE boat_id = $1 AND signalk_provider IS NOT NULL AND confirmed_at IS NULL ORDER BY deleted_at, signalk_id`,
      [boatId],
    ),
    pool.query<{ row: string; id: string; reverse: boolean; set_at: Date }>(
      `SELECT r.id::text AS row, r.signalk_id::text AS id, d.reverse, d.set_at FROM boat_destinations d JOIN planned_routes r ON r.id = d.route_id
        WHERE d.boat_id = $1 AND d.ended_at IS NULL`,
      [boatId],
    ),
    commandFor(pool, boatId),
    openRequest(pool, boatId),
  ])
  const d = destination.rows[0]
  const plan = {
    routes: routes.rows.map((r) => ({ id: r.id, name: nameOf(r), hash: r.hash, provider: r.provider })),
    deleted: deleted.rows,
    destination: d ? { routeId: d.id, reverse: d.reverse, setAt: d.set_at.toISOString() } : null,
    tracks,
  }
  const rev = revOf([plan, command?.id ?? null])
  return { rev, plan, command, rowOf: (id: string | null) => routes.rows.find((r) => r.id === id)?.row, destinationRow: d?.row }
}

/**
 * The boat's side of planned routes and the course (contract 2.3, release 0.26), for the Signal K plugin with its API
 * key. The plan is a long poll: the boat is behind a router, so it asks and the answer waits for a change.
 */
export async function boatSyncRoutes(app: FastifyInstance, opts: BoatSyncOptions): Promise<void> {
  const { pool, hub } = opts
  const { onRequest, keyOf } = pluginAuthentication(pool, opts.rateLimitPerMinute)

  const routeParam = (params: unknown) => {
    const { id } = params as { id: string }
    if (!UUID.test(id)) throw new HttpError(422, 'invalid', 'id: a UUID')
    return id.toLowerCase()
  }

  const planOf = (boatId: string, only: boolean) => (only ? tracksPlan(pool, boatId) : boatPlan(pool, boatId))

  /** Resolves when the plan is no longer `rev`, after `seconds`, or when the client or the server goes. */
  async function changed(boatId: string, rev: string, seconds: number, reply: FastifyReply, only: boolean): Promise<void> {
    let done!: () => void
    const finished = new Promise<void>((resolve) => (done = resolve))
    const timer = setTimeout(done, seconds * 1000)
    reply.raw.once('close', done)
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = await hub.subscribe(
        boatId,
        { key: only ? 'plan-tracks' : 'plan', load: async () => ({ rev: (await planOf(boatId, only)).rev }), sections: ['rev'], initialEvent: 'plan' },
        (event, data) => {
          if ((event === 'plan' ? (data as { rev: string }).rev : data) !== rev) done()
        },
        () => {
          // the server is stopping: a connection kept alive after the answer would hold it up
          reply.header('connection', 'close')
          done()
        },
      )
      await finished
    } finally {
      clearTimeout(timer)
      reply.raw.off('close', done)
      unsubscribe?.()
    }
  }

  app.get('/api/v1/boat/plan', { onRequest }, async (req, reply) => {
    const key = keyOf(req)
    const q = req.query as { boatId?: string; rev?: string; wait?: string; features?: string; only?: string }
    checkBoat(key, q.boatId)
    const wait = Number(q.wait ?? 0)
    if (!Number.isInteger(wait) || wait < 0 || wait > MAX_WAIT) throw new HttpError(422, 'invalid', `wait: 0 … ${MAX_WAIT}`)
    const only = q.only === 'tracks'
    await noteSeen(pool, key.boatId, { tracks: (q.features ?? '').split(',').includes('tracks'), routes: !only })
    let current: Awaited<ReturnType<typeof planOf>> = await planOf(key.boatId, only)
    if (current.rev === q.rev) {
      if (wait) await changed(key.boatId, current.rev, wait, reply, only)
      current = await planOf(key.boatId, only)
      if (current.rev === q.rev) return reply.code(204).send()
    }
    const { rev, plan, command, destinationRow } = current
    const along = (row: string | undefined, reverse: boolean) => (row ? alongRoute(pool, key.boatId, row, reverse) : null)
    return {
      rev,
      ...plan,
      destination: plan.destination && { ...plan.destination, along: await along(destinationRow, plan.destination.reverse) },
      command: command && { ...command, along: await along(current.rowOf(command.routeId), command.reverse) },
    }
  })

  app.get('/api/v1/boat/routes/:id', { onRequest }, async (req) => {
    const key = keyOf(req)
    checkBoat(key, (req.query as { boatId?: string }).boatId)
    const { rows } = await pool.query<RouteRow & { distance: number; line: { coordinates: number[][] } }>(
      `SELECT ${COLUMNS}, distance_m AS distance, ST_AsGeoJSON(geom::geometry, 7)::json AS line FROM planned_routes WHERE boat_id = $1 AND signalk_id = $2`,
      [key.boatId, routeParam(req.params)],
    )
    const r = rows[0]
    if (!r) throw new HttpError(404, 'not_found', 'Unknown route')
    return {
      id: r.id,
      name: nameOf(r),
      hash: r.hash,
      provider: r.provider,
      startName: r.start?.name ?? null,
      endName: r.end?.name ?? null,
      distance: r.distance,
      coordinates: r.line.coordinates,
    }
  })

  app.put('/api/v1/boat/routes/:id', { onRequest, bodyLimit: ROUTE_BYTES }, async (req) => {
    const key = keyOf(req)
    const id = routeParam(req.params)
    if (!validateRoute(req.body)) throw new HttpError(422, 'invalid', describeErrors(validateRoute.errors))
    const body = req.body as { boatId: string; provider: string | null; coordinates: Array<[number, number]> }
    checkBoat(key, body.boatId)
    const coordinates = clean(body.coordinates.map(([lon, lat]) => [lon, lat]))
    if (coordinates.length < 2 || coordinates.length > MAX_POINTS_PER_ROUTE) throw new HttpError(422, 'invalid', 'coordinates: at least two different positions')
    if (tooLong(coordinates)) throw new HttpError(422, 'invalid', `coordinates: at most ${LONGEST_LINE_M / 1000} km`)
    // deleted in Tellwind: another provider's until the boat has deleted it too, Tellwind's own for good
    const gone = await pool.query('SELECT 1 FROM route_deletions WHERE boat_id = $1 AND signalk_id = $2 AND (signalk_provider IS NULL OR confirmed_at IS NULL)', [key.boatId, id])
    if (gone.rowCount) return { id, outcome: 'deleted' }
    // no geocoder: many routes may come at once, the worker names them
    const [saved] = await saveRoutes(pool, key.boatId, [{ creator: 'Signal K', externalKey: null, coordinates }], { signalk: { id, provider: body.provider } })
    if (!saved) return { id, outcome: 'deleted' } // deleted in the same moment
    const { rows } = await pool.query<{ id: string }>('SELECT signalk_id::text AS id FROM planned_routes WHERE id = $1', [saved.route.id])
    req.log.info({ boat: key.boatId, route: saved.route.id, outcome: saved.outcome }, 'route from the boat')
    if (saved.outcome !== 'unchanged') opts.onWorkDue(key.boatId)
    hub.notify(key.boatId)
    return { id: rows[0]?.id ?? id, outcome: saved.outcome }
  })

  app.delete('/api/v1/boat/routes/:id', { onRequest }, async (req, reply) => {
    const key = keyOf(req)
    checkBoat(key, (req.query as { boatId?: string }).boatId)
    const id = routeParam(req.params)
    await pool.query('UPDATE route_deletions SET confirmed_at = now() WHERE boat_id = $1 AND signalk_id = $2', [key.boatId, id])
    const { rows } = await pool.query<{ id: string }>('SELECT id::text FROM planned_routes WHERE boat_id = $1 AND signalk_id = $2', [key.boatId, id])
    if (rows[0] && (await deleteRoute(pool, key.boatId, rows[0].id, { onBoard: true }))) req.log.info({ boat: key.boatId, route: rows[0].id }, 'route deleted on board')
    hub.notify(key.boatId)
    return reply.code(204).send()
  })

  app.put('/api/v1/boat/tracks', { onRequest, bodyLimit: TRACKS_BYTES }, async (req, reply) => {
    const key = keyOf(req)
    if (!validateTracks(req.body)) throw new HttpError(422, 'invalid', describeErrors(validateTracks.errors))
    const body = req.body as TracksPart & { boatId: string }
    checkBoat(key, body.boatId)
    await storePoints(pool, key.boatId, body)
    if (body.done) req.log.info({ boat: key.boatId, problem: body.problem }, 'tracks from the boat')
    hub.notify(key.boatId)
    return reply.code(204).send()
  })

  app.put('/api/v1/boat/course', { onRequest, bodyLimit: 16 * 1024 }, async (req, reply) => {
    const key = keyOf(req)
    if (!validateCourse(req.body)) throw new HttpError(422, 'invalid', describeErrors(validateCourse.errors))
    const body = req.body as CourseReport & { boatId: string }
    checkBoat(key, body.boatId)
    await storeReport(pool, key.boatId, body)
    hub.notify(key.boatId)
    return reply.code(204).send()
  })
}
