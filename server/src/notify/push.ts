import { checkEndpoint, resolveHost, type EndpointCheck, type ResolveHost } from './endpoint.ts'
import type { FastifyBaseLogger } from 'fastify'
import { generateRequestDetails, generateVAPIDKeys } from 'web-push'
import type { Pool } from '../db.ts'
import { type Audience, linkQuery, VISITOR_KINDS, type Dispatcher, type NotifyEvent, type NotifyKind } from './events.ts'
import { deviceClock } from './clock.ts'
import { messageFor } from './messages.ts'
import { RetryQueue } from './retry.ts'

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
  /** With relative times: for a service worker from before `clock`. */
  body: string
  /** The same with moments in braces, which the service worker writes as clock times (clock.ts). */
  clock?: string
  /** Opened on a click: a path on the app's own origin. */
  url: string
  /** Same tag = replaces the earlier notification (e.g. offline → online). */
  tag: string
}

/** How long the push service keeps a message for a device it can't reach (s). */
const PUSH_TTL = 12 * 3600
/** A weather warning is of no use once its worst time has passed; a few minutes at least, for a device that sleeps. */
export function ttlFor(event: NotifyEvent, now: Date): number {
  if (event.kind !== 'weather') return PUSH_TTL
  return Math.round(Math.min(PUSH_TTL, Math.max(600, (Date.parse(event.warning.peakAt) - now.getTime()) / 1000)))
}

export type PushResult = 'sent' | 'gone' | 'failed'

/** Sends one payload; 404 / 410 = the browser dropped the subscription. Errors never contain the endpoint (it is a capability URL). */
export async function pushTo(
  sub: BrowserSubscription & { origin: string },
  payload: PushPayload,
  keys: VapidKeys,
  fetchFn: typeof fetch = fetch,
  urgency: 'normal' | 'high' = 'normal',
  ttl = PUSH_TTL,
): Promise<PushResult> {
  const req = generateRequestDetails({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), {
    vapidDetails: { subject: vapidSubject(sub.origin), publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: ttl,
    urgency,
  })
  try {
    const res = await fetchFn(req.endpoint, {
      method: 'POST',
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
      body: req.body,
      // push services answer directly; a redirect could lead into the server's own network (review X5)
      redirect: 'error',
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

/** A visitor's notification is about a share: a trip shown now, or a shared track the boat is on or just finished. */
const VISITOR_SHARES = `
  FROM push_subscriptions s JOIN share_links l ON l.id = s.share_link_id
  LEFT JOIN trips tr ON tr.id = l.trip_id
  LEFT JOIN tracks tk ON tk.id = l.track_id
 WHERE l.boat_id = $1 AND $2 = ANY (s.events) AND (l.expires_at IS NULL OR l.expires_at > $3)
   AND ((tr.id IS NOT NULL AND $3 BETWEEN tr.start_ts AND tr.end_ts)
        OR ($2 IN ('arrived', 'boundFor', 'borderCrossed') AND tk.id IS NOT NULL AND tk.end_ts >= $3::timestamptz - interval '30 minutes'))`

/**
 * Web Push to the boat's owner and crew (each device with its chosen kinds; only while the user may still
 * see the boat and is not deactivated) and to visitors of its share links (`VISITOR_KINDS`, while
 * the trip is on; a shared track's visitors get its arrival, another destination and another country). Subscriptions the push service reports gone
 * are deleted; those it could not reach are tried again (retry.ts).
 */
export class WebPush implements Dispatcher {
  readonly #pool: Pool
  readonly #log: Pick<FastifyBaseLogger, 'info' | 'warn'>
  readonly #fetch: typeof fetch
  readonly #resolve: ResolveHost
  readonly #retries = new RetryQueue((key) => this.#log.warn({ notification: key }, 'notification given up'))

  constructor(opts: { pool: Pool; log: Pick<FastifyBaseLogger, 'info' | 'warn'>; fetch?: typeof fetch; resolve?: ResolveHost }) {
    this.#pool = opts.pool
    this.#log = opts.log
    this.#fetch = opts.fetch ?? fetch
    this.#resolve = opts.resolve ?? resolveHost
  }

  /** May this push address be used (a public push service, not the server's own network)? `endpoint.ts`. */
  checkEndpoint(endpoint: string): Promise<EndpointCheck> {
    return checkEndpoint(endpoint, this.#resolve)
  }

  async wants(boatId: string, kind: NotifyKind): Promise<boolean> {
    const { rows } = await this.#pool.query(
      `SELECT 1 FROM push_subscriptions WHERE boat_id = $1 AND $2 = ANY (events) AND (user_id IS NOT NULL OR $2 = ANY ($3)) LIMIT 1`,
      [boatId, kind, VISITOR_KINDS],
    )
    return rows.length > 0
  }

  async send(boat: { id: string; name: string }, event: NotifyEvent, audience?: Audience): Promise<void> {
    const tag = tagOf(boat.id, event)
    // an event for some only (`audience`) says nothing about what waits for the others
    if (!audience) this.#retries.dropAll(tag)
    const { reached, failed } = await this.#sendTo(boat, event, audience)
    for (const id of reached) this.#retries.drop(`push-${id}`, tag)
    for (const id of failed) this.#retries.add(`push-${id}`, tag, event, async () => (await this.#sendTo(boat, event, audience, id)).failed.length === 0)
  }

  retry(now: Date): Promise<void> {
    return this.#retries.run(now)
  }

  /** `only`: one subscription, for a retry; whether it may still get the event is looked up again. */
  async #sendTo(boat: { id: string; name: string }, event: NotifyEvent, audience?: Audience, only: string | null = null): Promise<{ reached: string[]; failed: string[] }> {
    const reached: string[] = []
    const failed: string[] = []
    const now = new Date()
    const text = (visitor: boolean) => {
      const m = messageFor(boat.name, event, undefined, now, visitor)
      return { title: m.title, body: m.body, clock: messageFor(boat.name, event, undefined, now, visitor, deviceClock).body }
    }
    const deliver = async (subs: SubRow[], payload: PushPayload) => {
      const results = await this.deliver(subs, payload, urgency, ttlFor(event, now))
      results.forEach((r, i) => (r === 'failed' ? failed : reached).push(subs[i]!.id))
    }
    const { rows } = await this.#pool.query<SubRow>(
      `SELECT s.id::text, s.endpoint, s.p256dh, s.auth, s.origin
         FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.disabled_at IS NULL
        WHERE s.boat_id = $1 AND $2 = ANY (s.events) AND ($3::text IS NULL OR ($3 = ANY (s.events)) = $4::boolean) AND ($5::bigint IS NULL OR s.id = $5)
          AND (EXISTS (SELECT 1 FROM boats b WHERE b.id = s.boat_id AND b.user_id = s.user_id)
               OR EXISTS (SELECT 1 FROM boat_crew c WHERE c.boat_id = s.boat_id AND c.user_id = s.user_id))`,
      [boat.id, event.kind, audience?.kind ?? null, audience?.on ?? null, only],
    )
    const urgency = messageFor(boat.name, event, undefined, now).priority === 'high' ? 'high' : 'normal'
    const tag = tagOf(boat.id, event)
    if (rows.length) await deliver(rows, { ...text(false), url: `/boats/${boat.id}${linkQuery(event.kind)}`, tag })
    if (!VISITOR_KINDS.includes(event.kind)) return { reached, failed }
    const visitors = await this.#pool.query<SubRow & { token: string }>(
      `SELECT s.id::text, s.endpoint, s.p256dh, s.auth, s.origin, l.token ${VISITOR_SHARES} AND ($4::bigint IS NULL OR s.id = $4)
          AND ($5::text IS NULL OR ($5 = ANY (s.events)) = $6::boolean)`,
      [boat.id, event.kind, now, only, audience?.kind ?? null, audience?.on ?? null],
    )
    const byToken = new Map<string, SubRow[]>()
    for (const v of visitors.rows) byToken.set(v.token, [...(byToken.get(v.token) ?? []), v])
    const forVisitors = text(true)
    for (const [token, subs] of byToken) await deliver(subs, { ...forVisitors, url: `/share/${token}`, tag })
    return { reached, failed }
  }

  /** Sends to the given subscriptions; also used for visitors and test messages. */
  async deliver(rows: SubRow[], payload: PushPayload, urgency: 'normal' | 'high' = 'normal', ttl = PUSH_TTL): Promise<PushResult[]> {
    const keys = await vapidKeys(this.#pool)
    return Promise.all(
      rows.map(async (s) => {
        // checked again: a host name may point into the server's network by now (internal = dropped like a gone one)
        const check = await this.checkEndpoint(s.endpoint)
        const result: PushResult =
          check === 'internal' ? 'gone' : check === 'unresolved' ? 'failed' : await pushTo({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth }, origin: s.origin }, payload, keys, this.#fetch, urgency, ttl)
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

/** offline and online replace each other, so do departed and arrived. `about`: which warning or battery, so two of them never hide each other. */
export function tagFor(boatId: string, kind: NotifyKind, about?: string): string {
  const group = kind === 'offline' || kind === 'online' ? 'link' : kind === 'departed' || kind === 'arrived' ? 'moving' : kind
  return `tellwind-${boatId}-${group}${about ? `-${about}` : ''}`
}

/** The tag of an event's message; also what a newer message replaces while it waits to be sent again. */
export const tagOf = (boatId: string, event: NotifyEvent) =>
  tagFor(boatId, event.kind, event.kind === 'weather' ? event.warning.kind : event.kind === 'batteryLow' ? event.battery : undefined)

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

/** A visitor's subscription to a share link. */
export async function saveVisitorSubscription(
  pool: Pool,
  opts: { boatId: string; shareId: string; sub: BrowserSubscription; origin: string; events: NotifyKind[] },
): Promise<void> {
  await pool.query(
    `INSERT INTO push_subscriptions (boat_id, share_link_id, endpoint, p256dh, auth, origin, events) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (share_link_id, endpoint) WHERE share_link_id IS NOT NULL
     DO UPDATE SET p256dh = $4, auth = $5, origin = $6, events = $7`,
    [opts.boatId, opts.shareId, opts.sub.endpoint, opts.sub.keys.p256dh, opts.sub.keys.auth, opts.origin, opts.events],
  )
}

export async function findVisitorSubscription(pool: Pool, shareId: string, endpoint: string): Promise<NotifyKind[] | undefined> {
  const { rows } = await pool.query<{ events: NotifyKind[] }>(
    'SELECT events FROM push_subscriptions WHERE share_link_id = $1 AND endpoint = $2',
    [shareId, endpoint],
  )
  return rows[0]?.events
}

export async function countVisitorSubscriptions(pool: Pool, shareId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM push_subscriptions WHERE share_link_id = $1', [shareId])
  return rows[0]!.n
}

export async function deleteVisitorSubscription(pool: Pool, shareId: string, endpoint: string): Promise<void> {
  await pool.query('DELETE FROM push_subscriptions WHERE share_link_id = $1 AND endpoint = $2', [shareId, endpoint])
}

/**
 * Visitors' subscriptions whose share is over: the link expired, the trip ended, the shared track finished
 * (ended, or nothing for 30 min after its end). Deleted links take theirs with them (ON DELETE CASCADE).
 */
export async function pruneVisitorSubscriptions(pool: Pool, now: Date): Promise<number> {
  const { rowCount } = await pool.query(
    `DELETE FROM push_subscriptions s USING share_links l
      WHERE l.id = s.share_link_id
        AND ((l.expires_at IS NOT NULL AND l.expires_at <= $1)
             OR EXISTS (SELECT 1 FROM trips tr WHERE tr.id = l.trip_id AND tr.end_ts < $1)
             OR EXISTS (SELECT 1 FROM tracks tk WHERE tk.id = l.track_id AND (tk.ended OR tk.end_ts < $1::timestamptz - interval '30 minutes')))`,
    [now],
  )
  return rowCount ?? 0
}
