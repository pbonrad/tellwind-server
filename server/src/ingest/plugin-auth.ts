import { createHash } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { authenticate, bearerToken, type AuthenticatedKey } from '../keys.ts'
import { RateLimiter } from '../rate-limit.ts'

/**
 * The Signal K plugin's API key, checked in `onRequest`: rate limit first, then the key, all before the body is
 * read. `keyOf` gives the key of a request that passed.
 */
export function pluginAuthentication(pool: Pool, rateLimitPerMinute: number) {
  const limiter = rateLimitPerMinute > 0 ? new RateLimiter(rateLimitPerMinute) : undefined
  const keys = new WeakMap<object, AuthenticatedKey>()

  const onRequest = async (req: FastifyRequest) => {
    const token = bearerToken(req.headers.authorization)
    if (limiter) {
      const bucket = token ? 'k:' + createHash('sha256').update(token).digest('base64url') : 'ip:' + req.ip
      const retryAfter = limiter.hit(bucket)
      if (retryAfter !== undefined) {
        throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
      }
    }
    if (!token) throw new HttpError(401, 'unauthorized', 'Missing API key')
    const key = await authenticate(pool, token)
    if (!key) throw new HttpError(401, 'unauthorized', 'Invalid API key')
    // one source per boat: a boat set to phones takes no plugin uploads (the plugin stops on 403)
    if (key.boatSource !== 'signalk') throw new HttpError(403, 'forbidden', 'This boat records with phones, not the Signal K plugin')
    keys.set(req, key)
  }

  return { onRequest, keyOf: (req: FastifyRequest) => keys.get(req)! }
}

/** The boat a request (not an upload) names must be the key's. No binding: the first upload links a new boat. */
export function checkBoat(key: AuthenticatedKey, boatId: unknown): void {
  if (typeof boatId !== 'string' || boatId === '') throw new HttpError(422, 'invalid', 'boatId: required')
  if (key.boatSignalkId !== null && boatId !== key.boatSignalkId) throw new HttpError(403, 'forbidden', 'Key not allowed for this boat')
}
