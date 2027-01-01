import type { FastifyBaseLogger } from 'fastify'
import type { Pool } from '../db.ts'
import type { Channel } from './channels/index.ts'
import { type Audience, linkQuery, NOTIFY_SWITCHES, SWITCH_OF, type Dispatcher, type NotifyEvent, type NotifyKind, type NotifySwitch } from './events.ts'
import { zoneClock } from './clock.ts'
import { messageFor } from './messages.ts'
import { tagOf } from './push.ts'
import { RetryQueue } from './retry.ts'

/** The owner's choice for the server channels (`boats.notify_switches`); on until switched off. */
export type NotifySwitches = Record<NotifySwitch, boolean>

export async function getNotifySwitches(pool: Pool, boatId: string): Promise<NotifySwitches> {
  const { rows } = await pool.query<{ s: Partial<NotifySwitches> | null }>('SELECT notify_switches AS s FROM boats WHERE id = $1', [boatId])
  return Object.fromEntries(NOTIFY_SWITCHES.map((k) => [k, rows[0]?.s?.[k] ?? true])) as NotifySwitches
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
    return this.#channels.length > 0 && (await getNotifySwitches(this.#pool, boatId))[SWITCH_OF[kind]]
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
    const chosen = await getNotifySwitches(this.#pool, boat.id)
    if (!chosen[SWITCH_OF[event.kind]] || (audience && chosen[audience.switch] !== audience.on)) return 'skipped'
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
