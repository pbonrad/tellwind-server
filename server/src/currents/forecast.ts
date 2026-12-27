import type { Pool } from '../db.ts'
import { cut, flowsAt, pack, squareAt, unpack, type CurrentGrid, type Flow, type GridShape, type SquareId } from './grid.ts'

/**
 * The forecast currents, in squares kept in the database. Asking never waits for the services they come from: it answers with what is
 * there, and a square that is missing or older than FRESH_MS is fetched in the background with its whole block. So data
 * is only fetched where somebody needs it, and only while they do.
 */
export interface CurrentSource {
  name: string
  /** The block a square is fetched with; null: not covered. */
  block(square: SquareId): string | null
  /** A block's forecast (null: the model has nothing there) and the squares it fills. Throws when it cannot be had. */
  load(block: string, now: number): Promise<{ grid: CurrentGrid | null; whole: { x: number; y: number; nx: number; ny: number } }>
}

const HOUR = 3_600_000
export const FRESH_MS = 6 * HOUR
/** Squares nobody needed for so long are deleted. */
const KEPT_MS = 14 * 24 * HOUR
/** After a failure a source is not asked for so long. */
const PAUSE_MS = 15 * 60_000
/** Squares kept unpacked, about 0.4 MB each. */
const IN_MEMORY = 60

type Square = { grid: CurrentGrid | null; until: number }

export interface ForecastOptions {
  pool: Pool
  /** The first that covers a square and answers counts. */
  sources: CurrentSource[]
  /** A block has arrived: what was worked out without it is outdated. */
  onStored?: (() => void) | undefined
  log?: { warn(obj: object, msg: string): void } | undefined
  now?: () => number
}

export class CurrentForecast {
  readonly #opts: ForecastOptions
  readonly #now: () => number
  readonly #memory = new Map<string, Promise<Square | null>>()
  readonly #waiting = new Map<string, SquareId>()
  readonly #paused = new Map<string, number>()
  #working: Promise<void> | undefined

  constructor(opts: ForecastOptions) {
    this.#opts = opts
    this.#now = opts.now ?? Date.now
  }

  /** m/s at each time (ms), null outside the forecast; 'dry': no water at the place; null: not known (yet), or not covered. */
  async at(lat: number, lon: number, times: number[]): Promise<(Flow | null)[] | 'dry' | null> {
    const id = squareAt(lat, lon)
    if (!this.#opts.sources.some((s) => s.block(id) !== null)) return null
    const square = await this.#square(id)
    if (!square || square.until <= this.#now()) this.#want(id)
    return square?.grid ? flowsAt(square.grid, lat, lon, times) : null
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

  #want(id: SquareId): void {
    this.#waiting.set(`${id.x}/${id.y}`, id)
    this.#working ??= this.#work().finally(() => (this.#working = undefined))
  }

  /** One block after the other. */
  async #work(): Promise<void> {
    // those asked for together come together
    await new Promise<void>((go) => setImmediate(go))
    for (let next = this.#waiting.values().next().value; next; next = this.#waiting.values().next().value) {
      await this.#fetch(next)
      this.#waiting.delete(`${next.x}/${next.y}`)
    }
  }

  async #fetch(id: SquareId): Promise<void> {
    for (const source of this.#opts.sources) {
      const block = source.block(id)
      if (block === null || (this.#paused.get(source.name) ?? 0) > this.#now()) continue
      try {
        const { grid, whole } = await source.load(block, this.#now())
        await this.#store(grid, whole)
        this.#opts.onStored?.()
        return
      } catch (err) {
        this.#paused.set(source.name, this.#now() + PAUSE_MS)
        this.#opts.log?.warn({ err: { message: (err as Error).message }, source: source.name }, 'currents could not be fetched')
      }
    }
  }

  async #store(grid: CurrentGrid | null, whole: { x: number; y: number; nx: number; ny: number }): Promise<void> {
    const at = new Date(this.#now())
    for (let y = whole.y; y < whole.y + whole.ny; y++) {
      for (let x = whole.x; x < whole.x + whole.nx; x++) {
        const part = grid && cut(grid, { x, y })
        const packed = part && (await pack(part))
        await this.#opts.pool.query(
          `INSERT INTO current_squares (x, y, grid, data, fetched_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (x, y) DO UPDATE SET grid = EXCLUDED.grid, data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
          [x, y, packed && JSON.stringify(packed.shape), packed && packed.data, at],
        )
        this.#memory.delete(`${x}/${y}`)
        this.#waiting.delete(`${x}/${y}`)
      }
    }
    await this.#opts.pool.query('DELETE FROM current_squares WHERE fetched_at < $1', [new Date(this.#now() - KEPT_MS)])
  }
}
