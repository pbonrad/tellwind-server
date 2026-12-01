import type { FastifyBaseLogger } from 'fastify'
import type { DashboardDto } from '../api/queries.ts'

/** Dashboard sections pushed as individual events (event name = section name). */
export const SECTIONS = ['status', 'latest', 'weather', 'track'] as const
type Section = (typeof SECTIONS)[number]

type Send = (event: string, data: unknown) => void

interface Subscriber {
  send: Send
  end: () => void
  /** JSON of each section as last sent to this subscriber. */
  last: Partial<Record<Section, string>>
  ready: boolean
}

export interface LiveHubOptions {
  /** Loads the current dashboard of a boat (undefined if the boat is gone). */
  load: (boatId: string) => Promise<DashboardDto | undefined>
  log: Pick<FastifyBaseLogger, 'warn' | 'debug'>
  /** Changes within this time are combined into one refresh (catch-up bursts). */
  debounceMs?: number
}

/**
 * Pushes dashboard changes to open dashboards (Server-Sent Events). Anything that may change a
 * boat's dashboard calls `notify(boatId)`; the hub reloads the dashboard once (only if someone
 * is watching) and sends each subscriber the sections that differ from what it last received.
 * A periodic `notifyAll()` catches time-based changes such as the boat going offline.
 */
export class LiveHub {
  readonly #load: LiveHubOptions['load']
  readonly #log: LiveHubOptions['log']
  readonly #debounceMs: number
  readonly #subs = new Map<string, Set<Subscriber>>()
  readonly #pending = new Map<string, NodeJS.Timeout>()
  readonly #refreshing = new Map<string, Promise<void>>()
  #timer: NodeJS.Timeout | undefined

  constructor(opts: LiveHubOptions) {
    this.#load = opts.load
    this.#log = opts.log
    this.#debounceMs = opts.debounceMs ?? 500
  }

  /** Re-checks all watched boats periodically (status changes without new data, e.g. offline). */
  start(intervalMs = 30_000): void {
    this.#timer = setInterval(() => this.notifyAll(), intervalMs)
    this.#timer.unref()
  }

  /**
   * Adds a subscriber and sends it the full dashboard (`dashboard` event).
   * Returns the function that removes it again.
   */
  async subscribe(boatId: string, send: Send, end: () => void): Promise<() => void> {
    const sub: Subscriber = { send, end, last: {}, ready: false }
    let set = this.#subs.get(boatId)
    if (!set) this.#subs.set(boatId, (set = new Set()))
    set.add(sub)
    const unsubscribe = () => {
      set.delete(sub)
      if (set.size === 0 && this.#subs.get(boatId) === set) this.#subs.delete(boatId)
    }
    try {
      const dashboard = await this.#load(boatId)
      if (!dashboard) throw new Error('boat not found')
      for (const s of SECTIONS) sub.last[s] = JSON.stringify(dashboard[s])
      send('dashboard', dashboard)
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
      const subs = this.#subs.get(boatId)
      if (!subs?.size) return
      let dashboard: DashboardDto | undefined
      try {
        dashboard = await this.#load(boatId)
      } catch (err) {
        this.#log.warn({ err: { message: (err as Error).message }, boatId }, 'live refresh failed')
        return
      }
      if (!dashboard) return
      for (const sub of subs) {
        if (!sub.ready) continue
        for (const s of SECTIONS) {
          const json = JSON.stringify(dashboard[s])
          if (json !== sub.last[s]) {
            sub.last[s] = json
            sub.send(s, dashboard[s])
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
