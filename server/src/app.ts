import Fastify, { type FastifyInstance } from 'fastify'
import type { Config } from './config.ts'
import type { Pool } from './db.ts'

export interface AppDeps {
  config: Pick<Config, 'logLevel' | 'trustProxy'>
  pool: Pool
  /** Pass `false` in tests to silence logging. */
  logger?: boolean
}

export function buildApp({ config, pool, logger = true }: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: logger
      ? {
          level: config.logLevel,
          // API keys must never reach the logs, whatever a serializer decides to include.
          redact: { paths: ['req.headers.authorization', 'headers.authorization'], censor: '[redacted]' },
        }
      : false,
    trustProxy: config.trustProxy,
  })

  /** Liveness: the process is up. */
  app.get('/healthz', async () => ({ status: 'ok' }))

  /** Readiness: the database is reachable. */
  app.get('/readyz', async (_req, reply) => {
    try {
      await pool.query('SELECT 1')
      return { status: 'ok' }
    } catch {
      return reply.code(503).header('Retry-After', '30').send({ status: 'unavailable', error: 'database' })
    }
  })

  return app
}
