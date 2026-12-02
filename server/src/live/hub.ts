import type { FastifyBaseLogger } from 'fastify'

type View = Record<string, unknown>
type Send = (event: string, data: unknown) => void

/**
 * What a subscriber watches: the owner's dashboard of a boat, or the public view behind a share
 * link. Subscribers with the same `key` share one load per refresh.
 */
export interface Feed {
  key: string
  /** Current view; undefined when it no longer exists (e.g. a deleted or expired share link). */
  load: () => Promise<View | undefined>
  /** View fields sent as individual events when they change (event name = field name). */
  sections: readonly string[]
  /** Event carrying the full view right after subscribing. */
  initialEvent: string
}

interface Subscriber {
  feed: Feed
  send: Send
  end: () => void
  /** JSON of each section as last sent to this subscriber. */
  last: Record<string, string>
  ready: boolean
}

export interface LiveHubOptions {
  log: Pick<FastifyBaseLogger, 'warn' | 'debug'>
  /** Changes within this time are combined into one refresh (catch-up bursts). */
  debounceMs?: number
}

/**
 * Pushes changes to open event streams (Server-Sent Events). Anything that may change what a
 * boat's watchers see calls `notify(boatId)`; the hub reloads each watched feed once and sends
 * every subscriber the sections that differ from what it last received. A periodic `notifyAll()`
 * catches time-based changes (boat offline, trip over, link expired).
 */
export class LiveHub {
  readonly #log: LiveHubOptions['log']
  readonly #debounceMs: number
  readonly #subs = new Map<string, Set<Subscriber>>() // by boat id
  readonly #pending = new Map<string, NodeJS.Timeout>()
  readonly #refreshing = new Map<string, Promise<void>>()
  #timer: NodeJS.Timeout | undefined

  constructor(opts: LiveHubOptions) {
    this.#log = opts.log
    this.#debounceMs = opts.debounceMs ?? 500
  }

  start(intervalMs = 30_000): void {
    this.#timer = setInterval(() => this.notifyAll(), intervalMs)
    this.#timer.unref()
  }

  /** Adds a subscriber and sends it the full view. Returns the function that removes it again. */
  async subscribe(boatId: string, feed: Feed, send: Send, end: () => void): Promise<() => void> {
    const sub: Subscriber = { feed, send, end, last: {}, ready: false }
    let set = this.#subs.get(boatId)
    if (!set) this.#subs.set(boatId, (set = new Set()))
    set.add(sub)
    const unsubscribe = () => {
      set.delete(sub)
      if (set.size === 0 && this.#subs.get(boatId) === set) this.#subs.delete(boatId)
    }
    try {
      const view = await feed.load()
      if (!view) throw new Error('nothing to watch')
      for (const s of feed.sections) sub.last[s] = JSON.stringify(view[s])
      send(feed.initialEvent, view)
      sub.ready = true
    } catch (err) {
      unsubscribe()
      throw err
    }
    return unsubscribe
  }

  subscriberCount(boatId?: string): number {
    if (boatId !== undefined) return this.#subs.get(boatId)?.size ?? 0
    let n = 0
    for (const s of this.#subs.values()) n += s.size
    return n
  }

  /** Something about this boat may have changed. */
  notify(boatId: string): void {
    if (!this.#subs.has(boatId) || this.#pending.has(boatId)) return
    this.#pending.set(
      boatId,
      setTimeout(() => {
        this.#pending.delete(boatId)
        void this.#refresh(boatId)
      }, this.#debounceMs),
    )
  }

  notifyAll(): void {
    for (const boatId of this.#subs.keys()) this.notify(boatId)
  }

  /** Resolves when no refresh is pending or running (tests). */
  async settled(): Promise<void> {
    while (this.#pending.size || this.#refreshing.size) {
      await Promise.all([...this.#refreshing.values()])
      if (this.#pending.size) await new Promise((r) => setTimeout(r, this.#debounceMs + 5))
    }
  }

  /** Ends all streams (server shutdown). */
  closeAll(): void {
    clearInterval(this.#timer)
    for (const t of this.#pending.values()) clearTimeout(t)
    this.#pending.clear()
    for (const set of this.#subs.values()) for (const sub of set) sub.end()
    this.#subs.clear()
  }

  async #refresh(boatId: string): Promise<void> {
    const running = this.#refreshing.get(boatId)
    if (running) {
      // a refresh is running: refresh again afterwards so the newest state goes out
      await running
      return this.notify(boatId)
    }
    const work = (async () => {
      const subs = [...(this.#subs.get(boatId) ?? [])].filter((s) => s.ready)
      const byFeed = new Map<string, Subscriber[]>()
      for (const s of subs) byFeed.set(s.feed.key, [...(byFeed.get(s.feed.key) ?? []), s])
      for (const group of byFeed.values()) {
        let view: View | undefined
        try {
          view = await group[0]!.feed.load()
        } catch (err) {
          this.#log.warn({ err: { message: (err as Error).message }, boatId }, 'live refresh failed')
          continue
        }
        if (!view) {
          for (const sub of group) sub.end() // gone: deleted, expired
          continue
        }
        for (const sub of group) {
          for (const s of sub.feed.sections) {
            const json = JSON.stringify(view[s])
            if (json !== sub.last[s]) {
              sub.last[s] = json
              sub.send(s, view[s])
            }
          }
        }
      }
    })()
    this.#refreshing.set(boatId, work)
    try {
      await work
    } finally {
      this.#refreshing.delete(boatId)
    }
  }
}
