import type { FastifyError, FastifyInstance } from 'fastify'

/** An error answered with `{ error: code, message }` and the given status (shape of the spec's `Error`). */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly headers: Record<string, string>

  constructor(status: number, code: string, message?: string, headers: Record<string, string> = {}) {
    super(message ?? code)
    this.status = status
    this.code = code
    this.headers = headers
  }
}

/** Seconds a client should wait when the database is unavailable. */
export const DB_UNAVAILABLE_RETRY_AFTER = 60

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE'])

/** True for errors meaning "database not reachable / not accepting work right now". */
export function isDbUnavailable(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown }
  const code = typeof e?.code === 'string' ? e.code : ''
  const message = typeof e?.message === 'string' ? e.message : ''
  return (
    CONNECTION_ERROR_CODES.has(code) ||
    /^(08|53|57P0)/.test(code) || // connection exception, insufficient resources, admin/crash shutdown
    /timeout exceeded when trying to connect|Connection terminated|connect ECONNREFUSED/i.test(message)
  )
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send({ error: 'not_found' })
  })

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).headers(err.headers).send({ error: err.code, message: err.message })
    }
    if (isDbUnavailable(err)) {
      req.log.warn({ err: { code: err.code, message: err.message } }, 'database unavailable')
      return reply
        .code(503)
        .header('Retry-After', String(DB_UNAVAILABLE_RETRY_AFTER))
        .send({ error: 'unavailable', message: 'Database unavailable, try again later' })
    }
    switch (err.code) {
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        return reply.code(413).send({ error: 'too_large', message: 'Request body too large' })
      case 'FST_ERR_CTP_INVALID_JSON_BODY':
      case 'FST_ERR_CTP_EMPTY_JSON_BODY':
        return reply.code(400).send({ error: 'bad_json', message: err.message })
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        return reply.code(400).send({ error: 'unsupported_media_type', message: 'Content-Type must be application/json' })
    }
    if (typeof err.code === 'string' && err.code.startsWith('Z_')) {
      return reply.code(400).send({ error: 'bad_gzip', message: 'Request body is not valid gzip' })
    }
    if (err.name === 'SyntaxError') return reply.code(400).send({ error: 'bad_json', message: err.message })
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: 'bad_request', message: err.message })
    }
    req.log.error({ err }, 'request failed')
    return reply.code(500).send({ error: 'internal', message: 'Internal server error' })
  })
}
