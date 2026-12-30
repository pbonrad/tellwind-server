import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { TideGauges } from '../tides/gauges.ts'
import { SQUARE, type Flow } from './grid.ts'

/**
 * The tidal current from the Channel Islands to Brest and off the English coast west of 2° W, from the atlas of SHOM, the French hydrographic
 * office (Licence Ouverte 2.0; `server/data/shom.gz`, built by `scripts/currents/shom.py`): each half hour from 6 hours before to 6 hours after high
 * water, at neaps (coefficient 45) and at springs (95). The tide alone, for any time. High water and coefficient come from the tide gauges at
 * Brest and Cherbourg. Compared on 2026-12-30 with ships and drifting buoys: within about 0.35 to 0.5 kn, in the narrow passages 0.5 to 0.9 kn, where
 * Open-Meteo is 1 to 1.4 kn off; Biscay did not pass and is not in it. Never for navigation.
 */
export type Port = 'brest' | 'cherbourg'
export interface GridShape {
  lon0: number
  lat0: number
  dx: number
  dy: number
  nx: number
  ny: number
  /** Cells with water: their number among those; −1: none, or not at every hour. */
  cells: Int32Array
}
export interface AtlasGrid extends GridShape {
  port: Port
  wet: number
  steps: number
  /** cm/s, by coefficient (neaps, springs), step and wet cell. */
  u: Int16Array
  v: Int16Array
}
/** A high water: when (ms), and how far between neaps (0) and springs (1), beyond both too. */
export interface HighWater {
  at: number
  springs: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The atlas's hours before and after high water. */
const REACH = 6 * HOUR
const PORTS: Record<Port, { lat: number; lon: number }> = { brest: { lat: 48.383, lon: -4.495 }, cherbourg: { lat: 49.6514, lon: -1.6355 } }
/** A gauge further from the port than this is another place's (m). */
const AT_PORT_M = 10_000
/** Cherbourg's high water comes this long after the one at Brest that says how strong the tide is. */
const AFTER_BREST: Record<Port, number> = { brest: 0, cherbourg: 4 * HOUR }
/** Brest's high water above mean sea level at coefficient 100 (m). */
const COEFFICIENT_100 = 3.05
/** The atlas's water ends before the English coast, and it has none north of Cornwall: from here on no water in it says nothing. */
const ENGLISH_SIDE = 49.9
const PAUSE_MS = 15 * MINUTE
const DAYS_KEPT = 400
/** As `strongest` (grid.ts), cm/s: 0.5 kn. */
const STRONG = 25.7

export function readAtlas(file: Uint8Array): AtlasGrid[] {
  const bytes = gunzipSync(file)
  let at = bytes.indexOf(10) + 1
  const head = JSON.parse(bytes.toString('utf8', 0, at)) as { format: string; grids: (Omit<AtlasGrid, 'cells' | 'u' | 'v'> & { name: string })[] }
  if (head.format !== 'SHOM1') throw new Error('shom.gz: unknown format')
  return head.grids.map(({ name: _, ...g }) => {
    const cells = new Int32Array(g.nx * g.ny).fill(-1)
    let n = 0
    for (let k = 0; k < cells.length; k++) if (bytes[at + k]) cells[k] = n++
    at += cells.length
    const half = 2 * g.steps * n
    if (n !== g.wet || at + 4 * half > bytes.length) throw new Error('shom.gz: damaged')
    const [low, high] = [at, at + 2 * half]
    const read = (from: number) => {
      const out = new Int16Array(half)
      for (let i = 0; i < half; i++) {
        const step = ((bytes[low + from + i]! | (bytes[high + from + i]! << 8)) << 16) >> 16
        out[i] = step + (i % (g.steps * n) < n ? 0 : out[i - n]!)
      }
      return out
    }
    const [u, v] = [read(0), read(half)]
    at += 4 * half
    return { ...g, cells, u, v }
  })
}

let bundled: AtlasGrid[] | undefined
/** Read when first needed. */
export const shomAtlas = (): AtlasGrid[] => (bundled ??= readAtlas(readFileSync(new URL('../../data/shom.gz', import.meta.url))))

/** The high waters of a curve with a value every `step` ms. */
export function highWaters(from: number, step: number, levels: number[]): { at: number; level: number }[] {
  const out: { at: number; level: number }[] = []
  for (let i = 1; i < levels.length - 1; i++) {
    const [a, b, c] = [levels[i - 1]!, levels[i]!, levels[i + 1]!]
    if (!(b > a && b >= c)) continue
    const d = (a - c) / (2 * (a - 2 * b + c))
    out.push({ at: from + (i + d) * step, level: b - ((a - c) * d) / 4 })
  }
  return out
}

type Corner = { k: number; w: number }

/** The wet cells around a place and what each counts for, beside land the nearest alone; 'dry': none; null: not within the grid. */
export function around(g: GridShape, lat: number, lon: number): Corner[] | 'dry' | null {
  const [fx, fy] = [(lon - g.lon0) / g.dx, (lat - g.lat0) / g.dy]
  if (fx < 0 || fy < 0 || fx > g.nx - 1 || fy > g.ny - 1) return null
  const [i, j] = [Math.min(g.nx - 2, Math.floor(fx)), Math.min(g.ny - 2, Math.floor(fy))]
  const [tx, ty] = [fx - i, fy - j]
  const wet = [
    { k: g.cells[j * g.nx + i]!, w: (1 - tx) * (1 - ty) },
    { k: g.cells[j * g.nx + i + 1]!, w: tx * (1 - ty) },
    { k: g.cells[(j + 1) * g.nx + i]!, w: (1 - tx) * ty },
    { k: g.cells[(j + 1) * g.nx + i + 1]!, w: tx * ty },
  ].filter((c) => c.k >= 0)
  if (!wet.length) return 'dry'
  return wet.length === 4 ? wet : [{ k: wet.reduce((a, b) => (b.w > a.w ? b : a)).k, w: 1 }]
}

/** Pure: the flow (m/s) at a time by the high waters around it (in order); null when they are not among them. */
export function flowBy(g: AtlasGrid, corners: Corner[], highs: HighWater[], t: number): Flow | null {
  const next = highs.findIndex((h) => h.at > t)
  if (next < 1) return null
  const [before, after] = [highs[next - 1]!, highs[next]!]
  // one is missing between them
  if (after.at - before.at > 16 * HOUR) return null
  const within = (high: HighWater, since: number): Flow => {
    const f = Math.min(g.steps - 1, Math.max(0, ((since + REACH) / (2 * REACH)) * (g.steps - 1)))
    const [s, part] = [Math.min(g.steps - 2, Math.floor(f)), f - Math.min(g.steps - 2, Math.floor(f))]
    let [u, v] = [0, 0]
    for (const { k, w } of corners) {
      for (const [c, tide] of [[0, 1 - high.springs], [1, high.springs]] as const) {
        const a = (c * g.steps + s) * g.wet + k
        u += w * tide * (g.u[a]! * (1 - part) + g.u[a + g.wet]! * part)
        v += w * tide * (g.v[a]! * (1 - part) + g.v[a + g.wet]! * part)
      }
    }
    return [u / 100, v / 100]
  }
  const [since, until] = [t - before.at, after.at - t]
  if (since > REACH && until > REACH) {
    // between the end of one tide and the start of the next, about 25 minutes: a straight line
    const [a, b] = [within(before, REACH), within(after, -REACH)]
    const f = (since - REACH) / (since + until - 2 * REACH)
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
  }
  return since <= until ? within(before, since) : within(after, -until)
}

export interface AtlasOptions {
  gauges: Pick<TideGauges, 'near' | 'levels'>
  /** The finest last. */
  grids?: () => AtlasGrid[]
  onStored?: (() => void) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

export class TidalAtlas {
  readonly #opts: AtlasOptions
  readonly #now: () => number
  /** By port and day. */
  readonly #days = new Map<string, { at: number; level: number }[]>()
  readonly #loading = new Map<string, Promise<void>>()
  #pausedUntil = 0

  constructor(opts: AtlasOptions) {
    this.#opts = opts
    this.#now = opts.now ?? Date.now
  }

  get #grids(): AtlasGrid[] {
    return (this.#opts.grids ?? shomAtlas)()
  }

  /** The finest grid that reaches a place. */
  #gridAt(lat: number, lon: number): { grid: AtlasGrid; corners: Corner[] | 'dry' } | null {
    const grids = this.#grids
    for (let i = grids.length - 1; i >= 0; i--) {
      const corners = around(grids[i]!, lat, lon)
      if (corners) return { grid: grids[i]!, corners }
    }
    return null
  }

  /**
   * m/s at each time (ms). 'dry': no water; null: not covered; 'later': the tide gauges have not answered yet. With `wait` it waits for them, and throws
   * when they cannot be had.
   */
  async at(lat: number, lon: number, times: number[], wait = false): Promise<Flow[] | 'dry' | 'later' | null> {
    const found = this.#gridAt(lat, lon)
    if (!found) return null
    if (found.corners === 'dry') return lat > ENGLISH_SIDE ? null : 'dry'
    if (!times.length) return []
    const { grid, corners } = found
    const highs = await this.#highs(grid.port, Math.min(...times), Math.max(...times), wait)
    if (!highs) return 'later'
    const flows = times.map((t) => flowBy(grid, corners, highs, t))
    if (flows.some((f) => !f)) throw new Error('Currents: no high water at the tide gauge')
    return flows as Flow[]
  }

  /** The places with the strongest current at springs in each of an area's `parts` × `parts` of a square, as `strongest` (grid.ts). */
  places(area: { west: number; south: number; east: number; north: number }, parts: number): { lat: number; lon: number }[] {
    const [w, h] = [SQUARE.lon / parts, SQUARE.lat / parts]
    const best = new Map<string, { most: number; lat: number; lon: number }>()
    const grids = this.#grids
    grids.forEach((g, n) => {
      const [i0, i1] = [Math.max(1, Math.floor((area.west - w - g.lon0) / g.dx)), Math.min(g.nx - 2, Math.ceil((area.east + w - g.lon0) / g.dx))]
      const [j0, j1] = [Math.max(1, Math.floor((area.south - h - g.lat0) / g.dy)), Math.min(g.ny - 2, Math.ceil((area.north + h - g.lat0) / g.dy))]
      const strong = springs(g)
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = g.cells[j * g.nx + i]!
          if (k < 0 || strong[k]! < STRONG) continue
          const [lat, lon] = [g.lat0 + j * g.dy, g.lon0 + i * g.dx]
          // a finer one reaches here
          if (grids.some((f, m) => m > n && around(f, lat, lon) !== null)) continue
          const part = `${Math.floor(lon / w + 1e-6)}/${Math.floor(lat / h + 1e-6)}`
          const known = best.get(part)
          if (known && known.most >= strong[k]!) continue
          if ([-1, 0, 1].every((b) => [-1, 0, 1].every((a) => g.cells[(j + b) * g.nx + i + a]! >= 0))) best.set(part, { most: strong[k]!, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 })
        }
      }
    })
    return [...best.values()].filter((p) => p.lon > area.west - w && p.lon < area.east + w && p.lat > area.south - h && p.lat < area.north + h).map(({ lat, lon }) => ({ lat, lon }))
  }

  /** Until nothing is being fetched any more (tests). */
  async idle(): Promise<void> {
    while (this.#loading.size) await Promise.allSettled(this.#loading.values())
  }

  /** The high waters from the last before `from` to the first after `to`; undefined: not here yet. */
  async #highs(port: Port, from: number, to: number, wait: boolean): Promise<HighWater[] | undefined> {
    const days = (a: number, b: number) => Array.from({ length: Math.floor(b / DAY) - Math.floor(a / DAY) + 1 }, (_, i) => Math.floor(a / DAY) + i)
    const [first, last] = [from - 14 * HOUR, to + 14 * HOUR]
    const wanted = [...new Set([...days(first, last).map((d) => `${port}/${d}`), ...days(first - 12 * HOUR, last + 8 * HOUR).map((d) => `brest/${d}`)])]
    const missing = wanted.filter((k) => !this.#days.has(k))
    if (missing.length) {
      const key = missing.join()
      let loading = this.#loading.get(key)
      if (!loading) {
        loading = this.#load(missing).finally(() => this.#loading.delete(key))
        this.#loading.set(key, loading)
      }
      if (!wait) {
        loading.catch(() => {})
        return undefined
      }
      await loading
    }
    const of = (p: Port) => wanted.filter((k) => k.startsWith(p)).sort((a, b) => Number(a.slice(p.length + 1)) - Number(b.slice(p.length + 1))).flatMap((k) => this.#days.get(k) ?? [])
    const brest = of('brest')
    return of(port).map(({ at }) => {
      const near = brest.reduce((a, b) => (Math.abs(b.at - at + AFTER_BREST[port]) < Math.abs(a.at - at + AFTER_BREST[port]) ? b : a))
      return { at, springs: ((near.level / COEFFICIENT_100) * 100 - 45) / 50 }
    })
  }

  async #load(wanted: string[]): Promise<void> {
    if (this.#pausedUntil > this.#now()) throw new Error('Currents: the tide gauges are paused after a failure')
    try {
      const STEP = 10 * MINUTE
      for (const port of ['brest', 'cherbourg'] as const) {
        const days = wanted.filter((k) => k.startsWith(port)).map((k) => Number(k.slice(port.length + 1)))
        if (!days.length) continue
        const gauge = (await this.#opts.gauges.near(PORTS[port].lat, PORTS[port].lon))[0]
        if (!gauge || gauge.distance > AT_PORT_M) throw new Error(`Currents: no tide gauge at ${port}`)
        for (const day of days) {
          const from = day * DAY - 2 * STEP
          const levels = await this.#opts.gauges.levels(gauge.id, Array.from({ length: DAY / STEP + 5 }, (_, i) => from + i * STEP))
          this.#days.set(`${port}/${day}`, highWaters(from, STEP, levels).filter((h) => h.at >= day * DAY && h.at < (day + 1) * DAY))
        }
      }
      while (this.#days.size > DAYS_KEPT) this.#days.delete(this.#days.keys().next().value!)
      this.#opts.onStored?.()
    } catch (err) {
      this.#pausedUntil = this.#now() + PAUSE_MS
      this.#opts.log?.warn({ err: { message: (err as Error).message } }, 'high waters for the tidal atlas could not be fetched')
      throw err
    }
  }
}

const strongAt = new WeakMap<AtlasGrid, Float32Array>()
/** Each wet cell's strongest current at springs (cm/s). */
function springs(g: AtlasGrid): Float32Array {
  let most = strongAt.get(g)
  if (!most) {
    most = new Float32Array(g.wet)
    for (let s = g.steps; s < 2 * g.steps; s++) for (let k = 0; k < g.wet; k++) most[k] = Math.max(most[k]!, Math.hypot(g.u[s * g.wet + k]!, g.v[s * g.wet + k]!))
    strongAt.set(g, most)
  }
  return most
}
