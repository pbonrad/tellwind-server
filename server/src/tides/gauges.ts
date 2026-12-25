import type { Pool } from '../db.ts'
import { perDegree } from '../geo/line.ts'
import { VERSION } from '../version.ts'

/**
 * Tide gauges from Open Waters' tide API (Slackwater; most from TICON-4, some of them for non-commercial use only, so nothing
 * of it is ever put into the repository). Asked for by whole degree squares, never for where the boat is. Predictions do not
 * change, so they are kept for good; the list of a square for 30 days, an old one when it cannot be fetched again.
 */
export const DEFAULT_TIDES_URL = 'https://api.openwaters.io/tides'
/** No gauge further away than this is used (m). */
export const REACH_M = 40_000
/** Less between the lowest and the highest tide (m) is no tide: there the wind moves the water (the Baltic), a lake. */
export const TIDAL_M = 0.5

export interface Gauge {
  id: string
  name: string
  lat: number
  lon: number
  /** Highest minus lowest astronomical tide (m). */
  range: number
}

export interface Box {
  west: number
  south: number
  east: number
  north: number
}

const DAY = 86_400_000
const STEP = 600_000
const BLOCK = 8 * DAY
const SLOTS = BLOCK / STEP
const LIST_MS = 30 * DAY
const TIMEOUT_MS = 10_000
/** After a failure nothing is asked for this long: a page must not wait for a service that is down. */
const PAUSE_MS = 5 * 60_000
const AT_ONCE = 4
/** Blocks (about 9 KB) and squares kept in memory. */
const KEPT = 300

const blockOf = (t: number) => Math.floor(t / BLOCK)

/** Keeps the last few answers, also those under way; failures are not kept. */
export class Kept<T> {
  readonly #map = new Map<string, Promise<T>>()

  get(key: string, make: () => Promise<T>): Promise<T> {
    const known = this.#map.get(key)
    if (known) {
      this.#map.delete(key)
      this.#map.set(key, known)
      return known
    }
    const value = make()
    this.#map.set(key, value)
    value.catch(() => this.#map.get(key) === value && this.#map.delete(key))
    if (this.#map.size > KEPT) this.#map.delete(this.#map.keys().next().value!)
    return value
  }
}

export class TideGauges {
  readonly #pool: Pool
  readonly #url: string
  readonly #fetch: typeof fetch
  readonly #now: () => number
  readonly #squares = new Kept<{ gauges: Gauge[]; until: number }>()
  readonly #blocks = new Kept<number[]>()
  #pausedUntil = 0
  #running = 0
  readonly #waiting: (() => void)[] = []

  constructor(opts: { pool: Pool; url?: string; fetch?: typeof fetch; now?: () => number }) {
    this.#pool = opts.pool
    this.#url = (opts.url ?? DEFAULT_TIDES_URL).replace(/\/+$/, '')
    this.#fetch = opts.fetch ?? fetch
    this.#now = opts.now ?? Date.now
  }

  /** The gauges within REACH_M of a place, nearest first, with their distance (m). Throws when they cannot be fetched. */
  async near(lat: number, lon: number): Promise<(Gauge & { distance: number })[]> {
    const [latM, lonM] = perDegree(lat)
    return (await this.#squareAt(Math.floor(lon), Math.floor(lat)))
      .map((g) => ({ ...g, distance: Math.hypot((g.lat - lat) * latM, (g.lon - lon) * lonM) }))
      .filter((g) => g.distance <= REACH_M)
      .sort((a, b) => a.distance - b.distance)
  }

  /** The gauges in an area, its edges included. Throws when they cannot be fetched. */
  async within(box: Box): Promise<Gauge[]> {
    const squares: Promise<Gauge[]>[] = []
    for (let x = Math.floor(box.west); x <= Math.floor(box.east); x++) {
      for (let y = Math.floor(box.south); y <= Math.floor(box.north); y++) squares.push(this.#squareAt(x, y))
    }
    // a square lists the gauges around it too
    const found = new Map((await Promise.all(squares)).flat().map((g) => [g.id, g]))
    return [...found.values()].filter((g) => g.lon >= box.west && g.lon <= box.east && g.lat >= box.south && g.lat <= box.north)
  }

  /** A gauge's predicted level (m above mean sea level) at each time (ms), between its 10 minute values. */
  async levels(gauge: string, times: number[]): Promise<number[]> {
    const wanted = [...new Set(times.flatMap((t) => [blockOf(t), blockOf(t + STEP)]))]
    const blocks = new Map(await Promise.all(wanted.map(async (b) => [b, await this.#blocks.get(`${gauge}/${b}`, () => this.#block(gauge, b))] as const)))
    const at = (slot: number) => blocks.get(Math.floor(slot / SLOTS))![slot % SLOTS]!
    return times.map((t) => {
      const slot = Math.floor(t / STEP)
      const f = t / STEP - slot
      return at(slot) * (1 - f) + at(slot + 1) * f
    })
  }

  async #squareAt(x: number, y: number): Promise<Gauge[]> {
    const key = `${x}/${y}`
    let square = await this.#squares.get(key, () => this.#square(x, y))
    if (square.until <= this.#now()) square = await this.#squares.get(`${key}/${square.until}`, () => this.#square(x, y))
    return square.gauges
  }

  async #square(x: number, y: number): Promise<{ gauges: Gauge[]; until: number }> {
    const { rows } = await this.#pool.query<{ gauges: Gauge[]; fetched_at: Date }>('SELECT gauges, fetched_at FROM tide_squares WHERE x = $1 AND y = $2', [x, y])
    const old = rows[0]
    if (old && old.fetched_at.getTime() + LIST_MS > this.#now()) return { gauges: old.gauges, until: old.fetched_at.getTime() + LIST_MS }
    try {
      const [latM, lonM] = perDegree(Math.min(85, Math.max(Math.abs(y), Math.abs(y + 1))))
      const [dy, dx] = [REACH_M / latM, REACH_M / lonM]
      const box = [Math.max(-180, x - dx), Math.max(-90, y - dy), Math.min(180, x + 1 + dx), Math.min(90, y + 1 + dy)]
      const gauges = gaugesIn(await this.#ask(`/stations?bbox=${box.map((v) => v.toFixed(3)).join(',')}`))
      await this.#pool.query(
        `INSERT INTO tide_squares (x, y, gauges, fetched_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (x, y) DO UPDATE SET gauges = EXCLUDED.gauges, fetched_at = EXCLUDED.fetched_at`,
        [x, y, JSON.stringify(gauges), new Date(this.#now())],
      )
      return { gauges, until: this.#now() + LIST_MS }
    } catch (err) {
      if (!old) throw err
      return { gauges: old.gauges, until: this.#now() + PAUSE_MS }
    }
  }

  async #block(gauge: string, block: number): Promise<number[]> {
    const { rows } = await this.#pool.query<{ levels: number[] }>('SELECT levels FROM tide_levels WHERE gauge = $1 AND block = $2', [gauge, block])
    if (rows[0]) return rows[0].levels
    const from = block * BLOCK
    const iso = (t: number) => new Date(t).toISOString().replace('.000', '')
    const path = gauge.split('/').map(encodeURIComponent).join('/')
    const levels = levelsIn(await this.#ask(`/stations/${path}/timeline?start=${iso(from)}&end=${iso(from + BLOCK)}&datum=MSL&units=meters`), from)
    await this.#pool.query('INSERT INTO tide_levels (gauge, block, levels) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [gauge, block, levels])
    return levels
  }

  async #ask(path: string): Promise<unknown> {
    if (this.#running >= AT_ONCE) await new Promise<void>((go) => this.#waiting.push(go))
    else this.#running++
    try {
      if (this.#now() < this.#pausedUntil) throw new Error('Tide gauges: paused after a failure')
      const res = await this.#fetch(`${this.#url}${path}`, {
        headers: { 'User-Agent': `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`Tide gauges: HTTP ${res.status}`)
      return await res.json()
    } catch (err) {
      if (this.#now() >= this.#pausedUntil) this.#pausedUntil = this.#now() + PAUSE_MS
      throw err
    } finally {
      const next = this.#waiting.shift()
      if (next) next()
      else this.#running--
    }
  }
}

/** The service splits the Dutch IJ, one letter: "I Jmuiden". */
const spelled = (name: string) => name.replace(/\bI J(?=[a-z])/g, 'IJ')

/** The gauges of an answer that can be predicted; one that cannot be read is left out. */
function gaugesIn(answer: unknown): Gauge[] {
  if (!Array.isArray(answer)) throw new Error('Tide gauges: unexpected answer')
  return answer.flatMap((s) => {
    const { lat, hat } = s?.astronomical_bounds ?? {}
    const ok = typeof s?.id === 'string' && s.predictions !== false && [s.latitude, s.longitude, lat, hat].every(Number.isFinite)
    return ok ? [{ id: s.id, name: typeof s.name === 'string' ? spelled(s.name) : '', lat: s.latitude, lon: s.longitude, range: hat - lat }] : []
  })
}

/** A block's levels from an answer; throws when one is missing. */
function levelsIn(answer: unknown, from: number): number[] {
  const out = new Array<number>(SLOTS).fill(Number.NaN)
  const timeline = (answer as { timeline?: { time: string; level: number }[] } | null)?.timeline
  for (const p of Array.isArray(timeline) ? timeline : []) {
    const slot = (Date.parse(p.time) - from) / STEP
    if (Number.isInteger(slot) && slot >= 0 && slot < SLOTS && typeof p.level === 'number') out[slot] = p.level
  }
  if (!out.every(Number.isFinite)) throw new Error('Tide gauges: levels are missing')
  return out
}
