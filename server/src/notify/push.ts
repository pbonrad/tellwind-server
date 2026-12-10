import type { FastifyBaseLogger } from 'fastify'
import { generateRequestDetails, generateVAPIDKeys } from 'web-push'
import type { Pool } from '../db.ts'
import type { Dispatcher, NotifyEvent, NotifyKind } from './events.ts'
import { messageFor } from './messages.ts'

/** The server's VAPID key pair (base64url), made once and kept in server_settings. */
export interface VapidKeys {
  publicKey: string
  privateKey: string
}

export async function vapidKeys(pool: Pool): Promise<VapidKeys> {
  const { rows } = await pool.query<{ value: VapidKeys }>(`SELECT value FROM server_settings WHERE name = 'vapid'`)
  if (rows[0]) return rows[0].value
  const keys = generateVAPIDKeys()
  // two starts at once: the first one wins, both use its keys
  await pool.query(`INSERT INTO server_settings (name, value) VALUES ('vapid', $1) ON CONFLICT (name) DO NOTHING`, [JSON.stringify(keys)])
  return vapidKeys(pool)
}

/** A browser's subscription as PushSubscription.toJSON() gives it. */
export interface BrowserSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** Contact for the push services: the https address it was subscribed at, else the project's page. */
export function vapidSubject(origin: string): string {
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:' && url.hostname !== 'localhost') return url.origin
  } catch {
    // below
  }
  return 'https://github.com/pbonrad/tellwind-server'
}

/** What the service worker (web/public/sw.js) shows. */
export interface PushPayload {
  title: string
  body: string
  /** Opened on a click: a path on the app's own origin. */
  url: string
  /** Same tag = replaces the earlier notification (e.g. offline → online). */
  tag: string
}

export type PushResult = 'sent' | 'gone' | 'failed'

/** Sends one payload; 404 / 410 = the browser dropped the subscription. Errors never contain the endpoint (it is a capability URL). */
export async function pushTo(
  sub: BrowserSubscription & { origin: string },
  payload: PushPayload,
  keys: VapidKeys,
  fetchFn: typeof fetch = fetch,
  urgency: 'normal' | 'high' = 'normal',
): Promise<PushResult> {
  const req = generateRequestDetails({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), {
    vapidDetails: { subject: vapidSubject(sub.origin), publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: 12 * 3600,
    urgency,
  })
  try {
    const res = await fetchFn(req.endpoint, {
      method: 'POST',
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
      body: req.body,
      signal: AbortSignal.timeout(15_000),
    })
    await res.body?.cancel().catch(() => {})
    if (res.status === 404 || res.status === 410) return 'gone'
    return res.ok ? 'sent' : 'failed'
  } catch {
    return 'failed'
  }
}

interface SubRow {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  origin: string
}

/**
 * Web Push to the boat's owner and crew (each device with its chosen kinds; only while the user may still
 * see the boat and is not deactivated). Subscriptions the push service reports gone are deleted.
 */
export class WebPush implements Dispatcher {
  readonly #pool: Pool
  readonly #log: Pick<FastifyBaseLogger, 'info' | 'warn'>
  readonly #fetch: typeof fetch

  constructor(opts: { pool: Pool; log: Pick<FastifyBaseLogger, 'info' | 'warn'>; fetch?: typeof fetch }) {
    this.#pool = opts.pool
    this.#log = opts.log
    this.#fetch = opts.fetch ?? fetch
  }

  async send(boat: { id: string; name: string }, event: NotifyEvent): Promise<void> {
    const { rows } = await this.#pool.query<SubRow>(
      `SELECT s.id::text, s.endpoint, s.p256dh, s.auth, s.origin
         FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.disabled_at IS NULL
        WHERE s.boat_id = $1 AND $2 = ANY (s.events)
          AND (EXISTS (SELECT 1 FROM boats b WHERE b.id = s.boat_id AND b.user_id = s.user_id)
               OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = s.boat_id AND c.user_id = s.user_id))`,
      [boat.id, event.kind],
    )
    if (!rows.length) return
    const m = messageFor(boat.name, event, undefined)
    const payload: PushPayload = { title: m.title, body: m.body, url: `/boats/${boat.id}`, tag: tagFor(boat.id, event.kind) }
    await this.deliver(rows, payload, m.priority === 'high' ? 'high' : 'normal')
  }

  /** Sends to the given subscriptions; also used for visitors and test messages. */
  async deliver(rows: SubRow[], payload: PushPayload, urgency: 'normal' | 'high' = 'normal'): Promise<PushResult[]> {
    const keys = await vapidKeys(this.#pool)
    return Promise.all(
      rows.map(async (s) => {
        const result = await pushTo({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth }, origin: s.origin }, payload, keys, this.#fetch, urgency)
        if (result === 'gone') {
          await this.#pool.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id])
          this.#log.info({ subscription: s.id }, 'push subscription gone')
        } else if (result === 'sent') {
          await this.#pool.query('UPDATE push_subscriptions SET last_ok_at = now() WHERE id = $1', [s.id])
        } else {
          this.#log.warn({ subscription: s.id }, 'push not delivered')
        }
        return result
      }),
    )
  }
}

/** offline and online replace each other, so do departed and arrived. */
export function tagFor(boatId: string, kind: NotifyKind): string {
  const group = kind === 'offline' || kind === 'online' ? 'link' : kind === 'departed' || kind === 'arrived' ? 'moving' : kind
  return `tellwind-${boatId}-${group}`
}

/** A device's subscription to a boat (owner or crew). */
export async function saveUserSubscription(
  pool: Pool,
  opts: { boatId: string; userId: string; sub: BrowserSubscription; origin: string; events: NotifyKind[] },
): Promise<void> {
  await pool.query(
    `INSERT INTO push_subscriptions (boat_id, user_id, endpoint, p256dh, auth, origin, events) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (boat_id, endpoint) WHERE user_id IS NOT NULL
     DO UPDATE SET user_id = $2, p256dh = $4, auth = $5, origin = $6, events = $7`,
    [opts.boatId, opts.userId, opts.sub.endpoint, opts.sub.keys.p256dh, opts.sub.keys.auth, opts.origin, opts.events],
  )
}

export async function findUserSubscription(pool: Pool, boatId: string, endpoint: string): Promise<(SubRow & { events: NotifyKind[] }) | undefined> {
  const { rows } = await pool.query<SubRow & { events: NotifyKind[] }>(
    `SELECT id::text, endpoint, p256dh, auth, origin, events FROM push_subscriptions
      WHERE boat_id = $1 AND endpoint = $2 AND user_id IS NOT NULL`,
    [boatId, endpoint],
  )
  return rows[0]
}

export async function deleteUserSubscription(pool: Pool, boatId: string, endpoint: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM push_subscriptions WHERE boat_id = $1 AND endpoint = $2 AND user_id IS NOT NULL', [boatId, endpoint])
  return (rowCount ?? 0) > 0
}
