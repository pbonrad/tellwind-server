import { distances, nearestOn, part, perDegree, simplify } from '../geo/line.ts'
import { oppositeOf, type Channel } from '../seamap/channels.ts'
import { landIn } from '../seamap/land.ts'
import type { Canals } from './canals.ts'
import type { Grid } from './grid.ts'
import type { Obstacles } from './obstacles.ts'
import type { Router } from './router.ts'
import { CANAL_LINE_M, CARDINAL_ROUND, CORNER_M, LEAST_COST, MOST_ROUNDS, ROOM_M, SCHEME, SPORT, STRAIGHT_M, TURNS, type Costs } from './rules.ts'

/** One place in so many along a leg is looked at first. */
const GLANCE = 12
/** What a leg costs that no rule allows, as the search found it (cells): more than any way of allowed ones. */
const AS_FOUND = 1e6

/** A path on the grid or on the network, as one search found it. */
export interface Piece {
  onNet: boolean
  /** On the network: with nothing of the grid. */
  path: number[]
  costs: number[]
}

/** A line and what it costs (in cells). */
interface Straight {
  line: [number, number][]
  cost: number
}

/** A leg of a channel, asked about again and again: its box tells at once that most places are far from it. */
class Leg {
  readonly #a: number[]
  readonly #b: number[]
  readonly #half: number
  /** West, south, east, north of all that may lie `within` it. */
  readonly box: [number, number, number, number]

  constructor(a: number[], b: number[], half: number) {
    this.#a = a
    this.#b = b
    this.#half = half
    const [latM, lonM] = perDegree(a[1]!)
    const [dy, dx] = [(half * 1.1) / latM, (half * 1.1) / lonM]
    this.box = [Math.min(a[0]!, b[0]!) - dx, Math.min(a[1]!, b[1]!) - dy, Math.max(a[0]!, b[0]!) + dx, Math.max(a[1]!, b[1]!) + dy]
  }

  /** Between its marks. */
  within(p: number[]): boolean {
    const [west, south, east, north] = this.box
    if (p[0]! < west || p[0]! > east || p[1]! < south || p[1]! > north) return false
    return nearestOn(this.#a, this.#b, p).off <= this.#half
  }
}

/** The legs of all channels and their marks, as #legCost asks for them. */
class Between {
  readonly #legs: Leg[]
  readonly #boxes: Float64Array
  readonly marks: { place: number[]; clear: number }[]

  constructor(channels: Channel[]) {
    this.#legs = channels.flatMap((c) => c.half.map((half, k) => new Leg(c.line[k]!, c.line[k + 1]!, half)))
    this.#boxes = Float64Array.from(this.#legs.flatMap((l) => l.box))
    this.marks = channels.flatMap((c) => c.marks.map((m) => ({ place: m.place, clear: m.clear * 0.75 })))
  }

  /** Those any place in a box may lie `within`. */
  meeting(west: number, south: number, east: number, north: number): Leg[] {
    const boxes = this.#boxes
    const out: Leg[] = []
    for (let k = 0; k < boxes.length; k += 4) if (east >= boxes[k]! && north >= boxes[k + 1]! && west <= boxes[k + 2]! && south <= boxes[k + 3]!) out.push(this.#legs[k / 4]!)
    return out
  }
}

/** A leg over the grid: its length (in cells), and the cells along it, three looks at each: `cellAt(0)` to `cellAt(parts)`. */
export function legOver(grid: Grid, a: [number, number], b: [number, number]): { length: number; parts: number; cellAt: (k: number) => number } {
  const { width } = grid
  const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
  const [dx, dy] = [q.x - p.x, q.y - p.y]
  const length = Math.hypot(dx, dy)
  const parts = Math.max(1, Math.ceil(length * 3))
  return { length, parts, cellAt: (k) => Math.floor(p.y + (dy * k) / parts) * width + Math.floor(p.x + (dx * k) / parts) }
}

/** Whether a line goes through such cells, for more than `least` (cells) at a time. */
export function enters(grid: Grid, line: [number, number][], is: (cell: number) => boolean, least = 0): boolean {
  return line.some((b, k) => {
    if (!k) return false
    const { length, parts, cellAt } = legOver(grid, line[k - 1]!, b)
    let run = 0
    for (let i = 0; i <= parts; i++) {
      run = is(cellAt(i)) ? run + length / parts : 0
      if (run > least) return true
    }
    return false
  })
}

/**
 * From the search's path, cell by cell, to a line a boat would sail: cut into its `pieces` on the grid and on the network
 * of canals, those on the grid drawn with as few corners as they need (`overWater`), put together again (`joined`), and
 * without the points that change nothing (`needed`).
 */
export class Drawing {
  readonly #router: Router
  readonly #obstacles: Obstacles
  readonly #canals: Canals | null
  /** Cells as places, the ends exactly where they were asked for. */
  readonly #places: (cells: number[]) => [number, number][]
  /** The marks a line keeps `CARDINAL_ROUND.channel` from: those of no channel. */
  #clear: [number, number][] = []
  #known: { channels: Channel[]; between: Between } | null = null

  constructor(router: Router, obstacles: Obstacles, places: (cells: number[]) => [number, number][], canals: Canals | null) {
    this.#router = router
    this.#obstacles = obstacles
    this.#places = places
    this.#canals = canals
  }

  #between(): Between {
    const { channels } = this.#obstacles
    if (this.#known?.channels !== channels) this.#known = { channels, between: new Between(channels) }
    return this.#known.between
  }

  /**
   * A path with the cells of the grid for the points of the network, where that leads over water the grid is open in, with
   * no lock or bridge on it: the line is then drawn over the open water as one, not from one bit of a mapped line to the next.
   */
  #offLines(path: number[]): number[] {
    const router = this.#router
    const { cells, grid, barred } = router
    const out = [...path]
    for (let a = 0; a < path.length; a++) {
      if (path[a]! < cells) continue
      let b = a
      while (b + 1 < path.length && path[b + 1]! >= cells) b++
      const points = path.slice(a, b + 1).map((i) => router.placeOf(i))
      const over = path.slice(a - 1, b + 2).map((i) => (i < cells ? i : grid.cellAt(...router.placeOf(i))))
      const shut = (i: number) => !!barred[i] || !!router.blocked[i] || router.needsChannel(i)
      if (a > 0 && b < path.length - 1 && !enters(grid, [router.placeOf(path[a - 1]!), ...points, router.placeOf(path[b + 1]!)], shut) && !over.some((i, k) => k > 0 && router.walled(over[k - 1]!, i))) {
        points.forEach((p, k) => (out[a + k] = grid.cellAt(p[0], p[1])))
      }
      a = b
    }
    return out
  }

  /** A path cut where it changes between the grid and the network; a single cell between two parts of the network is none. */
  pieces(found: { path: number[]; costs: number[] }): Piece[] {
    const { cells } = this.#router
    const { costs } = found
    const path = this.#offLines(found.path)
    const pieces: Piece[] = []
    for (let a = 0; a < path.length; ) {
      const onNet = path[a]! >= cells
      let b = a
      while (b + 1 < path.length && path[b + 1]! >= cells === onNet) b++
      if (onNet || a < b || path.length === 1) pieces.push({ onNet, path: path.slice(a, b + 1), costs: costs.slice(a, b + 1) })
      a = b + 1
    }
    return pieces
  }

  /** The pieces as one line: along the network to within `CANAL_LINE_M`, `drawn` between; where they meet, the network's point counts. */
  joined(pieces: Piece[], drawn: (piece: Piece) => [number, number][]): [number, number][] {
    const line: [number, number][] = []
    pieces.forEach((piece, k) => {
      let points: [number, number][]
      if (piece.onNet) points = simplify(piece.path.map((i) => this.#router.placeOf(i)), CANAL_LINE_M)
      else {
        points = drawn(piece)
        const [before, after] = [pieces[k - 1]?.path.at(-1), pieces[k + 1]?.path[0]]
        // the search went by the cell's middle: past the end of a breakwater the line may have to as well
        const from = before !== undefined && !(points.length > 1 && this.#walled(this.#router.placeOf(before), points[1]!)) ? 1 : 0
        const to = after !== undefined && !(points.length > 1 && this.#walled(points.at(-2)!, this.#router.placeOf(after))) ? -1 : undefined
        points = points.slice(from, to)
      }
      for (const p of points) if (p[0] !== line.at(-1)?.[0] || p[1] !== line.at(-1)?.[1]) line.push(p)
    })
    return line
  }

  /** Whether a leg crosses a breakwater. */
  #walled(a: [number, number], b: [number, number]): boolean {
    const { grid, walls } = this.#router
    if (!walls.count) return false
    const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
    return walls.crossed(p.x, p.y, q.x, q.y)
  }

  /** A piece on the grid as a line. */
  overWater(piece: Piece, costs: Costs): [number, number][] {
    return this.#straighter(this.#lineOf(piece, costs), costs)
  }

  /**
   * A path as a line: midway between the marks in a channel, straightened elsewhere; piece by piece, so that where it goes
   * in and out between marks stays a place to turn.
   */
  #lineOf(found: { path: number[]; costs: number[] }, costs: Costs): [number, number][] {
    const { channel, marked, grid } = this.#router
    const { path } = found
    const line: [number, number][] = []
    const add = (points: [number, number][]) => {
      for (const p of points) if (p[0] !== line.at(-1)?.[0] || p[1] !== line.at(-1)?.[1]) line.push(p)
    }
    for (let a = 0; a < path.length; ) {
      const inside = channel[path[a]!]
      let b = a
      while (b + 1 < path.length && channel[path[b + 1]!] === inside) b++
      if (inside && path.length > 1) {
        // the ends asked for stay
        if (a === 0) add([this.#places(path)[0]!])
        const visited: { channel: number; from: number; to: number }[] = []
        for (let i = a; i <= b; i++) {
          const at = this.#onChannel(grid.placeOf(path[i]!))
          const last = visited.at(-1)
          if (last?.channel === at.channel) last.to = at.along
          else visited.push({ channel: at.channel, from: at.along, to: at.along })
        }
        for (const v of visited) {
          const { line: middle } = this.#obstacles.channels[v.channel]!
          const cut = part(middle, distances(middle), Math.min(v.from, v.to), Math.max(v.from, v.to))
          add(v.from <= v.to ? cut : cut.reverse())
        }
        if (b === path.length - 1) add([this.#places(path).at(-1)!])
      } else {
        const cells: number[] = []
        for (let i = a; i <= b; ) {
          let j = i
          while (j < b && marked[path[j + 1]!] === marked[path[i]!]) j++
          cells.push(...this.#router.straighten({ path: path.slice(i, j + 1), costs: found.costs.slice(i, j + 1) }, costs))
          i = j + 1
        }
        const whole = this.#places([path[0]!, ...cells, path.at(-1)!]).slice(1, -1)
        if (a === 0) whole[0] = this.#places(path)[0]!
        if (b === path.length - 1) whole[whole.length - 1] = this.#places(path).at(-1)!
        add(whole)
      }
      a = b + 1
    }
    return line
  }

  /** The search goes in sixteen directions, which leaves corners in open water; `#natural` until it finds no shorter way (owner, 2026-12-24: Split to Vis). */
  #straighter(line: [number, number][], costs: Costs): [number, number][] {
    let best = this.#natural(line, costs)
    if (best.cost >= AS_FOUND) {
      // an entrance hardly wider than a cell (Hohe Düne, 2026-12-25): places to turn beside its marks only lead back and forth
      const plain = this.#natural(line, costs, false)
      if (plain.cost < best.cost) best = plain
    }
    for (let k = 1; k < MOST_ROUNDS; k++) {
      const next = this.#natural(best.line, costs, best.cost < AS_FOUND)
      if (best.cost - next.cost < CORNER_M / 2 / this.#router.grid.cellM) break
      best = next
    }
    return best.line
  }

  /**
   * The same way with as few corners as it needs. The marks say where the boat may go, not that it must keep to the middle
   * (owner, 2026-12-24): the line enters and leaves a channel wherever the water beside it allows, and cuts its bends.
   */
  #natural(line: [number, number][], costs: Costs, besideMarks = true): Straight {
    this.#clear = this.#foreignMarks()
    const points = this.#placesToTurn(line, costs, besideMarks)
    /** In cells. */
    const corner = CORNER_M / this.#router.grid.cellM
    // water of doubtful or unknown depth (cells), up to each point: no shortcut goes through more of it
    const legsCost = points.map((b, k) => (k ? this.#legCost(points[k - 1]!, b, costs, Infinity) : null))
    const doubtful = [0]
    for (const c of legsCost.slice(1)) doubtful.push(doubtful.at(-1)! + (c?.doubtful ?? 0))
    /** A corner there, inside a traffic separation scheme dearer: it is crossed in one go. */
    const turn = points.map((p) => corner + (this.#router.schemes?.inside(p) ? SCHEME.turn / this.#router.grid.cellM : 0))
    const best = [0, ...points.slice(1).map(() => Infinity)]
    const from = points.map((_, k) => k - 1)
    for (let b = 1; b < points.length; b++) {
      for (let a = b - 1; a >= 0; a--) {
        const next = a === b - 1
        const leg = next ? legsCost[b]! : this.#legCost(points[a]!, points[b]!, costs, best[b]! - best[a]! - turn[b]!)
        const cost = leg && (next || leg.doubtful <= (doubtful[b]! - doubtful[a]!) * 1.01) ? leg.cost : null
        // from one point to the next always goes, as the search found it
        const total = best[a]! + (cost ?? (next ? AS_FOUND : Infinity)) + turn[b]!
        if (total < best[b]!) [best[b], from[b]] = [total, a]
      }
    }
    const out: [number, number][] = []
    for (let k = points.length - 1; k >= 0; k = from[k]!) out.push(points[k]!)
    return { line: out.reverse(), cost: best.at(-1)! }
  }

  /** Piles, buoys for pleasure craft, cardinal marks, and red and green ones that are not a channel's own: a channel that is followed keeps clear of those. */
  #foreignMarks(): [number, number][] {
    const { channels, laterals, cardinals, piles, sport } = this.#obstacles
    const own = new Set(channels.flatMap((c) => c.marks.map((m) => m.place.map((v) => v.toFixed(5)).join())))
    const foreign = [...laterals].filter(([key]) => !own.has(key)).map(([, l]) => l.place)
    return [...piles.values(), ...[...sport.values()].map((s) => s.place), ...[...cardinals.values()].map((c) => c.place), ...foreign]
  }

  /** A line's points and the places between them where it may turn (`TURNS`), also right `besideMarks` it comes too close to. */
  #placesToTurn(line: [number, number][], costs: Costs, besideMarks: boolean): [number, number][] {
    const points: [number, number][] = [line[0]!]
    const seldom = Math.max(1, Math.round(distances(line).at(-1)! / TURNS.along / TURNS.every))
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [line[k - 1]!, line[k]!]
      const parts = Math.ceil(distances([a, b])[1]! / TURNS.every)
      for (let i = 1; i < parts; i++) {
        const p: [number, number] = [a[0] + ((b[0] - a[0]) * i) / parts, a[1] + ((b[1] - a[1]) * i) / parts]
        if (i % seldom === 0 || Math.min(i, parts - i) * TURNS.every <= TURNS.corner) points.push(p)
      }
      points.push(b)
    }
    if (!besideMarks) return points
    // where it comes too close to a mark, a place to turn a little further out: on the same side of a cardinal mark,
    // on the channel's side of a red or green one, or one for pleasure craft
    const [latM, lonM] = perDegree(line[0]![1])
    const laterals = [...this.#obstacles.laterals.values()]
    const cardinals = new Set([...this.#obstacles.cardinals.values()].map((c) => c.place))
    const across = new Map(laterals.map((l) => [l.place, oppositeOf(l, laterals)?.place] as const))
    for (const s of this.#obstacles.sport.values()) across.set(s.place, oppositeOf(s, laterals, SPORT.across)?.place)
    for (const place of this.#clear) {
      let near = { k: 0, off: CARDINAL_ROUND.channel * 1.5, t: 0 }
      for (let k = 1; k < points.length; k++) {
        const { t, off } = nearestOn(points[k - 1]!, points[k]!, place)
        if (off < near.off) near = { k, off, t }
      }
      if (!near.k) continue
      const [a, b] = [points[near.k - 1]!, points[near.k]!]
      const to = across.get(place) ?? (near.off < 1 ? null : [a[0] + (b[0] - a[0]) * near.t, a[1] + (b[1] - a[1]) * near.t])
      if (!to) continue
      const f = (CARDINAL_ROUND.channel * 1.5) / Math.hypot((to[0]! - place[0]) * lonM, (to[1]! - place[1]) * latM)
      // a red or green mark on its other side where this one is closed (Helgoland: a prohibited area right beside the buoy);
      // not at all where a rock is as near: the search would never get clear of it
      for (const side of cardinals.has(place) ? [f] : [f, -f]) {
        const turn: [number, number] = [place[0] + (to[0]! - place[0]) * side, place[1] + (to[1]! - place[1]) * side]
        if (this.#walled(a, turn) || this.#walled(turn, b)) continue
        if (enters(this.#router.grid, [a, turn, b], (i) => !!this.#router.blocked[i] && !this.#router.channel[i])) continue
        points.splice(near.k, 0, turn)
        break
      }
    }
    // and one with room beside each cardinal mark: with places on the line alone, a single corner cuts past it (Les Minquiers, 95 m)
    for (const place of cardinals) {
      let near = { k: 0, off: ROOM_M.cardinal * TURNS.room, t: 0 }
      for (let k = 1; k < points.length; k++) {
        const { t, off } = nearestOn(points[k - 1]!, points[k]!, place)
        if (off < near.off) near = { k, off, t }
      }
      if (!near.k || near.off < 1) continue
      const [a, b] = [points[near.k - 1]!, points[near.k]!]
      const f = (ROOM_M.cardinal * TURNS.room) / near.off
      const turn: [number, number] = [place[0] + (a[0] + (b[0] - a[0]) * near.t - place[0]) * f, place[1] + (a[1] + (b[1] - a[1]) * near.t - place[1]) * f]
      if (this.#legCost(a, turn, costs, Infinity) && this.#legCost(turn, b, costs, Infinity)) points.splice(near.k, 0, turn)
    }
    return points
  }

  /** What a straight line costs, and how much of it is doubtful (in cells); null: more than `most`, closed, or too near a channel's marks. */
  #legCost(a: [number, number], b: [number, number], costs: Costs, most: number): { cost: number; doubtful: number } | null {
    const router = this.#router
    const between = this.#between()
    const { length, parts, cellAt } = legOver(router.grid, a, b)
    if (length * LEAST_COST > most) return null
    const [west, east] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]]
    const [south, north] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]]
    // most are closed or too dear, which a few places along them tell, were the rest as cheap as can be
    if (parts > 2 * GLANCE) {
      let least = length * LEAST_COST
      for (let k = GLANCE >> 1; k <= parts; k += GLANCE) {
        const c = router.costThen(cellAt(k), costs)
        if (!c) return null
        least += ((c - LEAST_COST) * length) / (parts + 1)
      }
      if (least * (1 - 1e-9) > most) return null
    }
    /** The channels this line may lie in, looked for once needed. */
    let here: Leg[] | null = null
    const [p, q] = [router.grid.positionOf(...a), router.grid.positionOf(...b)]
    let sum = 0
    let doubtful = 0
    for (let k = 0; k <= parts; k++) {
      const i = cellAt(k)
      const c = router.costThen(i, costs)
      if (!c) return null
      sum += ((c + router.courseCost(i, q.x - p.x, q.y - p.y)) * length) / (parts + 1)
      // even if the rest cost as little as any water
      if (sum + ((parts - k) * length * LEAST_COST) / (parts + 1) > most) return null
      if (!router.needsChannel(i)) continue
      if (!router.channel[i]) {
        doubtful += length / (parts + 1)
        continue
      }
      // open only between the marks
      const at = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]
      here ??= between.meeting(west, south, east, north)
      if (!here.some((leg) => leg.within(at))) return null
    }
    // a quarter less than asked for: as the line midway is allowed
    const [latM, lonM] = perDegree(a[1])
    /** Closer to the leg than so many metres; most marks are far from it, which a look at its box tells. */
    const within = (p: number[], metres: number) => {
      const [dx, dy] = [(metres * 1.1) / lonM, (metres * 1.1) / latM]
      return p[0]! > west - dx && p[0]! < east + dx && p[1]! > south - dy && p[1]! < north + dy && nearestOn(a, b, p).off < metres
    }
    for (const m of between.marks) if (within(m.place, m.clear)) return null
    for (const place of this.#clear) if (within(place, CARDINAL_ROUND.channel)) return null
    if (this.#walled(a, b)) return null
    return { cost: sum, doubtful }
  }

  /** A line without the points it does not need: along canals see `STRAIGHT_M`, elsewhere those in a row. */
  needed(line: [number, number][], onNet: number[][]): [number, number][] {
    const key = (p: number[]) => p.join()
    const canal = new Set(onNet.flatMap((points) => points.map((i) => key(this.#router.placeOf(i)))))
    const along = line.map((p) => canal.has(key(p)))
    // each lock and bridge with the leg it is on
    const passages = onNet.flatMap((points) => this.#canals!.passagesOn(points)).map((place) => {
      let near = { k: 0, off: Infinity }
      for (let k = 1; k < line.length; k++) {
        const { off } = nearestOn(line[k - 1]!, line[k]!, place)
        if (off < near.off) near = { k, off }
      }
      return { place, ...near }
    })
    const onLand = landIn(this.#obstacles.read)
    const straight = (from: number, to: number, off: number) => {
      if (off > STRAIGHT_M) return false
      const [a, b] = [line[from]!, line[to]!]
      if (passages.some((p) => p.k > from && p.k <= to && nearestOn(a, b, p.place).off > p.off + CANAL_LINE_M)) return false
      const [latM, lonM] = perDegree(a[1])
      const [dx, dy] = [(b[0] - a[0]) * lonM, (b[1] - a[1]) * latM]
      const length = Math.hypot(dx, dy)
      const parts = Math.max(1, Math.ceil(length / STRAIGHT_M))
      for (let k = 0; k <= parts; k++) {
        const p = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]
        for (const side of [0, STRAIGHT_M, -STRAIGHT_M]) if (onLand(p[0]! - (side * dy) / length / lonM, p[1]! + (side * dx) / length / latM) !== false) return false
      }
      return true
    }
    // each stretch along canals by itself, then all of it
    const out: [number, number][] = []
    for (let a = 0; a < line.length; a++) {
      let b = a
      while (along[a] && along[b + 1]) b++
      out.push(...(b > a ? simplify(line.slice(a, b + 1), CANAL_LINE_M, (from, to, off) => straight(a + from, a + to, off)) : [line[a]!]))
      a = b
    }
    return simplify(out, CANAL_LINE_M)
  }

  /** The channel nearest to a place, and how far along it that is (m). */
  #onChannel(place: number[]): { channel: number; along: number } {
    let best = { channel: 0, along: 0, off: Infinity }
    this.#obstacles.channels.forEach(({ line, half }, channel) => {
      const along = distances(line)
      half.forEach((_, k) => {
        const { t, off } = nearestOn(line[k]!, line[k + 1]!, place)
        if (off < best.off) best = { channel, along: along[k]! + t * (along[k + 1]! - along[k]!), off }
      })
    })
    return best
  }
}
