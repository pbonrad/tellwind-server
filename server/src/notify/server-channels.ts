import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import type { Channel } from './channels/index.ts'
import { type Audience, linkQuery, NOTIFY_KINDS, OFF_UNTIL_CHOSEN, type Dispatcher, type NotifyEvent, type NotifyKind } from './events.ts'
import { zoneClock } from './clock.ts'
import { messageFor } from './messages.ts'
import { tagOf } from './push.ts'
import { RetryQueue } from './retry.ts'

/** The owner's choice for the server channels (`boats.notify_events`); unset kinds are on, except `OFF_UNTIL_CHOSEN`. */
export type NotifyEvents = Record<NotifyKind, boolean>

export async function getNotifyEvents(pool: Pool, boatId: string): Promise<NotifyEvents> {
  const { rows } = await pool.query<{ e: Partial<NotifyEvents> | null }>('SELECT notify_events AS e FROM boats WHERE id = $1', [boatId])
  const set = rows[0]?.e ?? {}
  return Object.fromEntries(NOTIFY_KINDS.map((k) => [k, set[k] ?? !OFF_UNTIL_CHOSEN.includes(k)])) as NotifyEvents
}

/** The dashboard of a boat (and its tab), when PUBLIC_URL is set. */
export function dashboardUrl(publicUrl: string | undefined, boatId: string, kind?: NotifyKind): string | undefined {
  return publicUrl ? `${publicUrl}/boats/${boatId}${kind ? linkQuery(kind) : ''}` : undefined
}

/**
 * NOTIFY_URLS (release 0.14): every boat's events to every channel, filtered by the owner's choice per boat
 * (one server usually has one boat). A failed channel is logged (scheme and host only) and tried again; the others still get it.
 */
export class ServerChannels implements Dispatcher {
  readonly #pool: Pool
  readonly #channels: Channel[]
  readonly #publicUrl: string | undefined
  readonly #timeZone: string | undefined
  readonly #log: Pick<FastifyBaseLogger, 'warn'>
  readonly #retries = new RetryQueue((key) => this.#log.warn({ notification: key }, 'notification given up'))

  constructor(opts: { pool: Pool; channels: Channel[]; publicUrl: string | undefined; timeZone?: string | undefined; log: Pick<FastifyBaseLogger, 'warn'> }) {
    this.#pool = opts.pool
    this.#channels = opts.channels
    this.#publicUrl = opts.publicUrl
    this.#timeZone = opts.timeZone
    this.#log = opts.log
  }

  async wants(boatId: string, kind: NotifyKind): Promise<boolean> {
    return this.#channels.length > 0 && (await getNotifyEvents(this.#pool, boatId))[kind]
  }

  async send(boat: { id: string; name: string }, event: NotifyEvent, audience?: Audience): Promise<void> {
    const tag = tagOf(boat.id, event)
    // an event for some only (`audience`) says nothing about what waits for the others
    if (!audience) this.#retries.dropAll(tag)
    await Promise.all(
      this.#channels.map(async (c, i) => {
        const result = await this.#sendTo(c, boat, event, audience)
        if (result === 'sent') this.#retries.drop(`channel-${i}`, tag)
        if (result === 'failed') this.#retries.add(`channel-${i}`, tag, event, async () => (await this.#sendTo(c, boat, event, audience)) !== 'failed')
      }),
    )
  }

  retry(now: Date): Promise<void> {
    return this.#retries.run(now)
  }

  /** `skipped`: not wanted. The owner's choice is read each time: it may have changed before a retry. */
  async #sendTo(channel: Channel, boat: { id: string; name: string }, event: NotifyEvent, audience?: Audience): Promise<'sent' | 'failed' | 'skipped'> {
    const chosen = await getNotifyEvents(this.#pool, boat.id)
    if (!chosen[event.kind] || (audience && chosen[audience.kind] !== audience.on)) return 'skipped'
    const now = new Date()
    const clock = this.#timeZone ? zoneClock(this.#timeZone, now) : undefined
    const message = messageFor(boat.name, event, dashboardUrl(this.#publicUrl, boat.id, event.kind), now, false, clock)
    try {
      await channel.send(message)
      return 'sent'
    } catch (err) {
      this.#log.warn({ err: { message: (err as Error).message }, event: event.kind }, 'notification not sent')
      return 'failed'
    }
  }
}
