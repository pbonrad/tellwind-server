import type { FastifyInstance } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { bearerToken, noteClient } from '../keys.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { authenticateUserKey } from '../user-keys.ts'
import type { WeatherNow } from '../weather/now.ts'
import { statusText, widgetStatus } from './status.ts'

export interface WidgetOptions {
  pool: Pool
  weatherNow?: WeatherNow
  geocoder?: Geocoder
  rateLimitPerMinute: number
}

/**
 * GET /api/v1/boat-status[?format=text]: the boat's status for a widget (JSON) or an Apple Shortcut (plain text,
 * errors too: the Shortcut shows them as they are). `Authorization: Bearer <widget key>`, never in the URL.
 */
export async function widgetRoutes(app: FastifyInstance, opts: WidgetOptions): Promise<void> {
  const { pool } = opts
  const limiter = opts.rateLimitPerMinute > 0 ? new RateLimiter(opts.rateLimitPerMinute) : undefined

  app.addHook('onSend', async (req, reply, payload) => {
    if ((req.query as { format?: string }).format !== 'text' || typeof payload !== 'string') return payload
    if (!String(reply.getHeader('content-type') ?? '').startsWith('application/json')) return payload
    const body = JSON.parse(payload) as { error?: string; message?: string }
    reply.type('text/plain; charset=utf-8')
    return `${body.error === 'internal' ? 'Something went wrong on the server' : (body.message ?? 'Something went wrong')}.\n`
  })

  app.get('/api/v1/boat-status', async (req, reply) => {
    const retryAfter = limiter?.hit(`widget:${req.ip}`)
    if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests, try again in a minute', { 'Retry-After': String(retryAfter) })
    const token = bearerToken(req.headers.authorization)
    const key = token ? await authenticateUserKey(pool, 'widget', token) : undefined
    if (!key) throw new HttpError(401, 'unauthorized', 'The key does not work: create a new one in Tellwind’s Settings')
    await noteClient(pool, key.keyId, req.headers['user-agent'])
    const status = await widgetStatus(pool, key.boatId, { weatherNow: opts.weatherNow, geocoder: opts.geocoder, log: req.log })
    reply.header('Cache-Control', 'no-store')
    if ((req.query as { format?: string }).format === 'text') return reply.type('text/plain; charset=utf-8').send(`${statusText(status)}\n`)
    return status
  })
}
