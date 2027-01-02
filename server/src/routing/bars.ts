import FlatQueue from 'flatqueue'
import type { Fairways } from './fairways.ts'
import type { Lateral } from '../seamap/channels.ts'
import { distances, nearestOn } from '../geo/line.ts'
import { closed, distanceFrom, DOUBTFUL, type Grid } from './grid.ts'
import { legOver } from './draw.ts'
import { BAR } from './rules.ts'

/**
 * Shallow water beside the open sea (owner, 2026-12-31: Vlieland, over the Gronden van Stortemelk): the bar before an inlet or a river, where seas break and banks move, so that what a
 * survey shows as just enough water is no reason to leave the buoyed channel through it. Decided by the depths alone: the open sea is deep water with room all round (`BAR`), so that no
 * lake and no channel between flats is one; a bar lies within reach of it over water, not across an island.
 */
export class Bars {
  readonly #grid: Grid
  readonly #fairways: Fairways
  readonly #shallow: Uint8Array
  /** Those of a bar, and those near one. */
  readonly #cells: number[] = []
  readonly #near: number[] = []
  /** Near the open sea, whatever the depth. */
  readonly #seaward: (cell: number) => boolean

  /** `draft` in m. */
  constructor(grid: Grid, draft: number, fairways: Fairways) {
    this.#grid = grid
    this.#fairways = fairways
    const { width, height, depth, cellM } = grid
    this.#shallow = new Uint8Array(width * height)
    const size = Math.max(1, Math.round(BAR.block / cellM))
    const [columns, rows] = [Math.ceil(width / size), Math.ceil(height / size)]
    const [deep, wet] = [new Uint32Array(columns * rows), new Uint32Array(columns * rows)]
    const all = new Uint32Array(columns * rows)
    for (let i = 0; i < depth.length; i++) {
      const b = Math.floor(Math.floor(i / width) / size) * columns + Math.floor((i % width) / size)
      const d = depth[i]!
      all[b]!++
      if (!closed(d)) wet[b]!++
      if (d >= BAR.deep && d < DOUBTFUL) deep[b]!++
    }
    const blockM = size * cellM
    const isDeep = (b: number) => deep[b]! >= all[b]! * BAR.most
    // deep water with room all round, then everything near it over water
    const toShoal = reached(columns, rows, BAR.room / blockM, (b) => !isDeep(b), () => true)
    const toSea = reached(columns, rows, (BAR.room + BAR.beside) / blockM, (b) => toShoal[b] === Infinity, (b) => wet[b]! >= all[b]! / 2)
    this.#seaward = (i) => toSea[Math.floor(Math.floor(i / width) / size) * columns + Math.floor((i % width) / size)]! < Infinity
    const enough = (draft + BAR.under) * 100
    for (let i = 0; i < depth.length; i++) {
      if (depth[i]! >= enough) continue
      if (!this.#seaward(i)) continue
      this.#shallow[i] = 1
      this.#cells.push(i)
    }
    if (!this.#cells.length) return
    const reach = Math.min(254, (BAR.near / cellM) * 10)
    const off = distanceFrom(width, height, (i) => !!this.#shallow[i], 255)
    for (let i = 0; i < off.length; i++) if (off[i] && off[i]! <= reach && depth[i]! < BAR.deep) this.#near.push(i)
  }

  /** The cells of bars (`on`), and those near one, outside of marked channels and fairways. */
  *outside(): Generator<{ cell: number; on: boolean }> {
    for (const cell of this.#cells) if (!this.#fairways.holds(cell)) yield { cell, on: true }
    for (const cell of this.#near) if (!this.#fairways.holds(cell)) yield { cell, on: false }
  }

  /** Whether a mark at the open sea stands before the channel a line goes by, from there to its end inshore: a red or green one up to `before` (m) from it that the line passes within `past` (m). */
  isBefore(mark: [number, number], line: [number, number][], marks: Lateral[], { before, past }: { before: number; past: number }): boolean {
    if (!this.#seaward(this.#grid.cellAt(...mark))) return false
    return marks.some((m) => m.at !== 'harbour' && distances([m.place, mark])[1]! <= before && line.some((b, k) => k > 0 && nearestOn(line[k - 1]!, b, m.place).off <= past))
  }

  /** The neighbours in the rows of marks of channels near the open sea. */
  rows(marks: Lateral[]): [Lateral, Lateral][] {
    const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
    const near = marks.filter((m) => m.at !== 'harbour' && this.#seaward(this.#grid.cellAt(...m.place)) && marks.some((o) => o.side !== m.side && apart(o, m) <= BAR.across))
    return near.flatMap((a, i) => near.slice(i + 1).flatMap((b): [Lateral, Lateral][] => {
      const gap = apart(a, b)
      // none of their colour between: neighbours
      if (a.side !== b.side || gap > BAR.gap || near.some((c) => c !== a && c !== b && c.side === a.side && Math.max(apart(a, c), apart(b, c)) < gap)) return []
      return [[a, b]]
    }))
  }

  /** Those of them a line passes between: it leaves the channel, or comes into it, before its end. */
  left(line: [number, number][], rows: [Lateral, Lateral][]): [Lateral, Lateral][] {
    const at = line.map((p) => this.#grid.positionOf(...p))
    type At = { x: number; y: number }
    const side = (p: At, q: At, r: At) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
    return rows.filter(([a, b]) => {
      const [p, q] = [this.#grid.positionOf(...a.place), this.#grid.positionOf(...b.place)]
      return at.some((d, k) => k > 0 && side(p, q, at[k - 1]!) * side(p, q, d) < 0 && side(at[k - 1]!, d, p) * side(at[k - 1]!, d, q) < 0)
    })
  }

  /** How far a line leads over a bar outside of the marks, and how far it is between marks (m). */
  along(line: [number, number][]): { bar: number; marked: number } {
    const sum = { bar: 0, marked: 0 }
    for (let k = 1; k < line.length; k++) {
      const { length, parts, cellAt } = legOver(this.#grid, line[k - 1]!, line[k]!)
      for (let i = 0; i < parts; i++) {
        const cell = cellAt(i)
        const long = (length * this.#grid.cellM) / parts
        if (this.#fairways.holds(cell)) sum.marked += long
        else if (this.#shallow[cell]) sum.bar += long
      }
    }
    return sum
  }
}

/** How far each block is from the nearest `from` one over `through` ones, in blocks; further than `most`: Infinity. */
function reached(columns: number, rows: number, most: number, from: (b: number) => boolean, through: (b: number) => boolean): Float32Array {
  const far = new Float32Array(columns * rows).fill(Infinity)
  const queue = new FlatQueue<number>()
  for (let b = 0; b < far.length; b++) {
    if (!from(b)) continue
    far[b] = 0
    queue.push(b, 0)
  }
  while (queue.length) {
    const off = queue.peekValue()!
    const b = queue.pop()!
    if (off > far[b]! + 1e-3) continue
    const [x, y] = [b % columns, Math.floor(b / columns)]
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= columns || y + dy >= rows) continue
      const to = b + dy * columns + dx
      const next = far[b]! + Math.hypot(dx, dy)
      if (next > most || next >= far[to]! || !through(to)) continue
      far[to] = next
      queue.push(to, next)
    }
  }
  return far
}
