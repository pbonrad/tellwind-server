import type { Pool } from '../db.ts'
import { cut, flowsAt, pack, SQUARE, squareAt, strongest, unpack, withEarlier, type CurrentGrid, type Flow, type GridShape, type SquareId } from './grid.ts'

/**
 * The forecast currents, in squares kept in the database. Asking never waits for the services they come from: it answers with what is
 * there, and a square that is missing or older than FRESH_MS is fetched in the background with its whole block. So data
 * is only fetched where somebody needs it, and only while they do.
 */
export interface CurrentSource {
  name: string
  /** The block a square is fetched with; null: not covered. */
  block(square: SquareId): string | null
  /**
   * A block's forecast (null: the model has nothing there) and the squares it fills. Throws when it cannot be had. `run` names the forecast; asked
   * again with that of the last time, a source may answer 'unchanged' instead of fetching the same one.
   */
  load(block: string, now: number, run?: string): Promise<{ grid: CurrentGrid | null | 'unchanged'; whole: Squares; run?: string }>
}
interface Squares {
  x: number
  y: number
  nx: number
  ny: number
}

const HOUR = 3_600_000
export const FRESH_MS = 6 * HOUR
/** Squares nobody needed for so long are deleted. */
const KEPT_MS = 14 * 24 * HOUR
/** After a failure a source is not asked for so long. */
const PAUSE_MS = 15 * 60_000
/** Squares kept unpacked, about 0.4 MB each. */
const IN_MEMORY = 60
/** Squares whose places for arrows are kept. */
const PLACES_KEPT = 2000
/** Squares read at once for a map. */
const AT_ONCE = 8

type Place = { lat: number; lon: number }
type Square = { grid: CurrentGrid | null; until: number }

export interface ForecastOptions {
  pool: Pool
  /** The first that covers a square and answers counts. */
  sources: CurrentSource[]
  /** A block the weather asked for has arrived: what was worked out without it is outdated. Not for one only the map needs. */
  onStored?: (() => void) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

export class CurrentForecast {
  readonly #opts: ForecastOptions
  readonly #now: () => number
  readonly #memory = new Map<string, Promise<Square | null>>()
  readonly #places = new Map<string, { until: number; places: Place[] }>()
  readonly #waiting = new Map<string, { id: SquareId; weather: boolean }>()
  readonly #paused = new Map<string, number>()
  /** The forecast stored last, by source and block. */
  readonly #runs = new Map<string, string>()
  #working: Promise<void> | undefined

  constructor(opts: ForecastOptions) {
    this.#opts = opts
    this.#now = opts.now ?? Date.now
  }

  /** `forMap`: only for the arrows. m/s at each time (ms), null outside the forecast; 'dry': no water at the place; null: not known (yet), or not covered. */
  async at(lat: number, lon: number, times: number[], forMap = false): Promise<(Flow | null)[] | 'dry' | null> {
    const id = squareAt(lat, lon)
    if (!this.#opts.sources.some((s) => s.block(id) !== null)) return null
    const square = await this.#square(id)
    if (!square || square.until <= this.#now()) this.#want(id, !forMap)
    return square?.grid ? flowsAt(square.grid, lat, lon, times) : null
  }

  /** The hours the forecast has at a place (ms); null: none. */
  async span(lat: number, lon: number): Promise<{ from: number; to: number } | null> {
    const id = squareAt(lat, lon)
    const grid = this.#opts.sources.some((s) => s.block(id) !== null) ? (await this.#square(id))?.grid : null
    return grid ? { from: grid.from, to: grid.from + (grid.hours - 1) * HOUR } : null
  }

  /** The places with the strongest currents in an area (`strongest`), from the squares that are there; the others are fetched (`pending`). */
  async places(area: { west: number; south: number; east: number; north: number }, parts: number): Promise<{ places: Place[]; pending: boolean }> {
    const [low, high] = [squareAt(area.south, area.west), squareAt(area.north, area.east)]
    const ids: SquareId[] = []
    for (let y = low.y; y <= high.y; y++) for (let x = low.x; x <= high.x; x++) if (this.#opts.sources.some((s) => s.block({ x, y }) !== null)) ids.push({ x, y })
    let pending = false
    const found: Place[] = []
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const answers = await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => this.#placesIn(id, parts)))
      for (const a of answers) {
        if (a) found.push(...a)
        else pending = true
      }
    }
    // a part's strongest place may lie a little outside the area
    const [dx, dy] = [SQUARE.lon / parts, SQUARE.lat / parts]
    const near = (p: Place) => p.lon > area.west - dx && p.lon < area.east + dx && p.lat > area.south - dy && p.lat < area.north + dy
    return { places: found.filter(near), pending }
  }

  async #placesIn(id: SquareId, parts: number): Promise<Place[] | null> {
    const key = `${id.x}/${id.y}/${parts}`
    const known = this.#places.get(key)
    if (known && known.until > this.#now()) return known.places
    const square = await this.#square(id)
    if (!square || square.until <= this.#now()) this.#want(id, false)
    if (!square) return null
    const places = square.grid ? strongest(square.grid, id, parts) : []
    this.#places.delete(key)
    this.#places.set(key, { until: square.until, places })
    if (this.#places.size > PLACES_KEPT) this.#places.delete(this.#places.keys().next().value!)
    return places
  }

  /** Until nothing is being fetched any more (tests, shutting down). */
  async idle(): Promise<void> {
    while (this.#working) await this.#working
  }

  #square(id: SquareId): Promise<Square | null> {
    const key = `${id.x}/${id.y}`
    let square = this.#memory.get(key)
    if (square) this.#memory.delete(key)
    else {
      square = this.#read(id)
      // one that is missing is looked for again
      square.then((s) => s ?? this.#forget(key, square!), () => this.#forget(key, square!))
    }
    this.#memory.set(key, square)
    if (this.#memory.size > IN_MEMORY) this.#memory.delete(this.#memory.keys().next().value!)
    return square
  }

  #forget(key: string, square: Promise<Square | null>): void {
    if (this.#memory.get(key) === square) this.#memory.delete(key)
  }

  async #read({ x, y }: SquareId): Promise<Square | null> {
    const { rows } = await this.#opts.pool.query<{ grid: GridShape | null; data: Buffer | null; fetched_at: Date }>('SELECT grid, data, fetched_at FROM current_squares WHERE x = $1 AND y = $2', [x, y])
    const row = rows[0]
    if (!row) return null
    return { grid: row.grid && row.data ? await unpack(row.grid, row.data) : null, until: row.fetched_at.getTime() + FRESH_MS }
  }

  #want(id: SquareId, weather: boolean): void {
    const key = `${id.x}/${id.y}`
    this.#waiting.set(key, { id, weather: weather || (this.#waiting.get(key)?.weather ?? false) })
    this.#working ??= this.#work().finally(() => (this.#working = undefined))
  }

  /** One block after the other. */
  async #work(): Promise<void> {
    // those asked for together come together
    await new Promise<void>((go) => setImmediate(go))
    for (let next = this.#waiting.values().next().value; next; next = this.#waiting.values().next().value) {
      await this.#fetch(next.id)
      this.#waiting.delete(`${next.id.x}/${next.id.y}`)
    }
  }

  async #fetch(id: SquareId): Promise<void> {
    for (const source of this.#opts.sources) {
      const block = source.block(id)
      if (block === null || (this.#paused.get(source.name) ?? 0) > this.#now()) continue
      try {
        const key = `${source.name} ${block}`
        let { grid, whole, run } = await source.load(block, this.#now(), this.#runs.get(key))
        if (grid === 'unchanged') {
          if (await this.#keep(whole)) return
          ;({ grid, whole, run } = await source.load(block, this.#now()))
          if (grid === 'unchanged') throw new Error('Currents: no forecast to keep')
        }
        this.#runs.delete(key)
        const stored = await this.#store(grid, whole)
        if (run) this.#runs.set(key, run)
        if (stored) this.#opts.onStored?.()
        return
      } catch (err) {
        this.#paused.set(source.name, this.#now() + PAUSE_MS)
        this.#opts.log?.warn({ err: { message: (err as Error).message }, source: source.name }, 'currents could not be fetched')
      }
    }
  }

  /** The same forecast is still the newest; false: some of its squares are not there. */
  async #keep(whole: Squares): Promise<boolean> {
    const { rowCount } = await this.#opts.pool.query('UPDATE current_squares SET fetched_at = $5 WHERE x >= $1 AND x < $2 AND y >= $3 AND y < $4', [whole.x, whole.x + whole.nx, whole.y, whole.y + whole.ny, new Date(this.#now())])
    if (rowCount !== whole.nx * whole.ny) return false
    this.#eachOf(whole, (key) => {
      this.#memory.delete(key)
      this.#waiting.delete(key)
    })
    return true
  }

  #eachOf(whole: Squares, each: (key: string) => void): void {
    for (let y = whole.y; y < whole.y + whole.ny; y++) for (let x = whole.x; x < whole.x + whole.nx; x++) each(`${x}/${y}`)
  }

  /** Whether the weather waited for any of it. */
  async #store(grid: CurrentGrid | null, whole: Squares): Promise<boolean> {
    let weather = false
    const at = new Date(this.#now())
    for (let y = whole.y; y < whole.y + whole.ny; y++) {
      for (let x = whole.x; x < whole.x + whole.nx; x++) {
        let part = grid && cut(grid, { x, y })
        if (part && part.from > this.#now()) {
          const before = await this.#read({ x, y })
          if (before?.grid) part = withEarlier(before.grid, part, this.#now())
        }
        const packed = part && (await pack(part))
        await this.#opts.pool.query(
          `INSERT INTO current_squares (x, y, grid, data, fetched_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (x, y) DO UPDATE SET grid = EXCLUDED.grid, data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
          [x, y, packed && JSON.stringify(packed.shape), packed && packed.data, at],
        )
        this.#memory.delete(`${x}/${y}`)
        weather ||= this.#waiting.get(`${x}/${y}`)?.weather ?? false
        this.#waiting.delete(`${x}/${y}`)
      }
    }
    await this.#opts.pool.query('DELETE FROM current_squares WHERE fetched_at < $1', [new Date(this.#now() - KEPT_MS)])
    return weather
  }
}
