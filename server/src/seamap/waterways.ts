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
/** Leads streams through lakes, but also a canal, where it has a canal's name (Loch Oich). At zoom 14 only. */
const FLOW = 'flowline'
const BARRIERS = new Set(['dam', 'weir', 'security_lock', 'floating_barrier'])
const GATES = new Set(['lock_gate'])
export const WATERWAYS_ZOOM = 11
/** A loose end is joined to other lines up to this far (m), to at most so many. */
const JOIN_M = 150
const MOST_JOINS = 4
const WATER_DIRECTIONS = 16
/** Straight on: up to so many of these to either side; and how much further out (in units of the plane). */
const AHEAD = 2
const FURTHER = [1, 2]
/** In units of the plane. */
const PAST_WEIR = 2.5
/** A line's end is joined to open water up to this far (m): in a harbour or at a sea lock the depths often begin later (Caledonian Canal at Loch Oich, 290 m). */
const TO_WATER_M = 350
/** Points closer together than this (m) are one. */
const SAME_M = 7
/** Land under a line for longer than this (m) closes it. */
export const CULVERT_M = 25
const STEP_M = 8
/** The same over a bank between a canal and the sea. */
const BANK_STEP_M = 3
/** So much land (m) on the way out of a lock may be its gate. */
const GATE_LAND_M = 10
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
  /** A join to open water from a place where the line itself goes on: over no land at all, not even a lock's gate (Clachnaharry and Corpach, owner, 2027-01-02: over the bank before the sea lock). */
  aside?: true
  /** A join to open water. */
  toWater?: true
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
function linesIn(tile: Tile, zoom: number, wanted: Set<string>): { kind: string; name: string; legs: [[number, number], [number, number]][] }[] {
  if (!tile.data) return []
  const found: { kind: string; name: string; legs: [[number, number], [number, number]][] }[] = []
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
        if (legs.length) found.push({ kind, name: String(f.properties.name ?? ''), legs })
      }
    }
  } catch {
    // a tile that cannot be read says nothing
  }
  return found
}

/** Dams, weirs and barriers no boat passes, as legs: a storm surge barrier looks like open water in the depths. Some are mapped at zoom 14 only. */
export const barriersIn = (tiles: Tile[], zoom: number): { kind: string; leg: [[number, number], [number, number]] }[] =>
  tiles.flatMap((t) => linesIn(t, zoom, BARRIERS).flatMap((l) => l.legs.map((leg) => ({ kind: l.kind, leg }))))

/**
 * Yellow buoys with a red, white and red board (CEVNI A.1): no entry, as before a weir or a sluice beside a lock (owner,
 * 2026-12-25: at the Oranjesluizen a suggestion went through the sluice).
 */
export function noEntryIn(tile: Tile, zoom: number): [number, number][] {
  if (!tile.data) return []
  const found: [number, number][] = []
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.seamark
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i)
      const p = f.properties
      if (f.type !== 1 || (p['seamark:type'] ?? p.type) !== 'buoy_special_purpose') continue
      if ((p['seamark:topmark:colour'] ?? p.topmark_color) !== 'red;white;red' && p.topmark_color !== 'red_white_red') continue
      const { geometry } = f.toGeoJSON(tile.x, tile.y, zoom)
      if (geometry.type === 'Point') found.push(geometry.coordinates as [number, number])
    }
  } catch {
    // a tile that cannot be read says nothing
  }
  return found
}

/** The lines boats follow, as legs. */
export const waterLinesIn = (tiles: Tile[], zoom: number): [[number, number], [number, number]][] => tiles.flatMap((t) => linesIn(t, zoom, KINDS).flatMap((l) => l.legs))

/** Land this near a lock's gate (m) is the lock: many have no chamber drawn (Crinan). */
export const GATE_M = 20
/** The gates of locks, as places. */
export const gatesIn = (tiles: Tile[], zoom: number): [number, number][] => tiles.flatMap((t) => linesIn(t, zoom, GATES).flatMap((l) => l.legs.flat()))

/** Land this near a canal's line through a lake (m) is a bridge over it. */
export const LEAD_M = 30
/** Where a canal goes on through a lake, as legs: also under a bridge that the map draws as land. */
export const canalsThroughLakes = (tiles: Tile[], zoom: number): [[number, number], [number, number]][] => {
  const found = tiles.flatMap((t) => linesIn(t, zoom, new Set(['canal', FLOW])))
  const canals = new Set(found.flatMap((l) => (l.kind === 'canal' && l.name ? [l.name] : [])))
  return found.flatMap((l) => (l.kind === FLOW && canals.has(l.name) ? l.legs : []))
}

/** Two whole numbers as one key: up to 33 million either way. */
const pairOf = (x: number, y: number) => (x + 2 ** 25) * 2 ** 26 + y + 2 ** 25

export class Waterways {
  readonly #plane: Plane
  /** The points, on the plane. */
  readonly x: number[] = []
  readonly y: number[] = []
  readonly ways: Way[] = []
  /** The ways at each point. */
  readonly at: number[][] = []
  /** Where a line of a tile begins or ends, also where another one meets it. */
  readonly #lineEnds = new Set<number>()
  readonly #points = new Map<number, number>()
  readonly #squares = new Map<number, number[]>()

  /** `isWater`: whether the search goes to a place on the plane by itself; lines are joined to such water. */
  constructor(tiles: Tile[], zoom: number, plane: Plane, isWater?: (p: { x: number; y: number }) => boolean) {
    this.#plane = plane
    let line = 0
    for (const t of tiles) {
      for (const { kind, legs } of linesIn(t, zoom, KINDS)) {
        line++
        for (const [from, to] of legs) this.#add(plane.at(...from), plane.at(...to), line, kind === 'fairway')
        if (kind !== 'canal') continue
        for (const p of [legs[0]![0], legs.at(-1)![1]]) this.#lineEnds.add(this.#point(plane.at(...p)))
      }
    }
    const loose = this.at.flatMap((ways, point) => (ways.length === 1 ? [point] : []))
    this.#join(loose)
    if (isWater) this.#toWater([...new Set([...loose, ...this.#lineEnds])], isWater)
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
        for (const way of this.#squares.get(pairOf(Math.floor(p.x / side) + i, Math.floor(p.y / side) + j)) ?? []) {
          const off = this.#off(this.ways[way]!, p)
          if (off <= metres) found.set(way, { way, off })
        }
      }
    }
    return [...found.values()]
  }

  /**
   * Closes the joins and lines that lead over land, where `onLand` knows (null: not known, nothing said). `inLock`: places
   * in a lock, where land is a gate. `opening`: what opens land on the way to open water as well, a gate further on or a canal the map draws as a flow line only right beside (Loch Oich). Only the ways `among` (default: every join) are looked at, each once.
   */
  check(onLand: (lon: number, lat: number) => boolean | null, inLock: (lon: number, lat: number) => boolean, among?: number[], opening: (lon: number, lat: number) => 'gate' | 'lead' | null = () => null): void {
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
      const parts = Math.max(1, Math.round(w.length / (w.toWater ? BANK_STEP_M : STEP_M)))
      let known = true
      /** m of land on a join in all: in pieces, between gates, it is land as well. */
      let onJoin = 0
      /** m of land on the way to open water, in a lock as well: all but its gate is the bank (Corpach, owner, 2027-01-02). */
      let bank = 0
      for (let k = 0; k < parts; k++) {
        const [x, y] = [this.x[p]! + (dx * (k + 0.5)) / parts, this.y[p]! + (dy * (k + 0.5)) / parts]
        // a join is ours, not a line drawn a little off: along a shore it would hide behind the water beside it (Crinan)
        const lands = (w.line < 0 ? [0] : [0, BESIDE_M, -BESIDE_M]).map((d) => onLand(...this.#plane.place(x - ((dy / size) * d) / unit, y + ((dx / size) * d) / unit)))
        if (lands[0] === null) known = false
        if (w.toWater && lands[0]) {
          const opened = opening(...this.#plane.place(x, y))
          // the gate at the canal's own end is behind the boat by then
          const fromEnd = (w.length * (p === w.a ? k + 0.5 : parts - k - 0.5)) / parts
          if (opened !== 'lead' && !(opened === 'gate' && fromEnd > GATE_M)) bank += w.length / parts
        }
        if (lands.every((l) => l === true) && !inLock(...this.#plane.place(x, y))) {
          run += w.length / parts
          if (w.line < 0) onJoin += w.length / parts
          if (over.at(-1) !== w) over.push(w)
        } else end()
      }
      if (onJoin > CULVERT_M || (w.toWater && bank > (w.aside ? 0 : GATE_LAND_M))) w.land = true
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
        const known = this.#points.get(pairOf(cx + i, cy + j))
        if (known !== undefined && Math.hypot(this.x[known]! - x, this.y[known]! - y) <= step) return known
      }
    }
    const point = this.x.push(x) - 1
    this.y.push(y)
    this.at.push([])
    this.#points.set(pairOf(cx, cy), point)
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

  #way(a: number, b: number, line: number, fairway: boolean, more: Pick<Way, 'aside' | 'toWater'> = {}): void {
    if (a === b) return
    const length = Math.hypot(this.x[a]! - this.x[b]!, this.y[a]! - this.y[b]!) * this.#plane.unit
    const way = this.ways.push({ a, b, length, line, fairway, land: null, width: null, ...more }) - 1
    this.at[a]!.push(way)
    this.at[b]!.push(way)
    const side = SQUARE_M / this.#plane.unit
    // a join may be longer than a unit
    const parts = Math.ceil(length / this.#plane.unit)
    for (let k = 0; k < parts; k++) {
      const t = (k + 0.5) / parts
      const square = pairOf(Math.floor((this.x[a]! + (this.x[b]! - this.x[a]!) * t) / side), Math.floor((this.y[a]! + (this.y[b]! - this.y[a]!) * t) / side))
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

  /**
   * Each loose end with the open water around it, one join in each direction: which of them lead over land only the finer map
   * tells (`check`). Also from an end in open water, a little further: a weir beside the last lock may close its place on the grid.
   */
  #toWater(loose: number[], isWater: (p: P) => boolean): void {
    const reach = TO_WATER_M / this.#plane.unit
    for (const point of loose) {
      const p = { x: this.x[point]!, y: this.y[point]! }
      const own = this.ways[this.at[point]![0] ?? -1]
      if (!own) continue
      const aside = this.at[point]!.filter((w) => this.ways[w]!.line >= 0).length > 1
      const back = own.a === point ? own.b : own.a
      const ahead = Math.atan2(p.y - this.y[back]!, p.x - this.x[back]!)
      for (let k = 0; k < WATER_DIRECTIONS; k++) {
        const angle = ahead + (k / WATER_DIRECTIONS) * 2 * Math.PI
        for (let off = isWater(p) ? PAST_WEIR : 0.5; off <= reach; off += 0.5) {
          const at = { x: p.x + Math.cos(angle) * off, y: p.y + Math.sin(angle) * off }
          if (!isWater(at)) continue
          this.#way(point, this.#point(at), -1, false, { toWater: true, ...(aside && { aside }) })
          // right before a sea lock the piers may close the way on from there: straight on also a little further out
          for (const more of aside || (k > AHEAD && k < WATER_DIRECTIONS - AHEAD) ? [] : FURTHER) {
            const on = { x: at.x + Math.cos(angle) * more, y: at.y + Math.sin(angle) * more }
            if (isWater(on)) this.#way(point, this.#point(on), -1, false, { toWater: true })
          }
          break
        }
      }
    }
  }

  /** Each loose end with the nearest point of the lines around it. */
  #join(loose: number[]): void {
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
