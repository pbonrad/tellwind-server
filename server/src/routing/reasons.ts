import { ACROSS_ROW, BEHIND_BANK, BESIDE_WALL, CLOSE_TO_MARK, IN_FAIRWAY, IN_ROW, OPEN_FAIRWAY, RESTRICTED, type OVER_BAR } from './rules.ts'

/**
 * Why a cell is dearer or cheaper than its water alone (obstacles.ts, fairways.ts). Every rule notes its own reason, whatever the others say; which of them counts is decided here, and only here (`countsOf`).
 * The names are bits, so that a cell holds all of them.
 */
export const WHY = {
  /** The dangerous side of a cardinal mark, further out than where it is closed. */
  dangerSide: 1 << 0,
  /** Right outside of a mapped fairway the line better does not leave. */
  edge: 1 << 1,
  /** In a row of marks to go round. */
  acrossRow: 1 << 2,
  /** Behind a single mark. */
  behindMark: 1 << 3,
  /** Entry restricted, or prohibited where it has to be crossed. */
  restricted: 1 << 4,
  /** Near wind turbines and platforms. */
  structure: 1 << 5,
  /** Inside the marks around a shoal. */
  shoal: 1 << 6,
  /** Between two marks of a row the line wove through. */
  inRow: 1 << 7,
  closeToMark: 1 << 8,
  besideWall: 1 << 9,
  bar: 1 << 10,
  nearBar: 1 << 11,
  /** In a wide fairway, or one mapped as an area near a danger. */
  inFairway: 1 << 12,
  openFairway: 1 << 13,
  behindBank: 1 << 14,
} as const
const ALL = 1 << 15

/**
 * The reasons from the one that counts first to the last. What a step asks a line to keep off comes before what the map shows there, or the row of marks it is to go round has a gap beside a cardinal mark (until 2027-01-01);
 * a fairway's edge, much less dear, after restricted water.
 */
const RANKED = ['acrossRow', 'behindMark', 'dangerSide', 'restricted', 'structure', 'shoal', 'edge', 'inRow', 'closeToMark', 'besideWall', 'bar', 'nearBar', 'inFairway', 'openFairway', 'behindBank'] as const satisfies (keyof typeof WHY)[]

/** Which of a cell's reasons counts: the first by `RANKED` alone, they are not added up. */
export function countsOf(reasons: number): keyof typeof WHY | null {
  return RANKED.find((why) => reasons & WHY[why]) ?? null
}

/** What each of them costs (`SLOW_COST`); a bar by how dear it is at the time. */
const priceOf = (why: keyof typeof WHY, overBar: (typeof OVER_BAR)[number] | null): number =>
  ({
    dangerSide: RESTRICTED, edge: IN_ROW, acrossRow: ACROSS_ROW, behindMark: ACROSS_ROW, restricted: RESTRICTED, structure: RESTRICTED, shoal: RESTRICTED, inRow: IN_ROW, closeToMark: CLOSE_TO_MARK,
    besideWall: BESIDE_WALL, bar: overBar?.on ?? 0, nearBar: overBar?.near ?? 0, inFairway: IN_FAIRWAY, openFairway: OPEN_FAIRWAY, behindBank: BEHIND_BANK,
  })[why]

/** The reasons of every cell of a grid. */
export class Reasons {
  readonly #of: Uint16Array
  /** For every set of reasons its price, −1: not asked for yet. */
  readonly #prices = new Int8Array(ALL).fill(-1)
  #overBar: (typeof OVER_BAR)[number] | null = null

  constructor(cells: number) {
    this.#of = new Uint16Array(cells)
  }

  clear(): void {
    this.#of.fill(0)
  }

  add(cell: number, why: keyof typeof WHY): void {
    this.#of[cell]! |= WHY[why]
  }

  /** What counts in each cell, as the router's `slow`. */
  settle(slow: Uint8Array, overBar: (typeof OVER_BAR)[number] | null): void {
    if (overBar !== this.#overBar) this.#prices.fill(-1)
    this.#overBar = overBar
    const [of, prices] = [this.#of, this.#prices]
    for (let i = 0; i < of.length; i++) {
      const reasons = of[i]!
      if (!reasons) slow[i] = 0
      else if (prices[reasons]! >= 0) slow[i] = prices[reasons]!
      else slow[i] = prices[reasons] = priceOf(countsOf(reasons)!, overBar)
    }
  }
}
