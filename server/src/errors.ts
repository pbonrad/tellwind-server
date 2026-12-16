import type { IncomingMessage } from 'node:http'
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify'

/** An error answered with `{ error: code, message }` and the given status (shape of the spec's `Error`). */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly headers: Record<string, string>
  /** More fields for the answer's body, beside `error` and `message` (e.g. `forecastEnd`). */
  readonly extra: Record<string, unknown>

  constructor(status: number, code: string, message?: string, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
    super(message ?? code)
    this.status = status
    this.code = code
    this.headers = headers
    this.extra = extra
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

/** Request bodies are read and discarded up to this size before an error is answered. */
export const DRAIN_MAX_BYTES = 10 * 1024 * 1024
const DRAIN_TIMEOUT_MS = 15_000

/**
 * Reads and discards the rest of a request body. Answering before the client has sent its whole
 * body and then closing the connection makes the client fail with EPIPE/ECONNRESET instead of
 * seeing the answer, e.g. a 413 the plugin needs in order to halve its batch. Resolves true if
 * the body was consumed completely (the connection can be reused), false if it was too large or
 * too slow.
 */
export function drainRequest(raw: IncomingMessage, maxBytes = DRAIN_MAX_BYTES, timeoutMs = DRAIN_TIMEOUT_MS): Promise<boolean> {
  if (raw.complete || raw.readableEnded) return Promise.resolve(true)
  if (raw.destroyed) return Promise.resolve(false)
  return new Promise((resolve) => {
    let received = 0
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      raw.off('data', onData)
      raw.off('end', onEnd)
      raw.off('error', onFail)
      raw.off('close', onClose)
      resolve(ok)
    }
    const onData = (chunk: Buffer) => {
      received += chunk.length
      if (received > maxBytes) finish(false)
    }
    const onEnd = () => finish(true)
    const onFail = () => finish(false)
    const onClose = () => finish(raw.complete)
    const timer = setTimeout(() => finish(false), timeoutMs)
    raw.unpipe() // stop feeding a decompressor that is no longer read
    raw.on('data', onData)
    raw.once('end', onEnd)
    raw.once('error', onFail)
    raw.once('close', onClose)
    raw.resume()
  })
}

/** Sends an error answer after draining the request body (see drainRequest). */
async function sendError(
  req: { raw: IncomingMessage },
  reply: FastifyReply,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<FastifyReply> {
  if (!req.raw.complete) {
    if (await drainRequest(req.raw)) reply.removeHeader('connection')
    else reply.header('connection', 'close')
  }
  return reply.code(status).headers(headers).send(body)
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send({ error: 'not_found' })
  })

  app.setErrorHandler(async (err: FastifyError, req, reply) => {
    if (err instanceof HttpError) {
      return sendError(req, reply, err.status, { ...err.extra, error: err.code, message: err.message }, err.headers)
    }
    if (isDbUnavailable(err)) {
      req.log.warn({ err: { code: err.code, message: err.message } }, 'database unavailable')
      return sendError(
        req,
        reply,
        503,
        { error: 'unavailable', message: 'Database unavailable, try again later' },
        { 'Retry-After': String(DB_UNAVAILABLE_RETRY_AFTER) },
      )
    }
    switch (err.code) {
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        return sendError(req, reply, 413, { error: 'too_large', message: 'Request body too large' })
      case 'FST_ERR_CTP_INVALID_JSON_BODY':
      case 'FST_ERR_CTP_EMPTY_JSON_BODY':
        return sendError(req, reply, 400, { error: 'bad_json', message: err.message })
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        return sendError(req, reply, 400, { error: 'unsupported_media_type', message: 'Content-Type must be application/json' })
    }
    if (typeof err.code === 'string' && err.code.startsWith('Z_')) {
      return sendError(req, reply, 400, { error: 'bad_gzip', message: 'Request body is not valid gzip' })
    }
    if (err.name === 'SyntaxError') return sendError(req, reply, 400, { error: 'bad_json', message: err.message })
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return sendError(req, reply, err.statusCode, { error: 'bad_request', message: err.message })
    }
    req.log.error({ err }, 'request failed')
    return sendError(req, reply, 500, { error: 'internal', message: 'Internal server error' })
  })
}
