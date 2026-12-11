import type { FastifyInstance, FastifyRequest } from 'fastify'
import { currentUser, requireUser } from '../auth/routes.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { getUserBoat } from '../api/queries.ts'
import { baseUrl } from '../api/routes.ts'
import { NOTIFY_KINDS, VISITOR_KINDS, type NotifyKind } from './events.ts'
import { RateLimiter } from '../rate-limit.ts'
import { resolveShare, sharedView } from '../shares/shares.ts'
import {
  countVisitorSubscriptions,
  deleteVisitorSubscription,
  findVisitorSubscription,
  saveVisitorSubscription,
  deleteUserSubscription,
  findUserSubscription,
  saveUserSubscription,
  tagFor,
  vapidKeys,
  type BrowserSubscription,
  type WebPush,
} from './push.ts'
import { getNotifyEvents, type NotifyEvents } from './server-channels.ts'
import { getWeatherAlert } from './weather-alerts.ts'
import type { WeatherAlertSettings } from '../weather/warnings.ts'

const validatePush = apiSpec.compile({ $ref: '#/components/schemas/PushInput' })
const validateEndpoint = apiSpec.compile({ $ref: '#/components/schemas/PushEndpoint' })
const validateNotify = apiSpec.compile({ $ref: '#/components/schemas/NotifySettingsInput' })

/** Devices one user may have subscribed to one boat. */
export const MAX_DEVICES = 20
/** Visitors' devices per share link. */
export const MAX_VISITORS = 500

function valid<T>(validate: ReturnType<typeof apiSpec.compile>, body: unknown): T {
  if (!validate(body)) throw new HttpError(400, 'bad_request', describeErrors(validate.errors))
  return body as T
}

/**
 * Notifications in the web app (release 0.14): the server's VAPID key, this device's Web Push subscription
 * per boat (owner and crew) and the owner's settings for the server channels.
 */
export async function notifyRoutes(
  app: FastifyInstance,
  opts: { pool: Pool; push: WebPush; serverChannels: boolean; sharedPerMinute?: number },
): Promise<void> {
  const { pool, push } = opts
  const auth = { onRequest: requireUser(pool) }

  async function boatFor(req: FastifyRequest, owner = false) {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    if (owner && boat.role !== 'owner') throw new HttpError(403, 'forbidden', "Only the boat's owner can do that")
    return boat
  }
  const endpointOf = (req: FastifyRequest) => valid<{ endpoint: string }>(validateEndpoint, req.query).endpoint
  /** Only a public push service (security review X5: no requests into the server's own network). */
  async function allowedEndpoint(endpoint: string) {
    const check = await push.checkEndpoint(endpoint)
    if (check === 'internal') throw new HttpError(400, 'bad_request', 'This is not the address of a push service')
    if (check === 'unresolved') throw new HttpError(400, 'bad_request', 'The push service could not be found: try again')
  }

  // public: visitors on share pages subscribe with it too
  app.get('/api/v1/push/key', async () => ({ publicKey: (await vapidKeys(pool)).publicKey }))

  app.get('/api/v1/boats/:boatId/push', auth, async (req) => {
    const boat = await boatFor(req)
    const sub = await findUserSubscription(pool, boat.id, endpointOf(req))
    if (!sub) throw new HttpError(404, 'not_found', 'This device gets no notifications for this boat')
    return { events: sub.events }
  })

  app.put('/api/v1/boats/:boatId/push', auth, async (req) => {
    const boat = await boatFor(req)
    const user = currentUser(req)
    const body = valid<{ subscription: BrowserSubscription; events: NotifyKind[] }>(validatePush, req.body)
    const events = NOTIFY_KINDS.filter((k) => body.events.includes(k))
    await allowedEndpoint(body.subscription.endpoint)
    const known = await findUserSubscription(pool, boat.id, body.subscription.endpoint)
    if (!known) {
      const { rows } = await pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM push_subscriptions WHERE boat_id = $1 AND user_id = $2',
        [boat.id, user.id],
      )
      if (rows[0]!.n >= MAX_DEVICES) throw new HttpError(409, 'conflict', `At most ${MAX_DEVICES} devices per boat`)
    }
    await saveUserSubscription(pool, { boatId: boat.id, userId: user.id, sub: body.subscription, origin: baseUrl(req), events })
    req.log.info({ boatNumber: boat.id, user: user.username, events }, known ? 'push subscription changed' : 'push subscription added')
    return { events }
  })

  app.delete('/api/v1/boats/:boatId/push', auth, async (req, reply) => {
    const boat = await boatFor(req)
    await deleteUserSubscription(pool, boat.id, endpointOf(req))
    return reply.code(204).send()
  })

  app.post('/api/v1/boats/:boatId/push/test', auth, async (req) => {
    const boat = await boatFor(req)
    const { endpoint } = valid<{ endpoint: string }>(validateEndpoint, req.body)
    const sub = await findUserSubscription(pool, boat.id, endpoint)
    if (!sub) throw new HttpError(404, 'not_found', 'This device gets no notifications for this boat')
    const [result] = await push.deliver([sub], {
      title: boat.name ?? 'Tellwind',
      body: 'Notifications for this boat arrive on this device.',
      url: `/boats/${boat.id}`,
      tag: tagFor(boat.id, 'online') + '-test',
    })
    return { result: result! }
  })

  const notifySettings = async (boatId: string) => ({
    serverChannels: opts.serverChannels,
    events: await getNotifyEvents(pool, boatId),
    weather: await getWeatherAlert(pool, boatId),
  })

  // crew read them too (the dashboard's warnings follow the thresholds); only the owner changes them
  app.get('/api/v1/boats/:boatId/notify', auth, async (req) => notifySettings((await boatFor(req)).id))

  app.put('/api/v1/boats/:boatId/notify', auth, async (req) => {
    const boat = await boatFor(req, true)
    const body = valid<{ events?: Partial<NotifyEvents>; weather?: Partial<WeatherAlertSettings> }>(validateNotify, req.body)
    const events = { ...(await getNotifyEvents(pool, boat.id)), ...body.events }
    const weather = { ...(await getWeatherAlert(pool, boat.id)), ...body.weather }
    await pool.query('UPDATE boats SET notify_events = $2, weather_alert = $3 WHERE id = $1', [boat.id, JSON.stringify(events), JSON.stringify(weather)])
    req.log.info({ boatNumber: boat.id, events, weather }, 'notification settings set')
    return notifySettings(boat.id)
  })

  // Visitors of a share link (public, per IP like the share pages): departed / arrived only, while the share is live.
  const limiter = new RateLimiter(opts.sharedPerMinute ?? 120)
  const limit = async (req: FastifyRequest) => {
    const retryAfter = limiter.hit(req.ip)
    if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
  }
  const shareFor = async (req: FastifyRequest) => {
    const share = await resolveShare(pool, (req.params as { token: string }).token)
    if (!share) throw new HttpError(404, 'not_found', 'Unknown or expired link')
    return share
  }

  app.get('/api/v1/shared/:token/push', { onRequest: limit }, async (req) => {
    const share = await shareFor(req)
    const events = await findVisitorSubscription(pool, share.id, endpointOf(req))
    if (!events) throw new HttpError(404, 'not_found', 'This device gets no notifications from this link')
    return { events }
  })

  app.put('/api/v1/shared/:token/push', { onRequest: limit }, async (req) => {
    const share = await shareFor(req)
    const body = valid<{ subscription: BrowserSubscription; events: NotifyKind[] }>(validatePush, req.body)
    const events = VISITOR_KINDS.filter((k) => body.events.includes(k))
    if (!(await sharedView(pool, share))?.live) throw new HttpError(409, 'conflict', 'Notifications only while the boat is under way on this trip or track')
    await allowedEndpoint(body.subscription.endpoint)
    const known = await findVisitorSubscription(pool, share.id, body.subscription.endpoint)
    if (!known && (await countVisitorSubscriptions(pool, share.id)) >= MAX_VISITORS) {
      throw new HttpError(409, 'conflict', 'Too many devices follow this link')
    }
    await saveVisitorSubscription(pool, { boatId: share.boat_id, shareId: share.id, sub: body.subscription, origin: baseUrl(req), events })
    return { events }
  })

  app.delete('/api/v1/shared/:token/push', { onRequest: limit }, async (req, reply) => {
    const share = await shareFor(req)
    await deleteVisitorSubscription(pool, share.id, endpointOf(req))
    return reply.code(204).send()
  })
}
