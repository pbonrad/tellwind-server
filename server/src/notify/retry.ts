import type { NotifyEvent } from './events.ts'

/** When a notification that could not be sent is tried again: minutes after each failed attempt, about two hours in all. */
export const RETRY_MINUTES = [1, 5, 15, 30, 60] as const

interface Entry {
  failures: number
  due: number
  until: number
  send: () => Promise<boolean>
}

/**
 * Notifications that did not get through, one per recipient and message tag, tried again by the worker's runs
 * (`Dispatcher.retry`). In memory: a restart forgets them. A newer message about the same thing takes the place of a
 * waiting one (`drop`), so "offline" never comes after "online again".
 */
export class RetryQueue {
  readonly #entries = new Map<string, Entry>()
  readonly #gaveUp: (key: string) => void

  constructor(gaveUp: (key: string) => void) {
    this.#gaveUp = gaveUp
  }

  drop(recipient: string, tag: string): void {
    this.#entries.delete(`${recipient} ${tag}`)
  }

  /** For everyone, also those who don't get the newer message: who only wants "offline" must not get it once the boat is back. */
  dropAll(tag: string): void {
    for (const key of this.#entries.keys()) if (key.endsWith(` ${tag}`)) this.#entries.delete(key)
  }

  /** `send` makes the message anew (its "in about 5 hours" must be right then); true: sent, or no longer wanted. */
  add(recipient: string, tag: string, event: NotifyEvent, send: () => Promise<boolean>, now = new Date()): void {
    // a warning is of no use once the worst is over
    const until = event.kind === 'weather' ? Date.parse(event.warning.peakAt) : Infinity
    this.#entries.set(`${recipient} ${tag}`, { failures: 1, due: now.getTime() + RETRY_MINUTES[0] * 60_000, until, send })
  }

  async run(now: Date): Promise<void> {
    const due = [...this.#entries].filter(([, e]) => e.due <= now.getTime())
    await Promise.all(
      due.map(async ([key, e]) => {
        const sent = now.getTime() < e.until && (await e.send().catch(() => false))
        if (sent) return void this.#entries.delete(key)
        const wait = RETRY_MINUTES[e.failures++]
        if (wait === undefined || now.getTime() >= e.until) {
          this.#entries.delete(key)
          this.#gaveUp(key)
        } else e.due = now.getTime() + wait * 60_000
      }),
    )
  }
}
