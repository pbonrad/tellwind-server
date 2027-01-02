import { distances, nearestOn, part } from '../geo/line.ts'
import { safeWaterIn, type Lateral } from '../seamap/channels.ts'
import { landIn } from '../seamap/land.ts'
import { ontoRoads } from './network.ts'
import type { Avoid, Obstacles } from './obstacles.ts'
import { kinks, together, turning, type SuggestedRoute } from './route.ts'
import { ASIDE, BAR, KEPT_IN_M, KINK, LEFT, MARK_ROW, MARK_SIDE, NETWORK, OVER_BAR, SAFE_WATER, SCHEME, THROUGH, TILE_BUFFER_M, TO_THE_END, type Costs, type Last } from './rules.ts'
import type { Search } from './search.ts'
import { againstOthers, againstSeries, pairsBeside, passedBehind, type Behind } from './sides.ts'

/**
 * What is put right on a route once it is found, one step after the other (`STEPS`): each looks for one fault, searches again with more to keep off (`Avoid`, obstacles.ts), and takes the line found instead
 * where it is better and nothing else gets worse (`#better`). What it had to keep off for that stays for the steps after it, else it is forgotten (`#trial`).
 * A new step: its name in `STEPS` and `HELD`, a method that says what it keeps off and how much longer the way may get.
 */
export const STEPS = ['clearOfBars', 'unwoven', 'roundRows', 'unwoven', 'staying', 'rightSide', 'tidied', 'toTheEnd', 'pastSafeWater', 'beside', 'throughPairs', 'straighter', 'ontoNetwork'] as const

/** What a line taken instead of another may not do worse than that one, besides what is never given up (`Search.noWorse`). */
interface Held {
  /** Rows of marks it weaves through, those with at least so many pairs; null: not asked. */
  weaves: number | null
  /** Long rows of marks it crosses. */
  rows: boolean
  /** Rows gone round once. */
  again: boolean
  /** So many degrees more of turning, all corners together. */
  turn: number
  /** Single marks it passes behind. */
  behind: boolean
}
const NONE: Held = { weaves: null, rows: false, again: false, turn: Infinity, behind: false }
/**
 * Each step's, side by side. Where they differ it has grown so, with the routes each was made for: a step may undo what one before it put right, where that is not held here.
 * What a step is for it asks itself: fewer rows woven through (`unwoven`), fewer marks passed behind (`rightSide`).
 */
const HELD = {
  roundSchemes: NONE,
  clearOfBars: NONE,
  unwoven: { ...NONE, rows: true },
  roundRows: { ...NONE, weaves: MARK_ROW.least, rows: true },
  staying: { ...NONE, weaves: 1, again: true, turn: LEFT.turn },
  rightSide: { ...NONE, weaves: 1, rows: true, turn: MARK_SIDE.turn },
  tidied: { ...NONE, weaves: 1, again: true, behind: true },
  toTheEnd: { ...NONE, behind: true },
  pastSafeWater: { ...NONE, behind: true },
  beside: { ...NONE, weaves: 1, rows: true, turn: ASIDE.turn },
  straighter: { weaves: 1, rows: true, again: true, turn: 0, behind: true },
  throughPairs: { ...NONE, rows: true, turn: THROUGH.turn, behind: true },
} satisfies Record<Exclude<(typeof STEPS)[number], 'ontoNetwork'> | 'roundSchemes', Held>

/** Whether a place lies within a ring, given without its first point again at the end. */
const within = ([x, y]: [number, number], ring: [number, number][]): boolean =>
  ring.filter(([ax, ay], k) => {
    const [bx, by] = ring[(k + 1) % ring.length]!
    return ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)
  }).length % 2 === 1

/** The steps for a route between two `ends`, by what it costs and what is given up for it. */
export class Steps {
  readonly #search: Search
  readonly #obstacles: Obstacles
  readonly #ends: [number, number]
  readonly #costs: Costs
  readonly #last: Last

  constructor(search: Search, ends: [number, number], costs: Costs, last: Last) {
    this.#search = search
    this.#obstacles = search.obstacles
    this.#ends = ends
    this.#costs = costs
    this.#last = last
  }

  /** All of them (`STEPS`). `sofar`: told each line a step has taken. */
  async run(found: SuggestedRoute, sofar?: (line: [number, number][]) => void): Promise<SuggestedRoute> {
    let best = found
    for (const step of STEPS) {
      const next = await this[step](best)
      if (next !== best) sofar?.(next.line)
      best = next
    }
    return best
  }

  /** The recommended way, with all there is to keep off now. */
  #again(ends = this.#ends): Promise<SuggestedRoute | null> {
    return this.#search.route('recommended', ends, this.#costs, this.#last)
  }

  /** From now on this is kept off as well. */
  #avoid(more: Partial<Avoid>): void {
    this.#obstacles.avoid = { ...this.#obstacles.avoid, ...more }
  }

  /** What is kept off during a trial stays so only where it finds a route to take. */
  async #trial<T>(search: () => Promise<T | null>): Promise<T | null> {
    const known = this.#obstacles.avoid
    const taken = await search()
    if (!taken) this.#obstacles.avoid = known
    return taken
  }

  /** The usual trial: one search more, its route taken where `fine`. */
  #tried(more: Partial<Avoid>, fine: (other: SuggestedRoute) => boolean): Promise<SuggestedRoute | null> {
    return this.#trial(async () => {
      this.#avoid(more)
      const other = await this.#again()
      return other && fine(other) ? other : null
    })
  }

  /** Whether a route may be taken instead of another one: at most `most` long (m), nothing given up for it, it does what the step is for (`aim`), and none of what the step holds gets worse. */
  #better(other: SuggestedRoute, than: SuggestedRoute, held: Held, most: number, aim: () => boolean): boolean {
    const [is, was] = [other.line, than.line]
    return this.#search.noWorse(other, than) && other.length <= most && aim()
      // no step takes a line out of a fairway it follows (owner, 2027-01-02)
      && this.#obstacles.inFairwaysM(is) >= this.#obstacles.inFairwaysM(was) - KEPT_IN_M
      && (held.weaves === null || this.#weaves(is, held.weaves) <= this.#weaves(was, held.weaves))
      && (!held.rows || this.#longRows(is).length <= this.#longRows(was).length)
      && (!held.again || this.#acrossAgain(is) <= this.#acrossAgain(was))
      && (held.turn === Infinity || turning(is) <= turning(was) + held.turn)
      && (!held.behind || this.#behind(is).length <= this.#behind(was).length)
  }

  /** The same route round the traffic separation schemes it crosses, each where that is hardly longer (`SCHEME`); those stay closed. */
  async roundSchemes(found: SuggestedRoute): Promise<SuggestedRoute> {
    const most = found.length + Math.min(found.length * SCHEME.share, SCHEME.longer)
    let best = found
    for (const scheme of this.#search.router.schemes?.crossedBy(found.line) ?? []) {
      best = (await this.#tried({ schemes: [...this.#obstacles.avoid.schemes, scheme] }, (other) => this.#better(other, found, HELD.roundSchemes, most, () => true))) ?? best
    }
    return best
  }

  /** The same route out by the buoyed channel rather than over the bar beside it (`BAR`), or by deep water without buoys where that is hardly longer; the dearer the bar, the further round. */
  async clearOfBars(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { bars } = this.#obstacles
    const was = bars.along(found.line)
    if (was.bar < BAR.least) return found
    for (const overBar of OVER_BAR) {
      // the steps after this one keep off it as well
      const other = await this.#tried({ overBar }, (other) => this.#better(other, found, HELD.clearOfBars, found.length + BAR.longer, () => {
        const is = bars.along(other.line)
        return is.bar <= was.bar * BAR.share && (is.marked >= was.marked + BAR.marked || (other.length - found.length <= (was.bar - is.bar) * BAR.clear && this.#weaves(other.line, 1) <= this.#weaves(found.line, 1)))
      }))
      if (other) return this.#toTheLast(other)
    }
    return found
  }

  /** Whether a route leads over the bar the other one was searched again for. */
  overBarAgain(route: SuggestedRoute, best: SuggestedRoute): boolean {
    const { avoid, bars } = this.#obstacles
    return avoid.overBar !== null && bars.along(route.line).bar > bars.along(best.line).bar + BAR.least
  }

  /** The same route past the last buoys of the channel it goes out by, not between two of a row before (`Bars.left`). */
  async #toTheLast(found: SuggestedRoute): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    // more marks are known with each line
    const rows = () => obstacles.bars.rows([...obstacles.laterals.values()])
    const left = (line: [number, number][]) => obstacles.bars.left(line, rows())
    const { bar } = obstacles.bars.along(found.line)
    let best = { route: found, left: left(found.line).length, avoid: obstacles.avoid }
    let now = found
    for (let k = 0; k < BAR.looks; k++) {
      // the whole row, or it only slips out by the gap beside
      const row = new Set(left(now.line).flat())
      const all = rows()
      for (const m of row) for (const [a, b] of all) if (a === m || b === m) row.add(a).add(b)
      const { round } = obstacles.avoid
      const pairs = all.filter(([a, b]) => row.has(a) && row.has(b) && !round.some(([c, d]) => a === c && b === d))
      if (!pairs.length) break
      this.#avoid({ round: [...round, ...pairs] })
      const other = await this.#again()
      if (!other || other.length > found.length + BAR.last) break
      now = other
      const still = left(other.line).length
      if (still < best.left && this.#better(other, found, HELD.clearOfBars, Infinity, () => obstacles.bars.along(other.line).bar <= bar + BAR.least)) best = { route: other, left: still, avoid: obstacles.avoid }
    }
    // the searches after the one taken found nothing more
    obstacles.avoid = best.avoid
    return best.route
  }

  /** The same route on one side of a row of marks it weaves through (`MARK_ROW`), where there is such a way. */
  async unwoven(found: SuggestedRoute): Promise<SuggestedRoute> {
    let best = found
    // another row may lie beside the new line
    for (let k = 0; k < 3; k++) {
      const than = best
      const { woven } = this.#obstacles.avoid
      const rows = this.#obstacles.wovenBy(than.line, woven)
      if (!rows.length) break
      const other = await this.#tried({ woven: [...woven, ...rows] }, (other) => this.#better(other, than, HELD.unwoven, found.length + MARK_ROW.longer, () => this.#weaves(other.line) < this.#weaves(than.line)))
      if (!other) break
      best = other
    }
    return best
  }

  /** The same route round the rows of marks it crosses, each once, where there is a way hardly longer: what they stand round is not cut across (the Vrouwezand before Stavoren, 2026-12-28). */
  async roundRows(found: SuggestedRoute): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    const most = found.length + Math.min(MARK_ROW.most, Math.max(MARK_ROW.longer, found.length * MARK_ROW.round))
    const tried = new Set<string>()
    const key = (m: { place: [number, number] }) => m.place.join()
    const more = (pairs: [Lateral, Lateral][]) => this.#avoid({ round: [...obstacles.avoid.round, ...pairs] })
    let best = found
    for (let n = 0; n < MARK_ROW.rows; n++) {
      const than = best
      const row = this.#longRows(than.line).filter((pairs) => !pairs.some(([a]) => tried.has(key(a)))).sort((a, b) => b.length - a.length)[0]
      if (!row) break
      const taken = await this.#trial(async () => {
        let pairs = row
        // more of the row is known with each line
        for (let k = 0; k < MARK_ROW.looks; k++) {
          for (const p of pairs) for (const m of p) tried.add(key(m))
          more(pairs)
          const other = await this.#again()
          if (!other || other.length > most) return null
          const on = obstacles.rowsAcross(other.line).find((r) => r.some(([a, b]) => tried.has(key(a)) || tried.has(key(b))) && r.some(([a]) => !tried.has(key(a))))
          if (!on) return this.#better(other, than, HELD.roundRows, most, () => this.#search.tight(other.line) <= this.#search.tight(than.line) + 1 && !obstacles.rowsAcross(other.line).some((r) => r.some(([a]) => row.some(([b]) => a === b)))) ? other : null
          pairs = on
        }
        return null
      })
      if (!taken) continue
      // the others it goes round now as well: no later search is to go back across them
      more(this.#longRows(than.line).flat())
      best = taken
    }
    return best
  }

  /** The same route inside the mapped fairways it leaves for a short cut (`LEFT`), each where there is such a way. */
  async staying(found: SuggestedRoute): Promise<SuggestedRoute> {
    const obstacles = this.#obstacles
    const left = (line: [number, number][]) => obstacles.fairways.outside(line)
    const tried = new Set<number>()
    let best = found
    for (let n = 0; n < LEFT.most; n++) {
      const than = best
      // the longest first; a line held at one place may slip out beside it
      const next = obstacles.fairways.leftBy(than.line, [...obstacles.laterals.values()].map((l) => l.place)).filter(({ edge }) => edge.some((cell) => !tried.has(cell))).sort((a, b) => b.long - a.long)[0]
      if (!next) break
      for (const cell of next.edge) tried.add(cell)
      best = (await this.#tried({ edges: [...obstacles.avoid.edges, ...next.edge] }, (other) => this.#better(other, than, HELD.staying, found.length + MARK_ROW.longer, () => left(other.line) < left(than.line) - LEFT.off))) ?? best
    }
    return best
  }

  /** The same route on the right side of the single marks it passes behind (`MARK_SIDE`), each place where there is such a way. */
  async rightSide(found: SuggestedRoute): Promise<SuggestedRoute> {
    const tried = new Set<Lateral>()
    let best = found
    for (let n = 0; n < MARK_SIDE.most; n++) {
      const than = best
      const all = this.#behind(than.line).sort((a, b) => a.at - b.at)
      const first = all.findIndex((b) => !tried.has(b.mark))
      if (first < 0) break
      // those one after the other are one place
      let end = first + 1
      while (end < all.length && all[end]!.at - all[end - 1]!.at <= MARK_SIDE.hop) end++
      const place = all.slice(first, end)
      for (const { mark } of place) tried.add(mark)
      // all of them on their right side, not only further off: with one of two left there was a kink for nothing (Moerdijk)
      const right = (line: [number, number][]) => !this.#behind(line, Infinity).some(({ mark }) => place.some((b) => b.mark === mark))
      // one put right may show the next to be wrong (Lymington Bank, then Warden), which is no worse than before: of those found by the others around them only these count
      const wrong = (line: [number, number][]) => this.#behind(line, MARK_SIDE.wider).filter((b) => !b.odd || place.some(({ mark }) => mark === b.mark)).length
      best = (await this.#tried({ behind: [...this.#obstacles.avoid.behind, ...place] }, (other) => this.#better(other, than, HELD.rightSide, found.length + MARK_ROW.longer, () => right(other.line) && wrong(other.line) < wrong(than.line)))) ?? best
    }
    return best
  }

  /**
   * The same route in the middle of the fairways it goes along, mapped or between buoys, with few turns (owner, 2026-12-28: it is sailed both ways). The line as it is, not searched again:
   * with what the tiles have shown by then a search may go elsewhere far off (Marsdiep). Not where it is worse, leaves a fairway or leads between marks of a row.
   */
  async tidied(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { fairways } = this.#obstacles
    const radius = found.clearOfRocks ?? this.#last.radii.at(-1)!
    this.#obstacles.block(radius, this.#ends, this.#costs)
    const line = this.#search.drawing.throughFairways(found.line, this.#costs)
    if (line === found.line) return found
    await this.#obstacles.look(line, TILE_BUFFER_M)
    this.#obstacles.block(radius, this.#ends, this.#costs)
    const other = { ...found, line, length: distances(line).at(-1)! }
    const legs = line.slice(1).map((b, k): [number, number][] => [line[k]!, b]).filter(([a, b]) => !found.line.some((p, k) => p === a && found.line[k + 1] === b))
    // as much of it inside as before; a longer way outside of all is no fault
    const inside = (l: [number, number][], outside: number) => distances(l).at(-1)! - outside
    const fine = !legs.some((l) => this.#search.crossesBlocked(l) || this.#search.crossesWall(l)) && this.#better(other, found, HELD.tidied, Infinity, () =>
      inside(line, fairways.outside(line)) >= inside(found.line, fairways.outside(found.line)) - LEFT.off && inside(line, fairways.course(line).outside) >= inside(found.line, fairways.course(found.line).outside) - LEFT.off)
    return fine ? other : found
  }

  /**
   * The same route along the network of fairways wherever that is not clearly longer (network.ts). The last step: none after it may take it out again. Never more over land than before,
   * nor through shallow water outside of the marks; between them they count more than the chart's depth.
   */
  async ontoNetwork(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { router } = this.#search, { grid, walls } = router
    const { roads, rows, wings } = this.#obstacles.network
    if (!roads.length) return found
    this.#obstacles.block(found.clearOfRocks ?? this.#last.radii.at(-1)!, this.#ends, this.#costs)
    const onLand = landIn(this.#obstacles.read)
    const costOf = (p: [number, number]) => {
      const cell = grid.cellAt(...p)
      return cell < 0 ? 0 : router.costOf(cell, this.#costs)
    }
    const wall = (a: [number, number], b: [number, number]) => {
      if (!walls.count) return false
      const [p, q] = [grid.positionOf(...a), grid.positionOf(...b)]
      return walls.crossed(p.x, p.y, q.x, q.y)
    }
    const red = (p: [number, number]) => {
      const cell = grid.cellAt(...p)
      return cell >= 0 && router.isRed(cell)
    }
    /** m of a line where something is so. */
    const inside = (line: [number, number][], is: (p: [number, number]) => boolean) =>
      line.slice(1).reduce((sum, b, k) => {
        const a = line[k]!, m = distances([a, b])[1]!, n = Math.max(1, Math.ceil(m / 8))
        let on = 0
        for (let i = 0; i < n; i++) if (is([a[0] + ((b[0] - a[0]) * (i + 0.5)) / n, a[1] + ((b[1] - a[1]) * (i + 0.5)) / n])) on++
        return sum + (on / n) * m
      }, 0)
    const at = (p: [number, number], is: (cell: number) => boolean) => {
      const cell = grid.cellAt(...p)
      return cell >= 0 && is(cell)
    }
    /** What no mark opens: land by the sea chart, a prohibited area, what lies too close to a rock or on a cardinal mark's wrong side (m), a breakwater. */
    const never = (line: [number, number][]) => [
      inside(line, (p) => !!onLand(...p)),
      inside(line, (p) => at(p, (i) => this.#obstacles.closed.has(i))),
      inside(line, (p) => at(p, (i) => !!router.blocked[i] && !router.channel[i])),
      line.slice(1).filter((b, k) => wall(line[k]!, b)).length * 1000,
    ]
    const before = never(found.line)
    for (const exact of [false, true]) {
      const line = ontoRoads(found.line, roads, rows, wings, costOf, wall, { ...NETWORK, exact })
      if (!line) return found
      // a corner cut may be what led there: then with every corner
      const now = never(line)
      if (now.some((m, k) => m > before[k]! + 1)) continue
      return this.#obstacles.shallowOffRoads(line, red) <= this.#obstacles.shallowOffRoads(found.line, red) + 100 ? { ...found, line, length: distances(line).at(-1)! } : found
    }
    return found
  }

  /** The same route on to the end of a fairway it follows and leaves before (owner, 2027-01-02: only left where that is clearly shorter). */
  async toTheEnd(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { grid } = this.#search.router
    const { share, longer, follows, least, tries, within, gains } = TO_THE_END
    let best = found
    const asked = new Set<string>()
    for (let n = 0; n < tries; n++) {
      const than = best, line = than.line, along = distances(line)
      const ends: { place: [number, number]; rest: number; from: [number, number] }[] = []
      for (const c of this.#obstacles.chains) {
        if (!c.of) continue
        const by = distances(c.line), length = by.at(-1)!
        let [first, last, inside] = [Infinity, -Infinity, 0]
        for (let s = 0; s <= length; s += 100) {
          if (this.#off(line, { place: part(c.line, by, s, s)[0]! } as Lateral) > c.half + within) continue
          inside += 100
          first = Math.min(first, s)
          last = Math.max(last, s)
        }
        if (inside < follows) continue
        if (length - last >= least) ends.push({ place: c.line.at(-1)!, rest: length - last, from: part(c.line, by, last, last)[0]! })
        if (first >= least) ends.push({ place: c.line[0]!, rest: first, from: part(c.line, by, first, first)[0]! })
      }
      const it = ends.filter((e) => !asked.has(e.place.join())).sort((a, b) => b.rest - a.rest)[0]
      if (!it) break
      asked.add(it.place.join())
      // where the line leaves the fairway, or comes to it
      let [at, off] = [0, Infinity]
      for (let m = 0; m <= than.length; m += 100) {
        const d = distances([part(line, along, m, m)[0]!, it.from])[1]!
        if (d < off) [at, off] = [m, d]
      }
      const cell = grid.cellAt(...it.place), turn = grid.cellAt(...part(line, along, at, at)[0]!)
      if (cell < 0 || turn < 0 || cell === turn || this.#ends.includes(cell) || this.#ends.includes(turn) || !this.#search.router.costOf(cell, this.#costs)) continue
      const kept = (from: number, to: number): SuggestedRoute => ({ ...than, line: part(line, along, from, to), length: to - from })
      const most = Math.min(longer, than.length * share, it.rest)
      const over = (q: [number, number]) => distances([part(line, along, at, at)[0]!, it.place, q]).at(-1)!
      // on to its end, or from its end to where it is joined: what the crow flies is not too far
      const on = over(line.at(-1)!) - (than.length - at) <= most, from = over(line[0]!) - at <= most
      for (const out of [true, false]) {
        if (!(out ? on : from)) continue
        const one = await this.#again(out ? [turn, cell] : [this.#ends[0], cell]), two = one && (await this.#again(out ? [cell, this.#ends[1]] : [cell, turn]))
        if (!one || !two) continue
        const way = together(out ? [kept(0, at), one, two] : [one, two, kept(at, than.length)])
        const more = this.#obstacles.inFairwaysM(way.line) - this.#obstacles.inFairwaysM(than.line)
        const ok = this.#better(way, than, HELD.toTheEnd, than.length + most, () => more >= it.rest * gains)
        if (!ok) continue
        best = way
        break
      }
    }
    return best
  }

  /** The same route by way of the safe water marks near its ends (`SAFE_WATER`). The last step, not `tidied` again: in the middle of their fairways the lines past a mark were no better (owner, 2027-01-01: Harwich to Titchmarsh, Zeeland). */
  async pastSafeWater(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { grid } = this.#search.router
    const { off, within, least, longer, beside, sea } = SAFE_WATER
    const { bars, laterals, read } = this.#obstacles
    const marks = new Map([...safeWaterIn(read), ...this.#search.safeWater].map((m) => [m.map((v) => v.toFixed(4)).join(), m]))
    // each between two cells: the ends and the marks passed so far
    let legs = [{ from: this.#ends[0], to: this.#ends[1], route: found }]
    let entered = false
    for (const mark of marks.values()) {
      const whole = legs.reduce((sum, l) => sum + l.route.length, 0)
      let near = { off: Infinity, leg: 0, along: 0, place: mark as number[] }
      let before = 0
      legs.forEach(({ route }, leg) => {
        const along = distances(route.line)
        for (let at = 0; at <= route.length; at += grid.cellM / 2) {
          const place = part(route.line, along, at, at)[0]!
          const d = distances([place, mark])[1]!
          if (d < near.off) near = { off: d, leg, along: before + at, place }
        }
        before += route.length
      })
      const rest = Math.min(near.along, whole - near.along)
      if (near.off < off[0] || near.off > sea.off || rest < least || rest > sea.within) continue
      const isSea = near.off > off[1] || rest > within
      if (isSea) {
        // the marks of the channel lie between it and the harbour, at either end (not so at the end of the Kadetrinne's scheme, off Gedser)
        const line = legs.flatMap((l) => l.route.line)
        const along = distances(line)
        const sides = [[0, near.along], [near.along, whole]] as const
        if (!sides.some(([a, b]) => b - a <= sea.within && bars.isBefore(mark, part(line, along, a, b), [...laterals.values()], sea))) continue
      }
      // in a mapped fairway the line has found the way in already (Ketelmeer)
      if (this.#obstacles.fairways.maps(grid.cellAt(near.place[0]!, near.place[1]!))) continue
      const share = beside / near.off
      const cell = grid.cellAt(mark[0] + (near.place[0]! - mark[0]) * share, mark[1] + (near.place[1]! - mark[1]) * share)
      const old = legs[near.leg]!
      if (cell < 0 || cell === old.from || cell === old.to || !this.#search.router.costOf(cell, this.#costs)) continue
      const by = async () => {
        const there = await this.#again([old.from, cell])
        const on = there && (await this.#again([cell, old.to]))
        return on && { there, on, all: together([there, on]) }
      }
      const way = await this.#trial(async () => {
        let way = await by()
        // not behind a mark of the channel to get there (D 1 off Norderney)
        const than = this.#behind(old.route.line)
        const more = way && this.#behind(way.all.line).filter(({ mark }) => !than.some((b) => b.mark === mark))
        if (more?.length) {
          this.#avoid({ behind: [...this.#obstacles.avoid.behind, ...more] })
          way = await by()
        }
        return way && this.#better(way.all, old.route, HELD.pastSafeWater, old.route.length + (isSea ? sea.longer : longer) * rest, () => true) ? way : null
      })
      if (!way) continue
      const { there, on } = way
      entered ||= isSea
      legs = legs.toSpliced(near.leg, 1, { from: old.from, to: cell, route: there }, { from: cell, to: old.to, route: on })
    }
    if (legs.length === 1) return found
    const past = together(legs.map((l) => l.route))
    return entered ? this.tidied(past) : past
  }

  /** The same route on the right side of the marks it still passes just behind (`ASIDE`): moved on the spot, not searched again. Only those the names of their fairway's marks show to be wrong: a light on a pier has none, and its partner may be missing on the map (Roompot); and those `also` asked for, on a line that still turns at `by`. */
  async beside(found: SuggestedRoute, also: (mark: Lateral) => boolean = () => false, by: [number, number] | null = null): Promise<SuggestedRoute> {
    const near = (line: [number, number][], all: Behind[]) => all.filter(({ mark, named }) => (named || also(mark)) && this.#off(line, mark) <= ASIDE.off)
    if (!near(found.line, this.#behind(found.line)).length) return found
    this.#obstacles.block(found.clearOfRocks ?? this.#last.radii.at(-1)!, this.#ends, this.#costs)
    let [best, line] = [found, found]
    // one put right may show the next to be wrong, and lets that be moved as well (the three off the Veluwemeer's aqueduct): taken once there are fewer
    const tried = new Map<Lateral, number>()
    for (let n = 0; n < ASIDE.most; n++) {
      const than = line
      const now = this.#behind(than.line)
      const it = near(than.line, now).filter(({ mark }) => (tried.get(mark) ?? 0) < 2).sort((a, b) => (tried.get(a.mark) ?? 0) - (tried.get(b.mark) ?? 0) || a.at - b.at)[0]
      if (!it) break
      tried.set(it.mark, (tried.get(it.mark) ?? 0) + 1)
      const ways = this.#search.drawing.besideMark(than.line, { place: it.mark.place, away: it.away }, this.#costs).map((l) => ({ ...than, line: l, length: distances(l).at(-1)! }))
      // the corner that led it behind the mark goes as well
      if (by) ways.sort((a, b) => a.length - b.length)
      line = ways.find((way) => this.#better(way, than, also(it.mark) ? HELD.throughPairs : HELD.beside, than.length + ASIDE.longer, () => (!by || way.line.includes(by)) && this.#behind(way.line).length <= now.length && !this.#behind(way.line, Infinity).some((b) => b.mark === it.mark))) ?? than
      if (this.#behind(line.line).length < this.#behind(best.line).length) best = line
    }
    return best
  }

  /** The same route through the pairs of marks of its fairway it passes beside (`THROUGH`), moved on the spot. */
  async throughPairs(found: SuggestedRoute): Promise<SuggestedRoute> {
    const marks = [...this.#obstacles.laterals.values()]
    let now = pairsBeside(found.line, marks)
    if (!now.beside.length) return found
    this.#obstacles.block(found.clearOfRocks ?? this.#last.radii.at(-1)!, this.#ends, this.#costs)
    let best = found
    const tried = new Map<Lateral, number>()
    for (let n = 0; n < THROUGH.most; n++) {
      // one may be reached once the next is (38 and 36 off Hiddensee)
      const it = now.beside.filter(({ marks: [m] }) => (tried.get(m) ?? 0) < 2).sort((a, b) => (tried.get(a.marks[0]) ?? 0) - (tried.get(b.marks[0]) ?? 0))[0]
      if (!it) break
      tried.set(it.marks[0], (tried.get(it.marks[0]) ?? 0) + 1)
      const than = best
      const behind = this.#behind(than.line)
      let looks = 0
      const most = than.length + (it.between ? THROUGH.longer : THROUGH.end)
      // round what lies between only where no straight way is good enough
      const ways = function* (drawing: Search['drawing'], costs: Costs) {
        for (const round of [false, true]) yield* drawing.throughPair(than.line, it, costs, round)
      }
      for (const line of ways(this.#search.drawing, this.#costs)) {
        let way: SuggestedRoute = { ...than, line, length: distances(line).at(-1)! }
        if (way.length > most) continue
        // another mark may stand right on the way there (44 before 42): past its other side as well
        if (looks < THROUGH.looks && this.#behind(line).length > behind.length) {
          looks++
          way = await this.beside(way, (mark) => !behind.some((b) => b.mark === mark), it.middle)
        }
        const is = pairsBeside(way.line, marks)
        if (is.through <= now.through || is.beside.some((p) => p.marks[0] === it.marks[0]) || !this.#better(way, than, HELD.throughPairs, most, () => true)) continue
        best = way
        now = is
        break
      }
    }
    return best
  }

  /** The same route without the kinks it can do without (`KINK`), each on the spot. */
  async straighter(found: SuggestedRoute): Promise<SuggestedRoute> {
    if (!kinks(found.line).length) return found
    const { drawing } = this.#search
    const { fairways, laterals } = this.#obstacles
    const marks = [...laterals.values()]
    this.#obstacles.block(found.clearOfRocks ?? this.#last.radii.at(-1)!, this.#ends, this.#costs)
    let best = found
    const done = new Set<[number, number]>()
    for (let n = 0; n < KINK.rounds; n++) {
      const { line } = best
      const k = kinks(line).find((i) => !done.has(line[i]!))
      if (k === undefined) break
      const [a, b] = [line[k]!, line[k + 1]!]
      const between = (t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
      // from, up to, and what comes in their place
      const ways: [number, number, [number, number][]][] = [[k, k + 1, []], [k, k, []], [k + 1, k + 1, []], [k - 1, k, []], [k + 1, k + 2, []], [k - 1, k + 1, []], [k, k + 2, []], ...[0.5, 0.25, 0.75].map((t): [number, number, [number, number][]] => [k, k + 1, [between(t)]])]
      const { through } = pairsBeside(line, marks)
      const outside = fairways.outside(line)
      const fine = ways.filter(([from, to]) => from > 0 && to < line.length - 1).flatMap(([from, to, by]) => {
        const legs = [line[from - 1]!, ...by, line[to + 1]!]
        if (!legs.slice(1).every((q, i) => drawing.passes(legs[i]!, q, line, this.#costs))) return []
        const other = [...line.slice(0, from), ...by, ...line.slice(to + 1)]
        // between the two lines lies no mark: each stays on its side
        const ring = [...line.slice(from - 1, to + 2), ...by.toReversed()]
        if (marks.some((m) => within(m.place, ring))) return []
        const old = line.slice(from - 1, to + 2)
        if (marks.some((m) => this.#off(legs, m) < Math.min(KINK.near, this.#off(old, m)))) return []
        const way = { ...best, line: other, length: distances(other).at(-1)! }
        return this.#search.noWorse(way, found) && this.#better(way, best, HELD.straighter, found.length + KINK.longer, () => pairsBeside(other, marks).through >= through && fairways.outside(other) <= outside + LEFT.off) ? [way] : []
      }).sort((x, y) => turning(x.line) - turning(y.line))
      if (fine[0]) best = fine[0]
      else done.add(a)
    }
    return best
  }

  #off = (line: [number, number][], { place }: Lateral): number => Math.min(...line.slice(1).map((b, k) => nearestOn(line[k]!, b, place).off))

  /** The single marks a line passes behind (sides.ts). */
  #behind(line: [number, number][], wide: number = MARK_SIDE.wide): Behind[] {
    const { laterals, fairways, tracks } = this.#obstacles
    const { grid, lanes } = this.#search.router
    const marks = [...laterals.values()]
    /** On a way for pleasure craft, outside of the ships' buoys on purpose. */
    const beside = (place: [number, number]) => !!lanes?.isLane(grid.cellAt(...place)) || tracks.some(([a, b]) => nearestOn(a, b, place).off <= MARK_SIDE.track)
    const channel = (place: [number, number], mark: Lateral) => this.#obstacles.inGate(mark) || fairways.holds(grid.cellAt(...place)) || beside(place)
    const found = new Map(passedBehind(line, marks, channel, wide).map((b) => [b.mark, b]))
    for (const b of againstSeries(line, marks, beside, (mark) => this.#obstacles.inGate(mark))) found.set(b.mark, { ...b, ...found.get(b.mark), named: true })
    for (const b of againstOthers(line, marks, channel)) if (!found.has(b.mark)) found.set(b.mark, b)
    return [...found.values()]
  }

  /** The rows of marks a line crosses that are worth going round (`MARK_ROW.least`). */
  #longRows(line: [number, number][]): ReturnType<Obstacles['rowsAcross']> {
    const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
    const all = [...this.#obstacles.laterals.values()]
    // one side of a fairway, most of its marks with the other colour across: crossed on the way to a harbour behind it (the Texelstroom off Oudeschild)
    const ofFairway = (r: [Lateral, Lateral][]) => {
      const marks = [...new Set(r.flat())]
      return marks.filter((m) => all.some((o) => o.side !== m.side && o.place !== m.place && apart(o, m) <= MARK_ROW.across)).length >= marks.length / 2
    }
    return this.#obstacles.rowsAcross(line).filter((r) => !ofFairway(r) && r.filter(([a, b]) => apart(a, b) <= MARK_ROW.close).length >= MARK_ROW.least && r.some(([a]) => r.some(([, b]) => apart(a, b) >= MARK_ROW.long)))
  }

  /** How many of the rows gone round (`roundRows`) a line crosses. */
  #acrossAgain(line: [number, number][]): number {
    const { round } = this.#obstacles.avoid
    return round.length ? this.#longRows(line).filter((r) => r.some(([a, b]) => round.some(([c, d]) => a === c && b === d))).length : 0
  }

  /** How many legs between marks of a row a line crosses that it would better not; `least`: only of rows with so many. */
  #weaves(line: [number, number][], least = 1): number {
    const rows = least > 1 ? this.#obstacles.rowsAcross(line).filter((r) => r.length >= least) : null
    return this.#obstacles.wovenBy(line).filter(([a, b]) => !rows || rows.some((r) => r.some(([c, d]) => c === a && d === b))).length
  }
}
