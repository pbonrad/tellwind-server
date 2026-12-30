import type { FastifyInstance, FastifyRequest } from 'fastify'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { bearerToken, noteClient } from '../keys.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { authenticateUserKey } from '../user-keys.ts'
import type { WeatherNow } from '../weather/now.ts'
import { boatServer } from './tools.ts'

export interface McpOptions {
  pool: Pool
  weatherNow?: WeatherNow
  geocoder?: Geocoder
  rateLimitPerMinute: number
}

/** Questions are small: a tool's name and a few arguments. */
const MAX_BODY_BYTES = 64 * 1024

/**
 * POST /api/v1/mcp: the Model Context Protocol, for AI assistants that ask about the boat (tools.ts; read-only).
 * `Authorization: Bearer <mcp key>`, checked before the body is read; the key alone decides which boat is meant.
 * Each request stands alone: no sessions, no streams kept open. The SDK speaks the current protocol and the older ones.
 */
export async function mcpRoutes(app: FastifyInstance, opts: McpOptions): Promise<void> {
  const { pool } = opts
  const limiter = opts.rateLimitPerMinute > 0 ? new RateLimiter(opts.rateLimitPerMinute) : undefined
  const keys = new WeakMap<FastifyRequest, { keyId: string; boatId: string }>()

  const handler = createMcpHandler(
    ({ authInfo }) => boatServer(String(authInfo!.extra!['boatId']), { pool, weatherNow: opts.weatherNow, geocoder: opts.geocoder, log: app.log }),
    {
      maxSubscriptions: 0, // nothing here changes while an assistant listens
      onerror: (err) => app.log.debug({ err: { message: err.message } }, 'mcp request refused'),
    },
  )
  app.addHook('onClose', async () => handler.close())

  const authenticate = async (req: FastifyRequest) => {
    const retryAfter = limiter?.hit(`mcp:${req.ip}`)
    if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests, try again in a minute', { 'Retry-After': String(retryAfter) })
    const token = bearerToken(req.headers.authorization)
    const key = token ? await authenticateUserKey(pool, 'mcp', token) : undefined
    if (!key) throw new HttpError(401, 'unauthorized', 'The key does not work: create a new one in Tellwind’s Settings', { 'WWW-Authenticate': 'Bearer' })
    keys.set(req, key)
  }

  app.post('/api/v1/mcp', { onRequest: authenticate, bodyLimit: MAX_BODY_BYTES }, async (req, reply) => {
    const key = keys.get(req)!
    await noteClient(pool, key.keyId, req.headers['user-agent'])
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      // the SDK needs neither the key nor the size of a body that is parsed already
      if (value !== undefined && !['authorization', 'cookie', 'content-length'].includes(name)) headers.set(name, String(value))
    }
    const answer = await handler.fetch(new Request(`${req.protocol}://${req.host}/api/v1/mcp`, { method: 'POST', headers, body: JSON.stringify(req.body) }), {
      parsedBody: req.body,
      authInfo: { token: '', clientId: key.keyId, scopes: [], extra: { boatId: key.boatId } },
    })
    reply.code(answer.status).header('Cache-Control', 'no-store')
    const type = answer.headers.get('content-type')
    if (type) reply.type(type)
    return reply.send(await answer.text())
  })

  // older clients ask for a stream or end a session: there are none
  app.route({
    method: ['GET', 'DELETE'],
    url: '/api/v1/mcp',
    handler: async () => {
      throw new HttpError(405, 'method_not_allowed', 'POST only', { Allow: 'POST' })
    },
  })
}
