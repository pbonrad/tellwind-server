import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'

/**
 * The network of canals, rivers and fairways (release 0.34, for suggested routes): the middle lines in the Seamap tiles'
 * `waterway` layer, which run through locks and under bridges. Read at zoom 11 for a whole area (9 tiles for the southwest of
 * Friesland, 340 at zoom 14), then compared at zoom 14 along a way found (`check`). Tried on 2026-12-24:
 * - lines are cut at each tile's edge, and pieces of less than about 150 m are missing at zoom 11 (under a bridge): loose
 *   ends are joined to what is near, and a join over land is closed again;
 * - a culvert is not marked: a line over land for more than `CULVERT_M` is one, but for locks, whose gates may be drawn as land.
 * No widths, depths or bridges here: the lines have none.
 */
/** Lines a boat may follow; `fairway` leads through open water, where the depths decide. */
const KINDS = new Set(['canal', 'river', 'fairway', 'link', 'tidal_channel', 'lock'])
const BARRIERS = new Set(['dam', 'weir', 'security_lock', 'floating_barrier'])
export const WATERWAYS_ZOOM = 11
/** A loose end is joined to other lines up to this far (m), to at most so many. */
const JOIN_M = 150
const MOST_JOINS = 4
/** Points closer together than this (m) are one. */
const SAME_M = 7
/** Land under a line for longer than this (m) closes it. */
export const CULVERT_M = 25
const STEP_M = 8
/** Drawn lines are not exact: land counts only where it lies this far to both sides too (m). */
const BESIDE_M = 5
/** Water is measured in steps of this size, up to `WIDEST_M` (m): wider canals all count the same. */
const WIDTH_STEP_M = 1
export const WIDEST_M = 24
/** The line may lie beside the water by so much (m). */
const ASIDE_M = [0, 3, -3, 6, -6]
/** Joins are looked for in squares of this size (m). */
const SQUARE_M = 200

/** A flat map to measure on, such as the search's grid: x to the east, y to the south, in units of `unit` metres. */
export interface Plane {
  unit: number
  at(lon: number, lat: number): { x: number; y: number }
  place(x: number, y: number): [number, number]
}

export interface Way {
  /** Its ends, as points of the network. */
  a: number
  b: number
  /** m */
  length: number
  /** Which line of a tile it belongs to; −1: joins two. */
  line: number
  fairway: boolean
  /** Over land: null while not looked at. */
  land: boolean | null
  /** Of the water across it (m, at most `WIDEST_M`); null while not measured, or where the map says nothing. */
  width: number | null
}

interface P {
  x: number
  y: number
}

/** The part of a leg inside a tile; null: none. */
function cut(a: P, b: P, extent: number): [P, P] | null {
  let [from, to] = [0, 1]
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  for (const [p, q] of [[-dx, a.x], [dx, extent - a.x], [-dy, a.y], [dy, extent - a.y]] as const) {
    if (p === 0) {
      if (q < 0) return null
    } else if (p < 0) from = Math.max(from, q / p)
    else to = Math.min(to, q / p)
  }
  if (from >= to) return null
  return [{ x: a.x + from * dx, y: a.y + from * dy }, { x: a.x + to * dx, y: a.y + to * dy }]
}

/** The lines of the `waterway` layer of a tile with their kind, as places; cut at its edge. */
function linesIn(tile: Tile, zoom: number, wanted: Set<string>): { kind: string; legs: [[number, number], [number, number]][] }[] {
  if (!tile.data) return []
  const found: { kind: string; legs: [[number, number], [number, number]][] }[] = []
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.waterway
    const world = 2 ** zoom
    for (let i = 0; layer && i < layer.length; i++) {
      const f: VectorTileFeature = layer.feature(i)
      const kind = String(f.properties.category ?? '')
      if (f.type !== 2 || !wanted.has(kind)) continue
      const place = (p: P): [number, number] => [mercatorLon(tile.x + p.x / layer.extent, world), mercatorLat(tile.y + p.y / layer.extent, world)]
      for (const line of f.loadGeometry()) {
        const legs: [[number, number], [number, number]][] = []
        for (let k = 1; k < line.length; k++) {
          const leg = cut(line[k - 1]!, line[k]!, layer.extent)
          if (leg) legs.push([place(leg[0]), place(leg[1])])
        }
        if (legs.length) found.push({ kind, legs })
      }
    }
  } catch {
    // a tile that cannot be read says nothing
  }
  return found
}

/** Dams, weirs and barriers no boat passes, as legs: a storm surge barrier looks like open water in the depths. Some are mapped at zoom 14 only. */
export const barriersIn = (tiles: Tile[], zoom: number): [[number, number], [number, number]][] => tiles.flatMap((t) => linesIn(t, zoom, BARRIERS).flatMap((l) => l.legs))

export class Waterways {
  readonly #plane: Plane
  /** The points, on the plane. */
  readonly x: number[] = []
  readonly y: number[] = []
  readonly ways: Way[] = []
  /** The ways at each point. */
  readonly at: number[][] = []
  readonly #points = new Map<string, number>()
  readonly #squares = new Map<string, number[]>()

  constructor(tiles: Tile[], zoom: number, plane: Plane) {
    this.#plane = plane
    let line = 0
    for (const t of tiles) {
      for (const { kind, legs } of linesIn(t, zoom, KINDS)) {
        line++
        for (const [from, to] of legs) this.#add(plane.at(...from), plane.at(...to), line, kind === 'fairway')
      }
    }
    this.#join()
  }

  place(point: number): [number, number] {
    return this.#plane.place(this.x[point]!, this.y[point]!)
  }

  /** The ways within `metres` of a place on the plane, with how far off each is (m). */
  near(p: P, metres: number): { way: number; off: number }[] {
    const side = SQUARE_M / this.#plane.unit
    // a way is filed under places on it at most a unit apart
    const reach = Math.ceil((metres / this.#plane.unit + 1) / side)
    const found = new Map<number, { way: number; off: number }>()
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        for (const way of this.#squares.get(`${Math.floor(p.x / side) + i}/${Math.floor(p.y / side) + j}`) ?? []) {
          const off = this.#off(this.ways[way]!, p)
          if (off <= metres) found.set(way, { way, off })
        }
      }
    }
    return [...found.values()]
  }

  /**
   * Closes the joins and lines that lead over land, where `onLand` knows (null: not known, nothing said). `inLock`: places
   * in a lock, where land is a gate. Only the ways `among` (default: every join) are looked at, each once.
   */
  check(onLand: (lon: number, lat: number) => boolean | null, inLock: (lon: number, lat: number) => boolean, among?: number[]): void {
    const { unit } = this.#plane
    const wanted = among ? among.map((k) => this.ways[k]!) : this.ways.filter((w) => w.line < 0)
    let run = 0
    let over: Way[] = []
    let last: Way | null = null
    const end = () => {
      if (run > CULVERT_M) for (const w of over) w.land = true
      run = 0
      over = []
    }
    for (const w of wanted) {
      // a culvert goes on from one way into the next only where they follow each other
      const follows = last && (last.a === w.a || last.b === w.a || last.a === w.b || last.b === w.b)
      if (!follows) end()
      const backwards = !!last && (last.a === w.b || last.b === w.b)
      const [p, q] = backwards ? [w.b, w.a] : [w.a, w.b]
      const [dx, dy] = [this.x[q]! - this.x[p]!, this.y[q]! - this.y[p]!]
      const size = Math.hypot(dx, dy) || 1
      const parts = Math.max(1, Math.round(w.length / STEP_M))
      let known = true
      for (let k = 0; k < parts; k++) {
        const [x, y] = [this.x[p]! + (dx * (k + 0.5)) / parts, this.y[p]! + (dy * (k + 0.5)) / parts]
        const lands = [0, BESIDE_M, -BESIDE_M].map((d) => onLand(...this.#plane.place(x - ((dy / size) * d) / unit, y + ((dx / size) * d) / unit)))
        if (lands[0] === null) known = false
        if (lands.every((l) => l === true) && !inLock(...this.#plane.place(x, y))) {
          run += w.length / parts
          if (over.at(-1) !== w) over.push(w)
        } else end()
      }
      if (known) w.land ??= false
      last = w
    }
    end()
  }

  /** How wide the water is across a way, by the map's land. */
  measure(way: number, onLand: (lon: number, lat: number) => boolean | null): void {
    const w = this.ways[way]!
    const { unit } = this.#plane
    const [ax, ay] = [this.x[w.a]!, this.y[w.a]!]
    const [dx, dy] = [this.x[w.b]! - ax, this.y[w.b]! - ay]
    const size = Math.hypot(dx, dy) || 1
    const land = (m: number) => onLand(...this.#plane.place(ax + dx / 2 - ((dy / size) * m) / unit, ay + dy / 2 + ((dx / size) * m) / unit))
    if (land(0) === null) return
    const middle = ASIDE_M.find((m) => !land(m))
    if (middle === undefined) {
      w.width = 0
      return
    }
    let [from, to] = [middle, middle]
    while (to - from < WIDEST_M && !land(to + WIDTH_STEP_M)) to += WIDTH_STEP_M
    while (to - from < WIDEST_M && !land(from - WIDTH_STEP_M)) from -= WIDTH_STEP_M
    w.width = Math.min(WIDEST_M, to - from + WIDTH_STEP_M)
  }

  #point({ x, y }: P): number {
    const step = SAME_M / this.#plane.unit
    const [cx, cy] = [Math.round(x / step), Math.round(y / step)]
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const known = this.#points.get(`${cx + i}/${cy + j}`)
        if (known !== undefined && Math.hypot(this.x[known]! - x, this.y[known]! - y) <= step) return known
      }
    }
    const point = this.x.push(x) - 1
    this.y.push(y)
    this.at.push([])
    this.#points.set(`${cx}/${cy}`, point)
    return point
  }

  /** A leg as ways of at most a unit each, so that it can be left for the open water anywhere. */
  #add(from: P, to: P, line: number, fairway: boolean): void {
    const parts = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y)))
    let last = this.#point(from)
    for (let k = 1; k <= parts; k++) {
      const next = this.#point({ x: from.x + ((to.x - from.x) * k) / parts, y: from.y + ((to.y - from.y) * k) / parts })
      this.#way(last, next, line, fairway)
      last = next
    }
  }

  #way(a: number, b: number, line: number, fairway: boolean): void {
    if (a === b) return
    const length = Math.hypot(this.x[a]! - this.x[b]!, this.y[a]! - this.y[b]!) * this.#plane.unit
    const way = this.ways.push({ a, b, length, line, fairway, land: null, width: null }) - 1
    this.at[a]!.push(way)
    this.at[b]!.push(way)
    const side = SQUARE_M / this.#plane.unit
    // a join may be longer than a unit
    const parts = Math.ceil(length / this.#plane.unit)
    for (let k = 0; k < parts; k++) {
      const t = (k + 0.5) / parts
      const square = `${Math.floor((this.x[a]! + (this.x[b]! - this.x[a]!) * t) / side)}/${Math.floor((this.y[a]! + (this.y[b]! - this.y[a]!) * t) / side)}`
      const there = this.#squares.get(square)
      if (!there) this.#squares.set(square, [way])
      else if (there.at(-1) !== way) there.push(way)
    }
  }

  #off(w: Way, p: P): number {
    const [ax, ay] = [this.x[w.a]!, this.y[w.a]!]
    const [dx, dy] = [this.x[w.b]! - ax, this.y[w.b]! - ay]
    const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(ax + t * dx - p.x, ay + t * dy - p.y) * this.#plane.unit
  }

  /** Each loose end with the nearest point of the lines around it. */
  #join(): void {
    const loose = this.at.flatMap((ways, point) => (ways.length === 1 ? [point] : []))
    for (const point of loose) {
      const own = this.ways[this.at[point]![0]!]!
      const p = { x: this.x[point]!, y: this.y[point]! }
      const best = new Map<number, { way: Way; off: number }>()
      for (const { way, off } of this.near(p, JOIN_M)) {
        const w = this.ways[way]!
        if (w.line < 0 || w.line === own.line || w.a === point || w.b === point) continue
        if (off < (best.get(w.line)?.off ?? Infinity)) best.set(w.line, { way: w, off })
      }
      const far = (q: number) => Math.hypot(this.x[q]! - p.x, this.y[q]! - p.y)
      for (const { way } of [...best.values()].sort((a, b) => a.off - b.off).slice(0, MOST_JOINS)) this.#way(point, far(way.a) < far(way.b) ? way.a : way.b, -1, false)
    }
  }
}
