import { availableParallelism, totalmem } from 'node:os'
import { Worker } from 'node:worker_threads'
import type { DepthSamples } from '../seascape/along.ts'
import { distances } from '../geo/line.ts'
import { areaAround, MAX_CELLS } from './grid.ts'
import { longRoute, type Progress } from './long.ts'
import type { Plan } from './rough.ts'
import { ROUGH } from './rules.ts'
import type { Blocker, Detour, SuggestedRoute } from './route.ts'
import type { Suggestion } from './suggest.ts'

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
  /** So many at a time (default 1; `searchesAtOnce`). */
  atOnce?: number
  /** Two places further apart than an area of so many cells are searched in parts (default: the search's own limit; tests). */
  mostCells?: number
  /** Each task is ended after this long (default 60 s); the tiles fetched so far are kept, so the next one gets further. */
  limitMs?: number
  /** One search of a whole passage, before it is tried in parts (default: `limitMs`; tests). */
  wholeMs?: number
  /** One nobody has asked for since this long (default 15 s) is dropped. */
  forgottenMs?: number
}

/** What a thread works out: one search, with its lines' depths; for a long passage where to split it, and the depths of its joined line. */
export type Task = { kind: 'search'; from: [number, number]; to: [number, number]; /** Of its lines too. */ depths: boolean } | { kind: 'plan' } | { kind: 'depths'; line: [number, number][] }
export interface TaskResults {
  search: { found: Suggestion; samples: DepthSamples[] }
  plan: Plan | null
  depths: DepthSamples
}

export type ThreadData = Pick<SuggesterOptions, 'databaseUrl' | 'seascapeUrl' | 'soundings' | 'seamapUrl'> & { job: SuggestJob; task: Task }

interface Entry {
  key: string
  job: SuggestJob
  result: Promise<SuggestedRoutes>
  waiting: number
  asked: number
  /** A thread has worked for it. */
  begun: boolean
  done: boolean
  /** null: none begun, or one search without a line yet. */
  progress: Progress | null
  /** The one last answered with. */
  told: Progress | null
}

interface Waiting {
  entry: Entry
  task: Task
  /** Of a long passage: whole searches go first. */
  part: boolean
  /** A search's way so far. */
  sofar?: ((line: [number, number][]) => void) | undefined
  settle: { resolve: (found: never) => void; reject: (err: Error) => void }
  /** While it runs. */
  stop?: (why: Error) => void
}

/** A thread ended at its limit. */
class TookTooLong extends Error {
  constructor() {
    super('took too long')
  }
}

/** One search is the better way to work it out. */
class NotInParts extends Error {}

/** Whether a whole search would hardly say anything else: no lock, bridge, shallow water or prohibited area to find a way round (Helgoland's harbour lies in one: no reason). */
function settled(found: Suggestion): boolean {
  if (found.status !== 'ok') return false
  const { passed, forced } = found.routes[0]!
  return !forced && !passed?.locks.length && !passed?.bridges.length && !passed?.closedLocks.length
}

const MOST_WAITING = 5
const KEPT = { ms: 600_000, most: 20, parts: 100 }
/** Once so long has passed (ms), an answer does not wait for more than the next step of a long passage, or the next line of one search. */
const TELL = { after: 1000, every: 250 }
/** What a search may need, with room for the rest of the server and the database beside it (bytes), and the most at a time: more would mostly wait for tiles. */
const SEARCH_BYTES = 2 * 1024 ** 3
const MOST_AT_ONCE = 3

/** How many searches this machine, or its container, has room for. */
export function searchesAtOnce(cores = availableParallelism(), memory = Math.min(totalmem(), process.constrainedMemory() || Infinity)): number {
  return Math.max(1, Math.min(MOST_AT_ONCE, cores - 1, Math.floor(memory / SEARCH_BYTES)))
}

/**
 * Suggested routes (release 0.33), few searches at a time, each in a thread of its own (thread.ts) so that the server answers
 * meanwhile. Asked again for the same, it goes on with the search under way or answers from the last ones. Places too far apart for one search
 * are searched in parts (long.ts), several at a time where there is room; other searches go before the parts still waiting.
 */
export class Suggester {
  readonly #opts: SuggesterOptions
  readonly #entries = new Map<string, Entry>()
  #queue: Waiting[] = []
  readonly #running = new Set<Waiting>()
  /** The parts of long passages: one given up or changed a little goes on from them. */
  readonly #parts = new Map<string, { found: Suggestion; at: number }>()
  readonly #sweep: NodeJS.Timeout

  constructor(opts: SuggesterOptions) {
    this.#opts = opts
    this.#sweep = setInterval(() => this.#forget(), Math.min(5000, this.#forgottenMs))
    this.#sweep.unref()
  }

  get #forgottenMs() {
    return this.#opts.forgottenMs ?? 15_000
  }

  /**
   * The routes; when they take longer than `waitMs`, or it has got further, how far it is (`pending`: ask again); busy when too many others
   * wait. Throws when the search failed.
   */
  async ask(job: SuggestJob, waitMs: number, signal?: AbortSignal): Promise<SuggestedRoutes | { pending: Progress | null } | 'busy'> {
    const key = keyOf(job, job.from, job.to)
    let entry = this.#entries.get(key)
    if (!entry) {
      if ([...this.#entries.values()].filter((e) => !e.begun && !e.done).length >= MOST_WAITING) return 'busy'
      entry = this.#begin(key, job)
    }
    const { result } = entry
    entry.waiting++
    const timers: NodeJS.Timeout[] = []
    const began = Date.now()
    const later = new Promise<null>((resolve) => {
      timers.push(setTimeout(resolve, waitMs, null))
      timers.push(setInterval(() => entry.progress !== entry.told && Date.now() - began >= TELL.after && resolve(null), TELL.every))
      signal?.addEventListener('abort', () => resolve(null), { once: true })
    })
    try {
      const found = await Promise.race([result, later])
      if (found) return found
      entry.told = entry.progress
      return { pending: entry.progress }
    } finally {
      for (const t of timers) clearTimeout(t)
      entry.waiting--
      entry.asked = Date.now()
    }
  }

  close(): void {
    clearInterval(this.#sweep)
    for (const entry of [...this.#entries.values()]) if (!entry.done) this.#drop(entry, new Error('stopped'))
  }

  #begin(key: string, job: SuggestJob): Entry {
    const entry: Entry = { key, job, result: Promise.resolve() as never, waiting: 0, asked: Date.now(), begun: false, done: false, progress: null, told: null }
    this.#entries.set(key, entry)
    entry.result = this.#work(entry)
    entry.result.then(
      () => (entry.done = true),
      // not kept: the next one asking starts again. Whoever asked may be gone
      (err: Error) => this.#drop(entry, err),
    )
    return entry
  }

  async #work(entry: Entry): Promise<SuggestedRoutes> {
    const { job } = entry
    const most = this.#opts.mostCells ?? MAX_CELLS
    const fits = (share: number) => areaAround(job.from, job.to, most * share) !== null
    const { found, samples } = !fits(1) ? await this.#long(entry) : fits(ROUGH.whole) ? await this.#whole(entry) : await this.#large(entry)
    const none: SuggestedRoutes = { status: found.status, routes: [], moved: [0, 0], detour: null, blockers: ('blockers' in found && found.blockers) || [] }
    if (!('routes' in found)) return none
    return { ...none, routes: found.routes.map((r, k) => ({ ...r, samples: samples[k]! })), moved: found.moved, detour: found.detour ?? null }
  }

  /** One search would do, but takes long over so much water: in parts first (owner, 2027-01-01), as a whole where those do not settle it. */
  async #large(entry: Entry): Promise<TaskResults['search']> {
    let inParts: TaskResults['search'] | null = null
    try {
      inParts = await this.#long(entry, ROUGH.direct)
    } catch (err) {
      if (!(err instanceof NotInParts || err instanceof TookTooLong)) throw err
    }
    if (inParts && settled(inParts.found)) return inParts
    try {
      return await this.#search(entry)
    } catch (err) {
      if (err instanceof TookTooLong && inParts && 'routes' in inParts.found) return inParts
      throw err
    }
  }

  /** One search; one that takes too long is tried in parts, which are much quicker. */
  async #whole(entry: Entry): Promise<TaskResults['search']> {
    try {
      return await this.#search(entry)
    } catch (err) {
      if (!(err instanceof TookTooLong)) throw err
      const inParts = await this.#long(entry, Infinity).catch((e: unknown) => {
        throw e instanceof NotInParts ? err : e
      })
      // they are not too far apart: it only took too long
      if (inParts.found.status === 'too_far') throw err
      return inParts
    }
  }

  #search(entry: Entry): Promise<TaskResults['search']> {
    const { from, to } = entry.job
    return this.#thread(entry, { kind: 'search', from, to, depths: true }, false, (line) => (entry.progress = { step: 'search', done: 0, of: 1, place: null, line }))
  }

  /** In parts. `direct`: one search would do, so only where there is somewhere to split it and the rough way is at most so many times the distance, else `NotInParts`. */
  async #long(entry: Entry, direct?: number): Promise<TaskResults['search']> {
    const { job } = entry
    const found = await longRoute(job.from, job.to, {
      plan: async () => {
        const plan = await this.#thread(entry, { kind: 'plan' }, true)
        if (direct !== undefined && (!plan?.spots.length || distances(plan.line).at(-1)! > direct * distances([job.from, job.to])[1]!)) throw new NotInParts()
        return plan
      },
      search: (from, to) => this.#part(entry, from, to),
      progress: (now) => (entry.progress = now),
    })
    if (!('routes' in found)) return { found, samples: [] }
    entry.progress = { step: 'depths', done: 0, of: 1, place: null, line: found.routes[0]!.line }
    return { found, samples: await Promise.all(found.routes.map((r) => this.#thread(entry, { kind: 'depths', line: r.line }, true))) }
  }

  async #part(entry: Entry, from: [number, number], to: [number, number]): Promise<Suggestion> {
    const key = keyOf(entry.job, from, to)
    const known = this.#parts.get(key)
    if (known) return known.found
    const { found } = await this.#thread(entry, { kind: 'search', from, to, depths: false }, true)
    this.#parts.set(key, { found, at: Date.now() })
    if (this.#parts.size > KEPT.parts) this.#parts.delete(this.#parts.keys().next().value!)
    return found
  }

  /** A task's result, as soon as there is room for its thread; of a long passage tried once more when it breaks, or a tile out of reach would cost all of it. */
  async #thread<K extends Task['kind']>(entry: Entry, task: Extract<Task, { kind: K }>, part: boolean, sofar?: Waiting['sofar']): Promise<TaskResults[K]> {
    const run = () =>
      new Promise<TaskResults[K]>((resolve, reject) => {
        if (this.#entries.get(entry.key) !== entry) return reject(new Error('nobody waits any more'))
        this.#queue.push({ entry, task, part, sofar, settle: { resolve: resolve as (found: never) => void, reject } })
        this.#next()
      })
    return part ? run().catch(run) : run()
  }

  #next(): void {
    while (this.#running.size < (this.#opts.atOnce ?? 1) && this.#queue.length) {
      const first = this.#queue.findIndex((w) => !w.part)
      this.#start(this.#queue.splice(Math.max(0, first), 1)[0]!)
    }
  }

  #start(waiting: Waiting): void {
    const { entry, task, sofar, settle } = waiting
    const { databaseUrl, seascapeUrl, soundings = false, seamapUrl } = this.#opts
    entry.begun = true
    // `.ts` in development, `.js` in dist: tsc does not rewrite this one
    const file = new URL(import.meta.url.endsWith('.ts') ? './thread.ts' : './thread.js', import.meta.url)
    const thread = new Worker(file, { workerData: { job: entry.job, task, databaseUrl, seascapeUrl, soundings, seamapUrl } satisfies ThreadData })
    const end = (settled: () => void) => {
      if (!this.#running.delete(waiting)) return
      clearTimeout(limit)
      settled()
      this.#next()
    }
    const stop = (why: Error) => {
      void thread.terminate()
      end(() => settle.reject(why))
    }
    waiting.stop = stop
    this.#running.add(waiting)
    const { limitMs = 60_000, wholeMs = limitMs } = this.#opts
    const limit = setTimeout(() => stop(new TookTooLong()), task.kind === 'search' && !waiting.part ? wholeMs : limitMs)
    // under `node --watch` Node sends messages of its own from the thread (the files it loads)
    thread.on('message', (message: { found?: unknown; line?: [number, number][] }) => {
      if ('found' in message) end(() => settle.resolve(message.found as never))
      else if (message.line && this.#running.has(waiting)) sofar?.(message.line)
    })
    thread.on('error', (err) => end(() => settle.reject(err instanceof Error ? err : new Error(String(err)))))
    thread.on('exit', () => end(() => settle.reject(new Error('ended without a result'))))
  }

  /** Ends all that is done for one, and forgets it. */
  #drop(entry: Entry, why: Error): void {
    if (this.#entries.get(entry.key) === entry) this.#entries.delete(entry.key)
    const waiting = this.#queue.filter((w) => w.entry === entry)
    this.#queue = this.#queue.filter((w) => w.entry !== entry)
    for (const w of waiting) w.settle.reject(why)
    for (const w of [...this.#running]) if (w.entry === entry) w.stop!(why)
  }

  /** Drops searches nobody waits for any more, and old results. */
  #forget(): void {
    const now = Date.now()
    for (const [key, { at }] of this.#parts) if (now - at > KEPT.ms) this.#parts.delete(key)
    for (const [key, e] of this.#entries) {
      if (e.waiting) continue
      if (e.done) {
        if (now - e.asked > KEPT.ms || this.#entries.size > KEPT.most) this.#entries.delete(key)
      } else if (now - e.asked > this.#forgottenMs) this.#drop(e, new Error('nobody waits any more'))
    }
  }
}

const keyOf = ({ draft, airHeight, beam, speed }: SuggestJob, from: [number, number], to: [number, number]) => JSON.stringify([from, to, draft, airHeight, beam, speed])
