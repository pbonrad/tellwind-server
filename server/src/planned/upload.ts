import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { bearerToken, noteClient } from '../keys.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { authenticateUserKey } from '../user-keys.ts'
import { importRoutes, ROUTE_MAX_BYTES } from './api.ts'
import type { DestinationProblem } from './destination.ts'
import { parseRoutes } from './parse.ts'
import type { PlannedRouteDto, SaveOutcome } from './routes.ts'

export interface RouteUploadOptions {
  pool: Pool
  geocoder?: Geocoder
  rateLimitPerMinute: number
  onWorkDue: (boatId: string) => void
  onChanged: (boatId: string) => void
}

/** Why the route did not become the destination, as the end of a sentence. */
const PROBLEM_TEXT: Record<DestinationProblem, string> = {
  several_routes: 'the file has several routes',
  no_position: 'the boat has reported no position yet',
  not_near: 'it does not pass near the boat',
  there: 'the boat is there already',
}

/** "Lelystad ↔ Stavoren", as the web app names routes; "The route" while neither end has a name yet. */
function routeLabel(r: PlannedRouteDto): string {
  const [from, to] = [r.start.place?.name, r.end.place?.name]
  return from && to ? `${from} ↔ ${to}` : to ? `Route to ${to}` : from ? `Route from ${from}` : 'The route'
}

const OUTCOME_TEXT: Record<SaveOutcome, string> = { added: 'added', updated: 'updated', unchanged: 'already there' }

/** The answer for what was saved (one sentence, shown by the Shortcut as it is). */
export function uploadAnswer(saved: Array<{ outcome: SaveOutcome; route: PlannedRouteDto }>, destination: { problem: DestinationProblem | null } | null): string {
  let text: string
  if (saved.length === 1) {
    text = `${routeLabel(saved[0]!.route)} ${OUTCOME_TEXT[saved[0]!.outcome]}`
  } else {
    const count = (o: SaveOutcome) => saved.filter((s) => s.outcome === o).length
    const parts = (['added', 'updated', 'unchanged'] as const).filter((o) => count(o)).map((o) => `${count(o)} ${OUTCOME_TEXT[o]}`)
    text = `${saved.length} routes: ${parts.join(', ')}`
  }
  if (destination) text += destination.problem === null ? ' and set as destination' : ', but not set as destination: ' + PROBLEM_TEXT[destination.problem]
  return `${text}.`
}

/**
 * POST /api/v1/route-upload[?destination=true] (release 0.15): a route file as the body, any Content-Type, the
 * format told by its content; `Authorization: Bearer <routes key>`. Made for an iOS Shortcut that shares an
 * export from Navionics: every answer, errors too, is one sentence of plain text, which the Shortcut shows.
 */
export async function routeUpload(app: FastifyInstance, opts: RouteUploadOptions): Promise<void> {
  const { pool } = opts
  const limiter = opts.rateLimitPerMinute > 0 ? new RateLimiter(opts.rateLimitPerMinute) : undefined
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: ROUTE_MAX_BYTES }, (_req, body, done) => done(null, body))

  // errors (from the shared handler, as JSON) become their message in plain text
  app.addHook('onSend', async (_req, reply, payload) => {
    if (typeof payload !== 'string' || !String(reply.getHeader('content-type') ?? '').startsWith('application/json')) return payload
    const body = JSON.parse(payload) as { error?: string; message?: string }
    reply.type('text/plain; charset=utf-8')
    return `${sentence(UPLOAD_ERRORS[body.error ?? ''] ?? body.message ?? body.error ?? 'Something went wrong')}\n`
  })

  const keyOf = new WeakMap<FastifyRequest, string>()
  app.post(
    '/api/v1/route-upload',
    {
      bodyLimit: ROUTE_MAX_BYTES,
      // before the body is read: strangers can't make the server take in files
      onRequest: async (req) => {
        const retryAfter = limiter?.hit('routes:' + req.ip)
        if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many uploads, try again in a minute', { 'Retry-After': String(retryAfter) })
        const token = bearerToken(req.headers.authorization)
        if (!token) throw new HttpError(401, 'unauthorized', 'No key: put "Authorization: Bearer <key>" in the request’s headers')
        const key = await authenticateUserKey(pool, 'routes', token)
        if (!key) throw new HttpError(401, 'unauthorized', 'The key does not work: create a new one in Tellwind’s Settings')
        keyOf.set(req, key.boatId)
        await noteClient(pool, key.keyId, req.headers['user-agent'])
      },
    },
    async (req, reply) => {
      const boatId = keyOf.get(req)!
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'bad_request', 'No file arrived: send the route file as the request’s body')
      const destination = (req.query as { destination?: string }).destination === 'true'
      const { saved, destination: set } = await importRoutes(pool, boatId, parseRoutes(req.body), { geocoder: opts.geocoder, destination })
      req.log.info({ boatId, routes: saved.length, destination: set?.ok ?? null }, 'routes received')
      opts.onWorkDue(boatId)
      opts.onChanged(boatId)
      return reply
        .code(saved.some((s) => s.outcome === 'added') ? 201 : 200)
        .type('text/plain; charset=utf-8')
        .send(`${uploadAnswer(saved, set)}\n`)
    },
  )
}

/** "No route found in the file" → "No route found in the file." */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/** Error answers worded for whoever reads them on a phone (others keep the server's message). */
const UPLOAD_ERRORS: Record<string, string> = {
  too_large: 'The file is too large for a route (10 MB at most).',
  internal: 'Something went wrong on the server. Try again later.',
}
