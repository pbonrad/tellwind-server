import { noteReachable } from '../app/connection.ts'
import { operations, type ErrorBody, type Operations } from './schema.gen.ts'

export type OperationId = keyof Operations
type ResponseKind = 'json' | 'text' | 'stream' | 'none'

/** A non-2xx answer of the API: HTTP status plus the `{error, message}` body. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** The answer's other fields (e.g. `forecastEnd` with `beyond_forecast`). */
  readonly details: Record<string, unknown>
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const isApiError = (err: unknown, status?: number): err is ApiError =>
  err instanceof ApiError && (status === undefined || err.status === status)

type Params<O extends OperationId> = keyof Operations[O]['params'] extends never
  ? { params?: undefined }
  : { params: Operations[O]['params'] }
type Query<O extends OperationId> = {} extends Operations[O]['query']
  ? { query?: Operations[O]['query'] }
  : { query: Operations[O]['query'] }
type Body<O extends OperationId> = [Operations[O]['body']] extends [never]
  ? { body?: undefined }
  : undefined extends Operations[O]['body']
    ? { body?: Operations[O]['body'] }
    : { body: Operations[O]['body'] }

export type Request<O extends OperationId> = Params<O> & Query<O> & Body<O> & { signal?: AbortSignal }
type Args<O extends OperationId> = {} extends Request<O> ? [request?: Request<O>] : [request: Request<O>]
export type Response<O extends OperationId> = Operations[O]['response']

/** `/api/v1/boats/{boatId}` + `{boatId: 'x y'}` → `/api/v1/boats/x%20y`, plus the query string. */
export function buildUrl(
  path: string,
  params: Record<string, string> = {},
  query: Record<string, string | number | boolean | undefined> = {},
): string {
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name]
    if (value === undefined) throw new Error(`missing path parameter ${name}`)
    return encodeURIComponent(value)
  })
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v))
  const s = qs.toString()
  return s ? `${filled}?${s}` : filled
}

/** URL of an operation (for links, downloads and event streams). */
export function urlFor<O extends OperationId>(op: O, request: Omit<Request<O>, 'body' | 'signal'>): string {
  const r = request as { params?: Record<string, string>; query?: Record<string, string> }
  return buildUrl(operations[op].path, r.params, r.query)
}

/**
 * Operations that ask an outside service through the server (the weather) or work something out (a suggested route): their 503
 * says that this is not available, not that the server is unreachable, so it leaves the connection banner alone.
 */
const OUTSIDE_SERVICE: ReadonlySet<OperationId> = new Set<OperationId>(['getWeatherNow', 'getWeatherAt', 'getSharedWeatherNow', 'getWindField', 'getRouteWeather', 'checkDrawnWay', 'suggestRoute'])

/**
 * Calls an operation of the read API (`contract/api.yaml`) on this origin with the session cookie.
 * Resolves with the parsed 2xx body; rejects with `ApiError` otherwise.
 */
export async function api<O extends OperationId>(op: O, ...[request]: Args<O>): Promise<Response<O>> {
  const { method, path } = operations[op]
  const responseKind = operations[op].responseKind as ResponseKind
  const r = (request ?? {}) as {
    params?: Record<string, string>
    query?: Record<string, string>
    body?: unknown
    signal?: AbortSignal
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  let body: BodyInit | undefined
  if (r.body !== undefined) {
    if (r.body instanceof Blob || r.body instanceof ArrayBuffer || typeof r.body === 'string') {
      body = r.body
      headers['Content-Type'] = 'application/octet-stream'
    } else {
      body = JSON.stringify(r.body)
      headers['Content-Type'] = 'application/json'
    }
  }
  let res: globalThis.Response
  try {
    res = await fetch(buildUrl(path, r.params, r.query), {
      method,
      headers,
      credentials: 'same-origin',
      ...(body !== undefined ? { body } : {}),
      ...(r.signal ? { signal: r.signal } : {}),
    })
  } catch (err) {
    if (err instanceof TypeError) noteReachable(false) // no route to the server (not an abort)
    throw err
  }
  // 5xx: the server (or the proxy in front) is in trouble; not when only an outside service is missing
  noteReachable(res.status < 500 || (res.status === 503 && OUTSIDE_SERVICE.has(op)))
  if (!res.ok) {
    let error: Partial<ErrorBody> = {}
    try {
      error = (await res.json()) as ErrorBody
    } catch {
      // not JSON (e.g. a proxy's error page)
    }
    const { error: code, message, ...details } = error as Partial<ErrorBody> & Record<string, unknown>
    throw new ApiError(res.status, code ?? 'http_error', message ?? res.statusText ?? `HTTP ${res.status}`, details)
  }
  if (responseKind === 'none' || res.status === 204) return undefined as Response<O>
  if (responseKind === 'text') return (await res.text()) as unknown as Response<O>
  return (await res.json()) as Response<O>
}
