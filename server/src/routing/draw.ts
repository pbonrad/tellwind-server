import { distances, nearestOn, part, perDegree, simplify } from '../geo/line.ts'
import { oppositeOf, type Channel } from '../seamap/channels.ts'
import { landIn } from '../seamap/land.ts'
import type { Canals } from './canals.ts'
import type { Pair } from './sides.ts'
import type { Grid } from './grid.ts'
import type { Obstacles } from './obstacles.ts'
import type { Router } from './router.ts'
import { ASIDE, BEND, CANAL_LINE_M, CARDINAL_ROUND, CORNER_M, FAIRWAY_TURNS, LEAST_COST, MARK_ROW, MOST_ROUNDS, ROOM_M, SCHEME, SPORT, STRAIGHT_M, TURNS, THROUGH, type Costs } from './rules.ts'

/** One place in so many along a leg is looked at first. */
const GLANCE = 12
/** So many looks at a leg, three to a cell, lie within `Router.leastNear` of the one in their middle. */
const STRETCH = 24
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
  /** The two marks a line is being led between (`#byWayOf`): these it may come close to. */
  #pair: [number, number][] = []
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
    return this.#sparingBends(best.line, costs)
  }

  /**
   * In the middle of fairways, mapped or between buoys, with few turns (owner, 2026-12-28: a route is sailed both ways; Enkhuizen north of the locks had four corners where two do): the corners in one
   * move to its middle, and the fewest and cheapest are taken (`FAIRWAY_TURNS`). No leg runs further outside than the ones it takes the place of, so that no buoy is passed on the outside.
   */
  throughFairways(line: [number, number][], costs: Costs): [number, number][] {
    const { grid } = this.#router
    const { fairways } = this.#obstacles
    fairways.between(this.#obstacles.channels)
    const inside = (p: [number, number]) => {
      const { x, y } = grid.positionOf(...p)
      return fairways.offAt(x, y) !== null
    }
    // there the middle says where to go, not the shore or deeper water beside
    const inFairway = { ...costs, shore: 0, edge: 0, deeper: 0 }
    this.#router.keep(inFairway)
    this.#clear = this.#foreignMarks()
    let moved = false
    const out = [...line]
    // a leg that only the search found, as through a lock, stays as it is
    const sails = (k: number) => this.#legCost(out[k]!, out[k + 1]!, costs, Infinity) !== null
    for (let from = 1; from < out.length - 1; from++) {
      if (!inside(out[from]!) || !sails(from - 1) || !sails(from)) continue
      let to = from
      while (to + 1 < out.length - 1 && to - from < FAIRWAY_TURNS.most && inside(out[to + 1]!) && sails(to + 1)) to++
      const old = out.slice(from - 1, to + 2)
      // a long leg may turn on its way as well, where that brings it back to the middle
      const long = old.flatMap((p, k): [number, number][] => {
        const b = old[k + 1]
        const parts = b ? Math.min(FAIRWAY_TURNS.parts, Math.floor(distances([p, b])[1]! / FAIRWAY_TURNS.leg)) : 1
        return [p, ...Array.from({ length: Math.max(0, parts - 1) }, (_, i): [number, number] => [p[0] + ((b![0] - p[0]) * (i + 1)) / parts, p[1] + ((b![1] - p[1]) * (i + 1)) / parts]).filter(inside)]
      })
      const better = this.#fewestTurns(old, long, inFairway)
      if (better && distances(better).at(-1)! <= distances(old).at(-1)! + Math.max(MARK_ROW.longer, distances(old).at(-1)! * FAIRWAY_TURNS.longer)) {
        out.splice(from - 1, old.length, ...better)
        moved = true
      }
      from += (better ?? old).length - 2
    }
    return moved ? out : line
  }

  /** The same way between the ends of a line with its corners moved, or fewer of them; null: none is better. */
  #fewestTurns(old: [number, number][], line: [number, number][], costs: Costs): [number, number][] | null {
    const { grid } = this.#router
    const { fairways } = this.#obstacles
    const corner = CORNER_M / grid.cellM
    const last = line.length - 1
    const { cells } = FAIRWAY_TURNS
    // each corner with the places round it; the ends stay
    const places = line.map((p, k) => {
      if (k === 0 || k === last) return [p]
      const at = grid.positionOf(...p)
      // the one nearest to the middle of every few cells
      const near = new Map<number, { place: [number, number]; far: number; off: number }>()
      for (let y = -cells; y <= cells; y++) {
        for (let x = -cells; x <= cells; x++) {
          const middle = fairways.offAt(Math.floor(at.x) + x + 0.5, Math.floor(at.y) + y + 0.5)
          if (!middle) continue
          // of a mapped one the cells near its middle, between buoys the middle itself
          const place = grid.placeAt(middle.x, middle.y)
          const off = fairways.maps(grid.cellAt(...place)) ? middle.off : 0
          const block = Math.floor((y + cells) / FAIRWAY_TURNS.every) * 1000 + Math.floor((x + cells) / FAIRWAY_TURNS.every)
          if (off <= FAIRWAY_TURNS.middle && off < (near.get(block)?.off ?? Infinity)) near.set(block, { place, far: Math.hypot(x, y), off })
        }
      }
      return [p, ...[...near.values()].sort((a, b) => a.far - b.far).slice(0, old.includes(p) ? FAIRWAY_TURNS.places : FAIRWAY_TURNS.extra).map((n) => n.place)]
    })
    // a leg no more outside of it than the ones it takes the place of, and through no more doubtful water
    /** Asked for twice for each leg, one after the other. */
    let asked: { a: [number, number]; b: [number, number]; course: ReturnType<typeof fairways.course> } | null = null
    const course = (a: [number, number], b: [number, number]) => {
      if (asked?.a !== a || asked.b !== b) asked = { a, b, course: fairways.course([a, b]) }
      return asked.course
    }
    const left = [0]
    const doubtful = [0]
    for (const [k, b] of line.slice(1).entries()) doubtful.push(doubtful[k]! + (this.#legCost(line[k]!, b, costs, Infinity)?.doubtful ?? 0))
    line.slice(1).forEach((b, k) => left.push(left[k]! + fairways.course([line[k]!, b]).outside))
    const stays = (a: Step, at: [number, number], k: number) => course(a.at, at).outside <= left[k]! - left[a.k]! + 1
    interface Step { at: [number, number]; k: number; cost: number; from: Step | null }
    const steps: Step[] = [{ at: line[0]!, k: 0, cost: 0, from: null }]
    const edge = (a: [number, number], b: [number, number]) => (course(a, b).beside / grid.cellM) * FAIRWAY_TURNS.edge
    /** A sharp turn at `b` is dearer than a gentle one. */
    const turn = (a: [number, number] | undefined, b: [number, number], c: [number, number]) => {
      if (!a) return 0
      const [p, q, r] = [grid.positionOf(...a), grid.positionOf(...b), grid.positionOf(...c)]
      const by = Math.abs(Math.atan2(r.y - q.y, r.x - q.x) - Math.atan2(q.y - p.y, q.x - p.x))
      return corner * (Math.min(by, 2 * Math.PI - by) / (Math.PI / 2)) ** 2
    }
    const now = old.slice(1).reduce((sum, b, k) => sum + (this.#legCost(old[k]!, b, costs, Infinity)?.cost ?? Infinity) + edge(old[k]!, b) + turn(old[k - 1], old[k]!, b) + corner, 0)
    let best: Step | null = null
    for (let k = 1; k <= last; k++) {
      const next: Step[] = []
      for (const at of places[k]!) {
        let found: Step | null = null
        for (const s of steps) {
          const most: number = Math.min(found?.cost ?? Infinity, best?.cost ?? Infinity, now) - s.cost - corner - turn(s.from?.at, s.at, at)
          const leg: { cost: number; doubtful: number } | null = most > 0 ? this.#legCost(s.at, at, costs, most) : null
          if (!leg || leg.cost >= most || leg.doubtful > (doubtful[k]! - doubtful[s.k]!) * 1.01) continue
          const cost = leg.cost + edge(s.at, at)
          if (cost < most && stays(s, at, k)) found = { at, k, cost: s.cost + cost + corner + turn(s.from?.at, s.at, at), from: s }
        }
        if (found) next.push(found)
      }
      if (k === last) best = next[0] ?? null
      steps.push(...next)
    }
    if (!best || best.cost >= now - 0.01) return null
    const out: [number, number][] = []
    for (let s: Step | null = best; s; s = s.from) out.push(s.at)
    return out.reverse()
  }

  /**
   * Without the bends in open water that a straight leg spares (owner, 2026-12-28, the Markermeer before Enkhuizen): `#natural` turns only at places on
   * the line, this one also where the next leg, or the last one, would go on past its corner. Only bends well away from marks and fairways (`BEND`), whose lines are
   * right as they are, and where the way costs no more than a corner is worth.
   */
  #sparingBends(line: [number, number][], costs: Costs): [number, number][] {
    const { grid } = this.#router
    const { laterals, cardinals, fairways } = this.#obstacles
    const marks = [...laterals.values(), ...cardinals.values()].map((m) => m.place)
    const open = (p: [number, number]) => !fairways.maps(grid.cellAt(...p)) && marks.every((m) => distances([m, p])[1]! > BEND.marks)
    const cost = (points: [number, number][], by = costs) => points.slice(1).reduce((sum, b, k) => sum + (this.#legCost(points[k]!, b, by, Infinity)?.cost ?? Infinity), 0)
    /** So far past `b`, coming from `a`. */
    const past = (a: [number, number], b: [number, number]) => {
      const f = BEND.every / (distances([a, b])[1]! || Infinity)
      return Array.from({ length: BEND.far / BEND.every }, (_, i): [number, number] => [b[0] + (b[0] - a[0]) * f * (i + 1), b[1] + (b[1] - a[1]) * f * (i + 1)])
    }
    const out = [...line]
    for (let k = 1; k + 2 < out.length; k++) {
      const [a, b, c, d] = out.slice(k - 1, k + 3) as [[number, number], [number, number], [number, number], [number, number]]
      if (!open(b) && !open(c)) continue
      let best = { cost: cost([a, b, c, d]) + CORNER_M / grid.cellM, at: null as [number, number] | null }
      if (best.cost === Infinity) continue
      for (const at of [...(open(b) ? past(d, c) : []), ...(open(c) ? past(a, b) : [])]) {
        const other = cost([a, at, d])
        if (other < best.cost) best = { cost: other, at }
      }
      if (best.at) out.splice(k--, 2, best.at)
    }
    // a bend that saves next to nothing, as a little further along a ships' lane, is no reason for a point
    for (let k = 1; k + 1 < out.length; k++) {
      const [a, b, c] = out.slice(k - 1, k + 2) as [[number, number], [number, number], [number, number]]
      const now = open(b) ? cost([a, b, c]) : Infinity
      if (now < Infinity && cost([a, c]) <= now * BEND.spared + CORNER_M / grid.cellM) out.splice(k--, 1)
    }
    // one bend as far in as the way allows, like a string pulled tight round what it goes round (Trintelhaven, 2026-12-28): a little deeper water is no reason to turn later, but hardly dearer in all
    const plain = { ...costs, deeper: 0 }
    for (let k = 1; k + 1 < out.length; k++) {
      const [a, b, c] = out.slice(k - 1, k + 2) as [[number, number], [number, number], [number, number]]
      if (!open(b)) continue
      const most = cost([a, b, c]) * BEND.dearer
      let best = { cost: cost([a, b, c], plain) - CORNER_M / 2 / grid.cellM, at: null as [number, number] | null }
      if (best.cost === Infinity) continue
      const { inwards } = BEND
      for (let u = 0; u < inwards; u++) {
        for (let v = 0; u + v < inwards; v++) {
          const at: [number, number] = [b[0] + ((a[0] - b[0]) * u + (c[0] - b[0]) * v) / inwards, b[1] + ((a[1] - b[1]) * u + (c[1] - b[1]) * v) / inwards]
          const other = u + v ? cost([a, at, c], plain) : Infinity
          if (other < best.cost && cost([a, at, c]) <= most) best = { cost: other, at }
        }
      }
      if (best.at) out[k] = best.at
    }
    return out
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

  /** The ways to lead a line past the other side of a mark it passes just behind (`ASIDE`), the cheapest first; `away`: to the side it passes now. */
  besideMark(line: [number, number][], { place, away }: { place: [number, number]; away: [number, number] }, costs: Costs): [number, number][][] {
    const laterals = [...this.#obstacles.laterals.values()]
    const mark = laterals.find((l) => l.place === place)
    const other = mark && oppositeOf(mark, laterals)
    const [latM, lonM] = perDegree(place[1])
    const across = other ? [[(place[0] + other.place[0]) / 2, (place[1] + other.place[1]) / 2] as [number, number]] : []
    const turns = [...across, ...ASIDE.room.map((m): [number, number] => [place[0] - (away[0] * m) / lonM, place[1] - (away[1] * m) / latM])]
    return this.#byWayOf(line, place, turns, other ? [place, other.place] : [], costs)
  }

  /** The ways to lead a line through the middle of a pair of marks it passes beside, the cheapest first; `round`: also round what lies between. */
  throughPair(line: [number, number][], { marks, middle }: Pair, costs: Costs, round: boolean): [number, number][][] {
    return this.#byWayOf(line, middle, [middle], marks.map((m) => m.place), costs, THROUGH.from, round)
  }

  /**
   * A line with one of these `turns` where it passes a `place`, in place of up to `ASIDE.points` corners before and after; it leaves the line at one of its corners, or `from` so many metres before the place, and comes back likewise
   * (between two far corners in a narrow fairway the straight way would lead over the shallows beside it).
   */
  #byWayOf(line: [number, number][], place: [number, number], turns: [number, number][], pair: [number, number][], costs: Costs, from: readonly number[] = [], round = false): [number, number][][] {
    this.#router.keep(costs)
    // between the two of a gate its middle is as good as it gets, however narrow; also of those the line goes through already
    this.#pair = [...pair, ...this.#pairsOn(line)]
    this.#clear = this.#foreignMarks().filter((p) => !this.#pair.includes(p))
    const along = distances(line)
    const { k, at } = line.slice(1).reduce((best, b, i) => {
      const { off, t } = nearestOn(line[i]!, b, place)
      return off < best.off ? { k: i, off, at: along[i]! + t * (along[i + 1]! - along[i]!) } : best
    }, { k: 0, off: Infinity, at: 0 })
    const [first, last] = [Math.max(0, k - ASIDE.points), Math.min(line.length - 1, k + 1 + ASIDE.points)]
    const on = (m: number) => part(line, along, m, m)[0]! as [number, number]
    const corners = (a: number, b: number) => line.slice(a, b + 1).map((_, i) => ({ place: line[a + i]!, at: along[a + i]!, corner: true }))
    const places = (side: 1 | -1) => from.map((m) => at + side * m).filter((m) => m > along[first]! && m < along[last]!).map((m) => ({ place: on(m), at: m, corner: false }))
    const around = (side: 1 | -1) => (round ? THROUGH.around : []).map((m) => at + side * m).filter((m) => m > 0 && m < along.at(-1)!).map((m) => ({ place: on(m), at: m, corner: false }))
    const ways = turns.flatMap((turn) => {
      const legs = (ends: ReturnType<typeof corners>, leg: (p: [number, number]) => { cost: number } | null) => ends.flatMap((e) => {
        const found = leg(e.place)
        return found ? [{ ...e, cost: found.cost }] : []
      })
      let before: (ReturnType<typeof legs>[number] & { by?: [number, number][] })[] = legs([...corners(first, k), ...places(-1)], (p) => this.#legCost(p, turn, costs, Infinity))
      if (round) before = [...before, ...this.#roundabout(around(-1), turn, costs)]
      let after: typeof before = before.length ? legs([...corners(k + 1, last), ...places(1)], (p) => this.#legCost(turn, p, costs, Infinity)) : []
      if (round && before.length) after = [...after, ...this.#roundabout(around(1), turn, costs).map((w) => ({ ...w, by: w.by.toReversed() }))]
      return before.flatMap((a) => after.map((b) => {
        const [head, tail] = [line.filter((_, i) => along[i]! < a.at), line.filter((_, i) => along[i]! > b.at)]
        // what it leaves out on either side is counted as it was, or the longest way round would be the cheapest
        const rest = a.at - Math.min(a.at, along[first]!) + Math.max(b.at, along[last]!) - b.at
        const turned = head.length + tail.length + (a.corner ? 0 : 1) + (b.corner ? 0 : 1)
        return { line: [...head, a.place, ...(a.by ?? []), turn, ...(b.by ?? []), b.place, ...tail], cost: a.cost + b.cost + (rest + turned * CORNER_M) / this.#router.grid.cellM }
      }))
    })
    this.#pair = []
    return ways.sort((a, b) => a.cost - b.cost).map((w) => w.line)
  }

  /** Whether a straight line may be sailed between two places near a line drawn before: over water, or along a canal clear of its banks. */
  passes(a: [number, number], b: [number, number], line: [number, number][], costs: Costs): boolean {
    this.#router.keep(costs)
    this.#pair = this.#pairsOn(line)
    this.#clear = this.#foreignMarks().filter((p) => !this.#pair.includes(p))
    const leg = this.#legCost(a, b, costs, Infinity)
    this.#pair = []
    // a cell of water can hold a spit narrower than itself
    return (leg !== null && this.#offLand(a, b, [0], false)) || this.#offLand(a, b)
  }

  /** Water on the map all along a straight line, `STRAIGHT_M` to both `sides` as well; `unknown`: where the map says nothing counts as land. */
  #offLand(a: [number, number], b: [number, number], sides = [0, STRAIGHT_M, -STRAIGHT_M], unknown = true): boolean {
    const onLand = landIn(this.#obstacles.read)
    const [latM, lonM] = perDegree(a[1])
    const [dx, dy] = [(b[0] - a[0]) * lonM, (b[1] - a[1]) * latM]
    const length = Math.hypot(dx, dy)
    const parts = Math.max(1, Math.ceil(length / STRAIGHT_M))
    for (let k = 0; k <= parts; k++) {
      const p = [a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]
      for (const side of sides) if (onLand(p[0]! - (side * dy) / (length || 1) / lonM, p[1]! + (side * dx) / (length || 1) / latM) ?? unknown) return false
    }
    return !this.#walled(a, b)
  }

  /** The marks of the pairs a line turns right between. */
  #pairsOn(line: [number, number][]): [number, number][] {
    const marks = [...this.#obstacles.laterals.values()]
    return marks.flatMap((m) => {
      const near = line.some((p) => Math.abs(p[1] - m.place[1]) < 0.002 && distances([p, m.place])[1]! <= THROUGH.width / 2)
      const other = near && oppositeOf(m, marks, THROUGH.width)
      if (!other) return []
      const middle: [number, number] = [(m.place[0] + other.place[0]) / 2, (m.place[1] + other.place[1]) / 2]
      return line.some((p) => distances([p, middle])[1]! < 1) ? [m.place, other.place] : []
    })
  }

  /** From places on a line to a `turn` no straight way leads to: round what lies between, as the search finds it; `by`: the corners between the two. */
  #roundabout(places: { place: [number, number]; at: number; corner: boolean }[], turn: [number, number], costs: Costs): { place: [number, number]; at: number; corner: boolean; cost: number; by: [number, number][] }[] {
    const { grid } = this.#router
    return places.flatMap((p) => {
      const [from, to] = [grid.cellAt(...p.place), grid.cellAt(...turn)]
      const found = from >= 0 && to >= 0 && from !== to ? this.#router.search(from, to, costs) : null
      if (!found || found.path.some((i) => i >= this.#router.cells)) return []
      // which sets what to keep clear of for itself
      const clear = this.#clear
      const by = this.overWater({ onNet: false, ...found }, costs).slice(1, -1)
      this.#clear = clear
      this.#router.keep(costs)
      // its last corners are cells right beside the turn
      while (by.length && this.#legCost(by.at(-2) ?? p.place, turn, costs, Infinity)) by.pop()
      let cost = 0
      const line = [p.place, ...by, turn]
      for (let i = 1; i < line.length; i++) {
        const leg = this.#legCost(line[i - 1]!, line[i]!, costs, Infinity)
        if (!leg) return []
        cost += leg.cost + CORNER_M / grid.cellM
      }
      return [{ ...p, cost, by }]
    })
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
    const { grid, channel } = router
    const { width } = grid
    const p = grid.positionOf(a[0], a[1])
    const q = grid.positionOf(b[0], b[1])
    const dx = q.x - p.x
    const dy = q.y - p.y
    // as `legOver`: asked millions of times
    const length = Math.hypot(dx, dy)
    const parts = Math.max(1, Math.ceil(length * 3))
    if (length * LEAST_COST > most) return null
    const [west, east] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]]
    const [south, north] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]]
    // known already for nearly all
    const known = router.knownBy(costs)
    const costAt = (i: number) => {
      const c = known === null ? -1 : known[i]!
      return c < 0 ? router.costThen(i, costs) : c
    }
    // most are closed or too dear, which a few places along them tell, were the rest as cheap as can be
    if (parts > 2 * GLANCE) {
      let least = length * LEAST_COST
      for (let k = GLANCE >> 1; k <= parts; k += GLANCE) {
        const c = costAt(Math.floor(p.y + (dy * k) / parts) * width + Math.floor(p.x + (dx * k) / parts))
        if (!c) return null
        least += ((c - LEAST_COST) * length) / (parts + 1)
      }
      if (least * (1 - 1e-9) > most) return null
    }
    // else most are dearer in the end, which the cheapest water near every few cells of them tells
    if (most < Infinity && parts > 2 * STRETCH && known !== null) {
      const each = length / (parts + 1)
      let least = 0
      for (let k = 0; k <= parts; k += STRETCH) {
        const middle = Math.min(parts, k + STRETCH / 2)
        least += router.leastNear(p.x + (dx * middle) / parts, p.y + (dy * middle) / parts) * Math.min(STRETCH, parts + 1 - k) * each
        if ((least + Math.max(0, parts + 1 - k - STRETCH) * each * LEAST_COST) * (1 - 1e-9) > most) return null
      }
    }
    /** The channels this line may lie in, looked for once needed. */
    let here: Leg[] | null = null
    let sum = 0
    let doubtful = 0
    for (let k = 0; k <= parts; k++) {
      const i = Math.floor(p.y + (dy * k) / parts) * width + Math.floor(p.x + (dx * k) / parts)
      const c = costAt(i)
      if (!c) return null
      sum += ((c + router.courseCost(i, dx, dy)) * length) / (parts + 1)
      // even if the rest cost as little as any water
      if (sum + ((parts - k) * length * LEAST_COST) / (parts + 1) > most) return null
      if (!router.needsChannel(i)) continue
      if (!channel[i]) {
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
    for (const m of between.marks) if (within(m.place, m.clear) && !this.#pair.some((p) => distances([p, m.place])[1]! < 1)) return null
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
    const few = simplify(out, CANAL_LINE_M)
    // not past a berth on the net to its next point and back (Esbjerg's marina, owner, 2027-01-01)
    return few.filter((p, k) => !(k > 0 && k < few.length - 1 && canal.has(key(p)) && nearestOn(few[k - 1]!, p, few[k + 1]!).off < CANAL_LINE_M))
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
