import { createHash } from 'node:crypto'
import { createGunzip, type Gunzip } from 'node:zlib'
import type { FastifyInstance } from 'fastify'
import { describeErrors, MAX_RECORDS, validateIngestRequest } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { authenticate, bearerToken, bindSignalkId, noteClient, type AuthenticatedKey } from '../keys.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { OutlierParams } from '../tracks/outliers.ts'
import { SCHEMA_VERSION, type IntervalRecord } from '../records.ts'
import { storeBatch } from './store.ts'

export interface IngestOptions {
  pool: Pool
  /** Cap on the decompressed body; above it → 413 (the plugin halves its batch). */
  maxBodyBytes: number
  /** Requests per minute per API key (or per IP without a key); 0 disables. */
  rateLimitPerMinute: number
  /** GPS glitch detection. */
  outliers: OutlierParams
  /** Called after a batch was stored, with the boat's id (track worker, live dashboards). */
  onIngested?: (boatId: string) => void
}

interface IngestBody {
  schemaVersion: typeof SCHEMA_VERSION
  boatId: string
  sentAt: string
  records: IntervalRecord[]
}

// Earliest accepted snapshot time. Older stamps mean a boat clock that was never set.
const MIN_TS = Date.UTC(2000, 0, 1)

const keyOf = new WeakMap<object, AuthenticatedKey>()

export async function ingestRoutes(app: FastifyInstance, opts: IngestOptions): Promise<void> {
  const limiter = opts.rateLimitPerMinute > 0 ? new RateLimiter(opts.rateLimitPerMinute) : undefined

  app.post(
    '/api/v1/ingest',
    {
      bodyLimit: opts.maxBodyBytes,

      // Before the body is read: rate limit, then authenticate. Anonymous bodies are never decompressed.
      onRequest: async (req) => {
        const token = bearerToken(req.headers.authorization)
        if (limiter) {
          const bucket = token ? 'k:' + createHash('sha256').update(token).digest('base64url') : 'ip:' + req.ip
          const retryAfter = limiter.hit(bucket)
          if (retryAfter !== undefined) {
            throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
          }
        }
        if (!token) throw new HttpError(401, 'unauthorized', 'Missing API key')
        const key = await authenticate(opts.pool, token)
        if (!key) throw new HttpError(401, 'unauthorized', 'Invalid API key')
        // one source per boat: a boat set to phones takes no plugin uploads (the plugin stops on 403)
        if (key.boatSource !== 'signalk') throw new HttpError(403, 'forbidden', 'This boat records with phones, not the Signal K plugin')
        keyOf.set(req, key)
      },

      // gzip or identity. The body limit applies to the decompressed bytes (gzip bomb guard).
      preParsing: async (req, reply, payload) => {
        const mediaType = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
        if (mediaType !== 'application/json') {
          throw new HttpError(400, 'unsupported_media_type', 'Content-Type must be application/json')
        }
        const encoding = (req.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
        if (encoding === 'identity' || encoding === '') return payload
        if (encoding !== 'gzip') {
          throw new HttpError(400, 'unsupported_encoding', 'Content-Encoding must be gzip or identity')
        }
        const gunzip = createGunzip() as Gunzip & { receivedEncodedLength: number }
        gunzip.receivedEncodedLength = 0
        payload.on('data', (chunk: Buffer) => {
          gunzip.receivedEncodedLength += chunk.length
        })
        // Plain pipe, not pipeline(): tearing down the decompressor must not destroy the request,
        // whose rest is drained before an error is answered (errors.ts, drainRequest).
        payload.pipe(gunzip)
        payload.once('error', (err) => gunzip.destroy(err))
        // Stop decompressing once a reply went out (e.g. 413 after the limit was hit).
        reply.raw.once('finish', () => gunzip.destroy())
        return gunzip
      },
    },

    async (req) => {
      const key = keyOf.get(req)!
      const body = req.body as Partial<IngestBody> | null
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new HttpError(422, 'invalid', 'body must be a JSON object')
      }
      // only the current contract; withdrawn versions (1) and unknown ones are refused, never guessed
      if (body.schemaVersion !== SCHEMA_VERSION) {
        throw new HttpError(422, 'invalid', `unsupported schemaVersion ${JSON.stringify(body.schemaVersion)}`)
      }
      if (Array.isArray(body.records) && body.records.length > MAX_RECORDS) {
        throw new HttpError(413, 'too_large', `at most ${MAX_RECORDS} records per request`)
      }
      if (!validateIngestRequest(body)) {
        throw new HttpError(422, 'invalid', describeErrors(validateIngestRequest.errors))
      }
      const valid = body as IngestBody
      // The key identifies the boat. A boat set up in the web app learns its Signal K id from its
      // first upload; afterwards another id means the key is used on another boat.
      if (key.boatSignalkId === null && (await bindSignalkId(opts.pool, key.boatId, valid.boatId))) {
        key.boatSignalkId = valid.boatId
        req.log.info({ boat: valid.boatId, boatNumber: key.boatId }, 'boat linked to its Signal K id')
      }
      if (valid.boatId !== key.boatSignalkId) {
        throw new HttpError(403, 'forbidden', 'Key not allowed for this boat')
      }

      const records = valid.records.map((r, i) => {
        const t = Date.parse(r.ts)
        if (!(t >= MIN_TS)) throw new HttpError(422, 'invalid', `/records/${i}/ts: before 2000-01-01`)
        return { ts: new Date(t).toISOString(), intervalSeconds: r.intervalSeconds, samples: r.samples, values: r.values }
      })
      const sentAt = Date.parse(valid.sentAt)

      const result = await storeBatch(opts.pool, {
        boatId: key.boatId,
        apiKeyId: key.keyId,
        sentAt: new Date(sentAt).toISOString(),
        records,
      }, opts.outliers)
      await noteClient(opts.pool, key.keyId, req.headers['user-agent'])
      req.log.info(
        {
          boat: key.boatSignalkId,
          records: records.length,
          accepted: result.accepted,
          duplicates: result.duplicates,
          clockSkewSeconds: Math.round((Date.now() - sentAt) / 1000),
        },
        'ingest',
      )
      opts.onIngested?.(key.boatId)
      return { accepted: result.accepted, duplicates: result.duplicates }
    },
  )
}
