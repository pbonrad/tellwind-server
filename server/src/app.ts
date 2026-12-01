import Fastify, { type FastifyInstance } from 'fastify'
import type { Writable } from 'node:stream'
import type { Config } from './config.ts'
import type { Pool } from './db.ts'
import { registerErrorHandling } from './errors.ts'
import { ingestRoutes } from './ingest/route.ts'

export interface AppDeps {
  config: Pick<Config, 'logLevel' | 'trustProxy' | 'maxBodyBytes' | 'rateLimitPerMinute'>
  pool: Pool
  /** `false` silences logging (tests); a stream captures it (tests that inspect logs). */
  logger?: boolean | Writable
  /** Called after each stored ingest batch. */
  onIngested?: () => void
}

export function buildApp({ config, pool, logger = true, onIngested }: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: logger
      ? {
          level: config.logLevel,
          // API keys must never reach the logs, whatever a serializer decides to include.
          redact: { paths: ['req.headers.authorization', 'headers.authorization'], censor: '[redacted]' },
          ...(logger === true ? {} : { stream: logger }),
        }
      : false,
    trustProxy: config.trustProxy,
  })

  registerErrorHandling(app)

  /** Liveness: the process is up. */
  app.get('/healthz', { logLevel: 'silent' }, async () => ({ status: 'ok' }))

  /** Readiness: the database is reachable. */
  app.get('/readyz', { logLevel: 'silent' }, async (_req, reply) => {
    try {
      await pool.query('SELECT 1')
      return { status: 'ok' }
    } catch {
      return reply.code(503).header('Retry-After', '30').send({ status: 'unavailable', error: 'database' })
    }
  })

  void app.register(ingestRoutes, {
    pool,
    maxBodyBytes: config.maxBodyBytes,
    rateLimitPerMinute: config.rateLimitPerMinute,
    ...(onIngested ? { onIngested } : {}),
  })

  return app
}
