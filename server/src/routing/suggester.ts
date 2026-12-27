import { Worker } from 'node:worker_threads'
import type { DepthSamples } from '../seascape/along.ts'
import type { Blocker, Detour, SuggestedRoute, Suggestion } from './suggest.ts'

/** What to look for: from, to ([lon, lat]), and the boat's draft, height above water and beam (m; null: not known) and planning speed (m/s). */
export interface SuggestJob {
  from: [number, number]
  to: [number, number]
  draft: number
  airHeight: number | null
  beam: number | null
  speed: number
}

export interface SuggestedRoutes {
  /** `shallow`: looked for through shallow water; the line may still stay clear of it. */
  status: Suggestion['status']
  routes: (SuggestedRoute & { samples: DepthSamples })[]
  /** How far each end was moved (m). */
  moved: [number, number]
  /** One of the harbours is too shallow at the lowest tide, the way there worked out for high water. */
  highWater: boolean
  /** What the first route goes round, where that is much longer. */
  detour: Detour | null
  /** No way: the bridges and locks that close it, where that is why. */
  blockers: Blocker[]
}

export interface SuggesterOptions {
  databaseUrl: string
  seascapeUrl: string
  /** Official soundings too (`SOUNDINGS_ENABLED`; default: none). */
  soundings?: boolean
  /** null: SEAMAP_ENABLED=false, rocks and the map's land are not checked. */
  seamapUrl: string | null
  /** A search is ended after this long (default 60 s); the tiles fetched so far are kept, so the next one gets further. */
  limitMs?: number
  /** One nobody has asked for since this long (default 15 s) is dropped. */
  forgottenMs?: number
}

export type ThreadData = Pick<SuggesterOptions, 'databaseUrl' | 'seascapeUrl' | 'soundings' | 'seamapUrl'> & { job: SuggestJob }

interface Entry {
  job: SuggestJob
  result: Promise<SuggestedRoutes>
  settle: { resolve: (r: SuggestedRoutes) => void; reject: (err: Error) => void }
  waiting: number
  asked: number
  done: boolean
}

const MOST_WAITING = 5
const KEPT = { ms: 600_000, most: 20 }

/**
 * Suggested routes (release 0.33), one search at a time, each in a thread of its own (thread.ts) so that the server answers
 * meanwhile. Asked again for the same, it goes on with the search under way or answers from the last ones.
 */
export class Suggester {
  readonly #opts: SuggesterOptions
  readonly #entries = new Map<string, Entry>()
  readonly #queue: string[] = []
  #running: { key: string; stop: (why: Error) => void } | null = null
  readonly #sweep: NodeJS.Timeout

  constructor(opts: SuggesterOptions) {
    this.#opts = opts
    this.#sweep = setInterval(() => this.#forget(), Math.min(5000, this.#forgottenMs))
    this.#sweep.unref()
  }

  get #forgottenMs() {
    return this.#opts.forgottenMs ?? 15_000
  }

  /** The routes; pending when they take longer than `waitMs` (ask again), busy when too many others wait. Throws when the search failed. */
  async ask(job: SuggestJob, waitMs: number, signal?: AbortSignal): Promise<SuggestedRoutes | 'pending' | 'busy'> {
    const key = JSON.stringify([job.from, job.to, job.draft, job.airHeight, job.beam, job.speed])
    let entry = this.#entries.get(key)
    if (!entry) {
      if (this.#queue.length >= MOST_WAITING) return 'busy'
      let settle!: Entry['settle']
      const promise = new Promise<SuggestedRoutes>((resolve, reject) => {
        settle = { resolve, reject }
      })
      // whoever asked may be gone when it fails
      promise.catch(() => {})
      entry = { job, result: promise, settle, waiting: 0, asked: Date.now(), done: false }
      this.#entries.set(key, entry)
      this.#queue.push(key)
      this.#next()
    }
    entry.waiting++
    let timer: NodeJS.Timeout | undefined
    const later = new Promise<'pending'>((resolve) => {
      timer = setTimeout(resolve, waitMs, 'pending')
      signal?.addEventListener('abort', () => resolve('pending'), { once: true })
    })
    try {
      return await Promise.race([entry.result, later])
    } finally {
      clearTimeout(timer)
      entry.waiting--
      entry.asked = Date.now()
    }
  }

  close(): void {
    clearInterval(this.#sweep)
    this.#queue.length = 0
    this.#running?.stop(new Error('stopped'))
  }

  #next(): void {
    if (this.#running) return
    const key = this.#queue.shift()
    const entry = key === undefined ? undefined : this.#entries.get(key)
    if (key === undefined || !entry) return
    const { databaseUrl, seascapeUrl, soundings = false, seamapUrl } = this.#opts
    // `.ts` in development, `.js` in dist: tsc does not rewrite this one
    const file = new URL(import.meta.url.endsWith('.ts') ? './thread.ts' : './thread.js', import.meta.url)
    const thread = new Worker(file, { workerData: { job: entry.job, databaseUrl, seascapeUrl, soundings, seamapUrl } satisfies ThreadData })
    let over = false
    const end = (result: SuggestedRoutes | Error) => {
      if (over) return
      over = true
      clearTimeout(limit)
      entry.done = true
      if (result instanceof Error) {
        // not kept: the next one asking starts again
        this.#entries.delete(key)
        entry.settle.reject(result)
      } else entry.settle.resolve(result)
      this.#running = null
      this.#next()
    }
    const stop = (why: Error) => {
      void thread.terminate()
      end(why)
    }
    const limit = setTimeout(() => stop(new Error('took too long')), this.#opts.limitMs ?? 60_000)
    this.#running = { key, stop }
    // under `node --watch` Node sends messages of its own from the thread (the files it loads)
    thread.on('message', (message: { found?: SuggestedRoutes }) => message.found && end(message.found))
    thread.on('error', (err) => end(err instanceof Error ? err : new Error(String(err))))
    thread.on('exit', () => end(new Error('ended without a result')))
  }

  /** Drops searches nobody waits for any more, and old results. */
  #forget(): void {
    const now = Date.now()
    for (const [key, e] of this.#entries) {
      if (e.waiting) continue
      if (e.done) {
        if (now - e.asked > KEPT.ms || this.#entries.size > KEPT.most) this.#entries.delete(key)
      } else if (now - e.asked > this.#forgottenMs) {
        if (this.#running?.key === key) this.#running.stop(new Error('nobody waits any more'))
        else {
          this.#queue.splice(this.#queue.indexOf(key), 1)
          this.#entries.delete(key)
        }
      }
    }
  }
}
