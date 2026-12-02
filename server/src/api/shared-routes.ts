import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Feed, LiveHub } from '../live/hub.ts'
import { RateLimiter } from '../rate-limit.ts'
import { resolveShare, sharedView } from '../shares/shares.ts'
import { streamFeed } from './sse.ts'

export interface SharedOptions {
  pool: Pool
  hub: LiveHub
  pingMs?: number
  /** Requests per minute per IP on the public endpoints. */
  perMinute?: number
}

/** Public, read-only pages behind share links (no login). */
export async function sharedRoutes(app: FastifyInstance, opts: SharedOptions): Promise<void> {
  const { pool, hub } = opts
  const limiter = new RateLimiter(opts.perMinute ?? 120)

  const limit = async (req: FastifyRequest) => {
    const retryAfter = limiter.hit(req.ip)
    if (retryAfter !== undefined) {
      throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
    }
  }
  const notFound = () => new HttpError(404, 'not_found', 'Unknown or expired link')

  app.get('/api/v1/shared/:token', { onRequest: limit }, async (req) => {
    const share = await resolveShare(pool, (req.params as { token: string }).token)
    const view = share && (await sharedView(pool, share))
    if (!view) throw notFound()
    return view
  })

  app.get('/api/v1/shared/:token/events', { onRequest: limit }, async (req, reply) => {
    const { token } = req.params as { token: string }
    const share = await resolveShare(pool, token)
    const view = share && (await sharedView(pool, share))
    if (!share || !view) throw notFound()
    if (!view.live) throw new HttpError(409, 'not_live', 'Not live: the trip is not current or the track has ended')

    const feed: Feed = {
      key: `share:${token}`,
      load: async () => {
        const current = await resolveShare(pool, token) // deleted or expired: ends the stream
        const v = current && (await sharedView(pool, current))
        return v ? ({ ...v } as Record<string, unknown>) : undefined
      },
      // `live` last: when it turns false the other final changes have gone out already
      sections: ['trip', 'summary', 'tracks', 'track', 'status', 'latest', 'weather', 'live'],
      initialEvent: 'shared',
    }
    await streamFeed(req, reply, {
      hub,
      boatId: share.boat_id,
      feed,
      pingMs: opts.pingMs ?? 25_000,
      stillValid: async () => (await resolveShare(pool, token)) !== undefined,
      endAfter: (event, data) => event === 'live' && data === false,
    })
  })
}
