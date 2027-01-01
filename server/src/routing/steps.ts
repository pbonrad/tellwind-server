import { distances, nearestOn, part } from '../geo/line.ts'
import { safeWaterIn, type Lateral } from '../seamap/channels.ts'
import type { Avoid, Obstacles } from './obstacles.ts'
import { together, turning, type SuggestedRoute } from './route.ts'
import { BAR, LEFT, MARK_ROW, MARK_SIDE, OVER_BAR, SAFE_WATER, SCHEME, TILE_BUFFER_M, type Costs, type Last } from './rules.ts'
import type { Search } from './search.ts'
import { passedBehind, type Behind } from './sides.ts'

/**
 * What is put right on a route once it is found, one step after the other (`STEPS`): each looks for one fault, searches again with more to keep off (`Avoid`, obstacles.ts), and takes the line found instead
 * where it is better and nothing else gets worse (`#better`). What it had to keep off for that stays for the steps after it, else it is forgotten (`#trial`).
 * A new step: its name in `STEPS` and `HELD`, a method that says what it keeps off and how much longer the way may get.
 */
export const STEPS = ['clearOfBars', 'unwoven', 'roundRows', 'unwoven', 'staying', 'rightSide', 'tidied', 'pastSafeWater'] as const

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
  pastSafeWater: NONE,
} satisfies Record<(typeof STEPS)[number] | 'roundSchemes', Held>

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
  async #trial(search: () => Promise<SuggestedRoute | null>): Promise<SuggestedRoute | null> {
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
      best = (await this.#tried({ behind: [...this.#obstacles.avoid.behind, ...place] }, (other) => this.#better(other, than, HELD.rightSide, found.length + MARK_ROW.longer, () => right(other.line) && this.#behind(other.line, MARK_SIDE.wider).length < this.#behind(than.line, MARK_SIDE.wider).length))) ?? best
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

  /** The same route by way of the safe water marks near its ends (`SAFE_WATER`). The last step, not `tidied` again: in the middle of their fairways the lines past a mark were no better (owner, 2027-01-01: Harwich to Titchmarsh, Zeeland). */
  async pastSafeWater(found: SuggestedRoute): Promise<SuggestedRoute> {
    const { grid } = this.#search.router
    const { off, within, least, longer, beside } = SAFE_WATER
    // each between two cells: the ends and the marks passed so far
    let legs = [{ from: this.#ends[0], to: this.#ends[1], route: found }]
    for (const mark of safeWaterIn(this.#obstacles.read)) {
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
      if (near.off < off[0] || near.off > off[1] || rest < least || rest > within) continue
      // in a mapped fairway the line has found the way in already (Ketelmeer)
      if (this.#obstacles.fairways.maps(grid.cellAt(near.place[0]!, near.place[1]!))) continue
      const share = beside / near.off
      const cell = grid.cellAt(mark[0] + (near.place[0]! - mark[0]) * share, mark[1] + (near.place[1]! - mark[1]) * share)
      const old = legs[near.leg]!
      if (cell < 0 || cell === old.from || cell === old.to || !this.#search.router.costOf(cell, this.#costs)) continue
      const there = await this.#again([old.from, cell])
      const on = there && (await this.#again([cell, old.to]))
      if (!on || !this.#better(together([there, on]), old.route, HELD.pastSafeWater, old.route.length + longer * rest, () => true)) continue
      legs = legs.toSpliced(near.leg, 1, { from: old.from, to: cell, route: there }, { from: cell, to: old.to, route: on })
    }
    return legs.length > 1 ? together(legs.map((l) => l.route)) : found
  }

  /** The single marks a line passes behind (sides.ts). */
  #behind(line: [number, number][], wide: number = MARK_SIDE.wide): Behind[] {
    const { laterals, fairways, tracks } = this.#obstacles
    const { grid, lanes } = this.#search.router
    return passedBehind(line, [...laterals.values()], (place, mark) => {
      const cell = grid.cellAt(...place)
      return this.#obstacles.inGate(mark) || fairways.holds(cell) || !!lanes?.isLane(cell) || tracks.some(([a, b]) => nearestOn(a, b, place).off <= MARK_SIDE.track)
    }, wide)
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
