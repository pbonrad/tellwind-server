import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { RateLimiter } from '../rate-limit.ts'
import type { OutlierParams } from '../tracks/outliers.ts'
import { authenticatePhone, type AuthenticatedPhone, type Fix } from './phones.ts'
import { receiveFix } from './receive.ts'
import { noteClient } from '../keys.ts'

export interface PhoneRouteOptions {
  pool: Pool
  /** Requests per minute per IP; 0 disables. */
  rateLimitPerMinute: number
  /** GPS glitch detection; its speed limit (MAX_SPEED_KN) also tells a phone that left the boat. */
  outliers: OutlierParams
  /** After a fix was stored: tracks worker, live dashboards. */
  onStored?: (boatId: string) => void
}

/** Positions are tiny: a few hundred bytes. */
const BODY_LIMIT = 64 * 1024

type Params = Record<string, unknown>

/**
 * The tracker apps' endpoints:
 * - `/api/v1/traccar`: Traccar Client (OsmAnd protocol). The phone's key is the app's "device
 *   identifier": `device_id` in the JSON body of current versions, `id` / `deviceid` as query or
 *   form parameter in older ones. Answers 200 with an empty body.
 * - `/api/v1/owntracks`: OwnTracks in HTTP mode; the key is the password (HTTP Basic, any user
 *   name). Answers 200 with `[]`; other message types than `location` are ignored.
 * Both refuse keys of boats set to the Signal K plugin (403). Fixes the server drops (too fast for
 * a boat, too close in time, invalid) are answered 200 as well, so the apps don't resend them.
 */
export async function phoneRoutes(app: FastifyInstance, opts: PhoneRouteOptions): Promise<void> {
  const limiter = opts.rateLimitPerMinute > 0 ? new RateLimiter(opts.rateLimitPerMinute) : undefined
  const limit = async (req: FastifyRequest) => {
    const retryAfter = limiter?.hit('phone:' + req.ip)
    if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
  }
  // older Traccar Clients send form-encoded parameters (this plugin's scope only)
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)))
  })

  const authorise = async (token: string | undefined): Promise<AuthenticatedPhone> => {
    if (!token) throw new HttpError(401, 'unauthorized', 'Missing key')
    const phone = await authenticatePhone(opts.pool, token)
    if (!phone) throw new HttpError(401, 'unauthorized', 'Invalid key')
    if (phone.boatSource !== 'phone') throw new HttpError(403, 'forbidden', 'This boat records with the Signal K plugin, not phones')
    return phone
  }
  const store = async (req: FastifyRequest, phone: AuthenticatedPhone, fixes: Fix[]) => {
    let stored = false
    for (const fix of fixes) {
      const result = await receiveFix(opts.pool, phone, fix, { outliers: opts.outliers })
      req.log.debug({ boatNumber: phone.boatId, phone: phone.keyId, result }, 'phone fix')
      if (result === 'stored') stored = true
    }
    await noteClient(opts.pool, phone.keyId, req.headers['user-agent'])
    if (stored) opts.onStored?.(phone.boatId)
  }

  const traccar = async (req: FastifyRequest) => {
    const query = req.query as Params
    const body = req.body && typeof req.body === 'object' ? (req.body as Params) : {}
    let token: string | undefined
    let fixes: Fix[]
    if ('location' in body && typeof body.location === 'object' && body.location !== null) {
      // current Traccar Client: {device_id, location: {timestamp, coords: {latitude, longitude, …}, …}}
      token = str(body.device_id)
      const locations = Array.isArray(body.location) ? body.location : [body.location]
      fixes = locations.flatMap((l: Params) => {
        const coords = (l?.coords ?? {}) as Params
        const ts = parseTime(l?.timestamp)
        return ts === undefined ? [] : [{ ts, lat: Number(coords.latitude), lon: Number(coords.longitude) }]
      })
    } else {
      // OsmAnd parameters, in the query or a form body
      const p = Object.keys(query).length ? query : body
      token = str(p.id) ?? str(p.deviceid)
      let lat = Number(p.lat)
      let lon = Number(p.lon)
      if (typeof p.location === 'string' && p.location.includes(',')) [lat, lon] = p.location.split(',').map(Number) as [number, number]
      const ts = p.timestamp === undefined ? Date.now() : parseTime(p.timestamp)
      fixes = ts === undefined ? [] : [{ ts, lat, lon }]
    }
    const phone = await authorise(token)
    await store(req, phone, fixes)
    return ''
  }
  app.post('/api/v1/traccar', { bodyLimit: BODY_LIMIT, onRequest: limit }, async (req, reply) => reply.code(200).send(await traccar(req)))
  app.get('/api/v1/traccar', { onRequest: limit }, async (req, reply) => reply.code(200).send(await traccar(req)))

  app.post(
    '/api/v1/owntracks',
    {
      bodyLimit: BODY_LIMIT,
      // the key is in a header: checked before the body is read
      onRequest: async (req) => {
        await limit(req)
        const phone = await authorise(basicPassword(req.headers.authorization))
        ;(req as FastifyRequest & { phone?: AuthenticatedPhone }).phone = phone
      },
    },
    async (req) => {
      const phone = (req as FastifyRequest & { phone?: AuthenticatedPhone }).phone!
      const m = (req.body ?? {}) as Params
      if (m._type === 'location' && typeof m.tst === 'number') {
        await store(req, phone, [{ ts: m.tst * 1000, lat: Number(m.lat), lon: Number(m.lon) }])
      }
      return [] // OwnTracks expects a JSON array (messages for the phone: none)
    },
  )
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** The password of an `Authorization: Basic` header (the user name is not used). */
function basicPassword(header: string | undefined): string | undefined {
  const m = /^Basic[ \t]+(\S+)[ \t]*$/i.exec(header ?? '')
  if (!m) return undefined
  const decoded = Buffer.from(m[1]!, 'base64').toString('utf8')
  const colon = decoded.indexOf(':')
  return colon < 0 ? undefined : str(decoded.slice(colon + 1))
}

/**
 * A fix's time as the apps send it: epoch seconds (below 2³¹) or milliseconds, ISO 8601, or
 * "yyyy-MM-dd HH:mm:ss" (UTC), as Traccar's own server reads the OsmAnd protocol.
 */
export function parseTime(v: unknown): number | undefined {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()))) {
    const n = Number(v)
    return Number.isFinite(n) ? (n < 2 ** 31 ? n * 1000 : n) : undefined
  }
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  const t = Date.parse(s.includes('T') ? s : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : '')
  return Number.isNaN(t) ? undefined : t
}
