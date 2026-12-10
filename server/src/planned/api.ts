import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getUserBoat } from '../api/queries.ts'
import { currentUser, requireUser } from '../auth/routes.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { parseRoutes } from './parse.ts'
import { deleteRoute, getRoute, listRoutes, previewRoutes, routeFromTrack, saveRoutes, updateRoute, type RouteUpdate } from './routes.ts'

/** Largest route file: planned routes are small (Navionics: about 70 bytes a point). */
export const ROUTE_MAX_BYTES = 10 * 1024 * 1024

export interface PlannedRouteOptions {
  pool: Pool
  geocoder?: Geocoder
  /** Place names are to be looked up: kicks the worker. */
  onWorkDue: (boatId: string) => void
}

const validateUpdate = apiSpec.compile({ $ref: '#/components/schemas/PlannedRouteUpdate' })
const validateFromTrack = apiSpec.compile({ $ref: '#/components/schemas/RouteFromTrack' })

function validBody<T>(validate: ReturnType<typeof apiSpec.compile>, body: unknown): T {
  if (!validate(body)) throw new HttpError(400, 'bad_request', describeErrors(validate.errors))
  return body as T
}

/** Planned routes (owner and crew). */
export async function plannedRoutes(app: FastifyInstance, opts: PlannedRouteOptions): Promise<void> {
  const { pool, geocoder } = opts
  const auth = { onRequest: requireUser(pool) }
  const base = '/api/v1/boats/:boatId/routes'

  const boatFor = async (req: FastifyRequest) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    return boat
  }
  const routeId = (req: FastifyRequest) => (req.params as { routeId: string }).routeId
  const unknown = () => new HttpError(404, 'not_found', 'Unknown route')

  app.get(base, auth, async (req) => ({ routes: await listRoutes(pool, (await boatFor(req)).id) }))

  app.get(`${base}/:routeId`, auth, async (req) => {
    const route = await getRoute(pool, (await boatFor(req)).id, routeId(req))
    if (!route) throw unknown()
    return route
  })

  app.patch(`${base}/:routeId`, auth, async (req) => {
    const boat = await boatFor(req)
    const update = validBody<RouteUpdate>(validateUpdate, req.body)
    if (!(await updateRoute(pool, boat.id, routeId(req), update))) throw unknown()
    if (update.startPlace === null || update.endPlace === null) opts.onWorkDue(boat.id)
    return (await getRoute(pool, boat.id, routeId(req))) ?? Promise.reject(unknown())
  })

  app.delete(`${base}/:routeId`, auth, async (req, reply) => {
    const boat = await boatFor(req)
    if (!(await deleteRoute(pool, boat.id, routeId(req)))) throw unknown()
    req.log.info({ boatId: boat.id, route: routeId(req) }, 'route deleted')
    return reply.code(204).send()
  })

  app.post(`${base}/from-track`, auth, async (req, reply) => {
    const boat = await boatFor(req)
    const saved = await routeFromTrack(pool, boat.id, validBody<{ trackId: string }>(validateFromTrack, req.body).trackId)
    if (!saved) throw new HttpError(404, 'not_found', 'Unknown track')
    opts.onWorkDue(boat.id)
    return reply.code(201).send(saved)
  })

  // files: here every request body is read as raw bytes (after the session was checked)
  await app.register(async (files) => {
    const fileAuth = { ...auth, bodyLimit: ROUTE_MAX_BYTES }
    files.removeAllContentTypeParsers()
    files.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: ROUTE_MAX_BYTES }, (_req, body, done) => done(null, body))

    const read = (req: FastifyRequest) => {
      const fileName = (req.query as { fileName?: string }).fileName?.trim()
      if (!fileName || fileName.length > 255) throw new HttpError(400, 'bad_request', 'fileName required')
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'bad_request', 'the file is the request body')
      return { fileName, routes: parseRoutes(req.body, fileName) }
    }

    files.post(`${base}/preview`, fileAuth, async (req) => {
      const boat = await boatFor(req)
      return { routes: await previewRoutes(pool, boat.id, read(req).routes, geocoder) }
    })

    files.post(base, fileAuth, async (req, reply) => {
      const boat = await boatFor(req)
      const { fileName, routes } = read(req)
      const saved = await saveRoutes(pool, boat.id, routes, { fileName, geocoder })
      req.log.info({ boatId: boat.id, routes: saved.length }, 'routes imported')
      opts.onWorkDue(boat.id)
      return reply.code(201).send({ routes: saved })
    })
  })
}
