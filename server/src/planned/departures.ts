import { sailingOf as windOnCourse, type RatingValues } from '../weather/rating.ts'
import type { ForecastSeries } from '../weather/provider.ts'
import { darkAt, lightOf, type Light } from '../weather/sun.ts'
import { closedAt, type Clock } from './pace.ts'
import type { WaterKind } from './water.ts'
import { passage, type Passage, type RoutePoint } from './weather.ts'

/**
 * The best departures along a planned route (2026-12-19, owner's decisions): every whole hour of the forecast
 * rated as a departure, over the forecast the route already holds (no further call), so the route page can show
 * them all at once (a strip by level) with a few suggested windows. The level says how demanding a passage is and is
 * never changed here; how well it sails is a number of its own, the Sail index (owner's decisions 2026-12-20, in place
 * of Ideal · Sailable · Poor): the share of the way neither upwind nor in too little wind, the two things that make a
 * sailor motor or choose another route. Easy and Light count the same (a sailor sails both alike), then Sustained,
 * Demanding, Dangerous; within that the Sail index in 10 % steps, then no wind against tide or short chop, then the
 * exact index, then the earlier. Any hour counts, night departures too. For planning, not for navigation. Pure.
 */

const HOUR = 3_600_000
const isoOf = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

/** Arriving in daylight, in the twilight before sunrise or after sunset, or after dark (the rating's `darkArrival`). */
export type ArrivalLight = Light

/** How much of the passage sails, and the miles behind it (the departures' and the passage card's, one rule). */
export interface SailIndexDto {
  /**
   * The Sail index, 0..1: the share of the way neither upwind nor in too little wind (owner's decisions 2026-12-19/20;
   * a point is one or the other, never counted twice). 1 with neither anywhere, 0 where all of the way is one of them.
   */
  sailIndex: number
  /** m upwind (a beat), by the share of the points passed: short stretches too, unlike the alert. */
  upwind: number
  /** m with too little wind to sail, by the share of the points passed. */
  lightWind: number
}

export interface DepartureDto extends SailIndexDto {
  depart: string
  arrive: string
  /** The passage's level (1 easy … 5 dangerous); null without any forecast on it. */
  level: number | null
  dark: ArrivalLight
  /** The sun is down where the boat sets out, at the departure. */
  departDark: boolean
  /** The light there then: a suggestion that leaves in the dark says so (sailor review). */
  departLight: Light
  /** Wind against tide or short chop (not following) somewhere on the passage. */
  broken: boolean
  /** Enough water at every shallow place when the boat passes (0.36.0), just enough, or too little somewhere; null: not known. */
  water: WaterKind | null
  /** Where no departure has even just enough: the least depth on the way (m) at those with the most water; else null. */
  mostWater: number | null
  /** With the current (`current.ts`, 0.39), and how much longer than the fastest departure of that tide (s); null: it makes no difference, or is not known. */
  current: { fair: boolean; longer: number } | null
  /** What the boat waits for locks and bridges to be worked (s; 0.37), already in the arrival. */
  wait: number
  /** A lock or bridge not worked when it gets there, for longer than it waits; `until` null: not within a year. Suggested last (owner's decision 2026-12-27). */
  closed: { kind: 'lock' | 'bridge'; until: string | null } | null
  /** The forecast reaches to the arrival; else the passage is rated only in part and never suggested. */
  covered: boolean
}

export interface DepartureWindowDto {
  /** The first and last departure hour of a run of neighbouring hours alike in group, Sail index step and broken sea. */
  from: string
  to: string
  /** The best departure in it: the one a tap chooses. */
  best: string
}

/**
 * A Sail index under this is marked in the strip (owner's decision 2026-12-20: only a low one; the web app's
 * `LOW_SAIL_INDEX` kept in step by hand).
 */
export const LOW_SAIL_INDEX = 0.5

/** Suggested windows at most. */
export const BEST_WINDOWS = 3

/** Easy and Light (owner's decisions 2026-12-19/20): they count the same and come before Sustained. */
const MILD = 2

/** Easy and Light first, then Sustained, Demanding, Dangerous; unrated last. */
const tier = (d: Pick<DepartureDto, 'level'>) => (d.level === null ? 9 : d.level <= MILD ? 0 : d.level)

/** The Sail index in 10 % steps (owner's decision 2026-12-20): 91 % and 89 % alike, so the sea still counts. */
export const sailStep = (d: Pick<SailIndexDto, 'sailIndex'>) => Math.round(d.sailIndex * 10)

export interface SuggestOptions {
  /**
   * Suggest only departures that arrive in daylight (default; owner's decision 2026-12-19: it depends on the route,
   * so the user chooses, per route in the browser). Those after sunset or dark stay in the list, never suggested.
   */
  daylightOnly: boolean
  /** Suggest only departures in daylight where the boat sets out (off by default: any hour counts). */
  departDaylight: boolean
  /** Suggest only departures with enough water, not just enough (owner's decision 2026-12-25); where it is not known they stay. */
  enoughWater: boolean
  /** Where none in the week has enough: those with just enough, else round each tide's most water (owner's decision 2026-12-26). */
  settledFor?: 'tight' | 'most' | null
  /** Suggest only departures with the current (owner's decision 2026-12-29); where it makes no difference they stay. */
  withCurrent?: boolean
}

export const DEFAULT_SUGGEST: SuggestOptions = { daylightOnly: true, departDaylight: false, enoughWater: true }

/**
 * Better first: nothing closed on the way (0.37), then Easy and Light, then each harder level; within that the Sail index in 10 % steps, then a broken sea,
 * then the exact index, then earlier. The light at departure and arrival is no part of it (owner's decision
 * 2026-12-19): the daylight filters decide that.
 */
export function compareDepartures(a: DepartureDto, b: DepartureDto): number {
  return (
    Number(a.closed !== null) - Number(b.closed !== null) ||
    tier(a) - tier(b) ||
    sailStep(b) - sailStep(a) ||
    Number(a.broken) - Number(b.broken) ||
    b.sailIndex - a.sailIndex ||
    Date.parse(a.depart) - Date.parse(b.depart)
  )
}

/** Whether a departure may be suggested: the forecast reaches its arrival, and (when asked) it departs and arrives in daylight and has enough water. */
export const suggestable = (d: DepartureDto, opts: SuggestOptions = DEFAULT_SUGGEST) =>
  d.covered && (!opts.daylightOnly || d.dark === 'day') && (!opts.departDaylight || !d.departDark) && (!opts.enoughWater || waterDoes(d, opts.settledFor ?? null)) && (!opts.withCurrent || !d.current || d.current.fair)

const waterDoes = (d: DepartureDto, settledFor: 'tight' | 'most' | null) =>
  d.water === null || d.water === 'enough' || (settledFor === 'tight' && d.water === 'tight') || (settledFor === 'most' && d.mostWater !== null)

/** The Sail index of a passage, with the miles upwind and with too little wind behind it. */
export function sailIndexOf(p: Pick<Passage, 'points' | 'distance'>): SailIndexDto {
  // the points are evenly spaced along the route: each stands for the same stretch of the way
  return sailIndexOver(p.points.map((x) => ({ weather: x.weather, course: x.direction, length: 1 })), p.distance) ?? { sailIndex: 0, upwind: 0, lightWind: 0 }
}

/**
 * The Sail index over samples that each stand for a stretch of the way (`length`, any unit: only their shares
 * count), the miles scaled to `distance` (m); null where no sample has a wind. Each sample is too little wind or a
 * beat or neither, as the rating's alerts see it (`sailingOf` in weather/rating.ts), so none counts twice; short
 * stretches count too, which the alerts leave out under 2 nm (owner's decision 2026-12-19: 10 nm of 100 becalmed is
 * 90 %). Routes and tracks alike (a track's samples by its course made good, owner's decision 2026-12-20).
 */
export function sailIndexOver(
  samples: Array<{ weather: RatingValues | null; course: number | null; length: number }>,
  distance: number,
): SailIndexDto | null {
  let rated = 0
  let beat = 0
  let calm = 0
  for (const x of samples) {
    if (x.weather?.windSpeed == null) continue
    rated += x.length
    const how = windOnCourse(x.weather, x.course)
    if (how === 'light') calm += x.length
    else if (how === 'beat') beat += x.length
  }
  if (rated <= 0) return null
  return { sailIndex: 1 - (beat + calm) / rated, upwind: (beat / rated) * distance, lightWind: (calm / rated) * distance }
}

/**
 * Every whole hour from `now` (the next whole hour, or the forecast's first) to the forecast's last, as a departure
 * at `speed` in the direction asked.
 */
export function departures(
  points: RoutePoint[],
  series: ForecastSeries,
  opts: { speed: number; reverse: boolean; from?: number; now: number; clock?: Clock; water?: (depart: number) => WaterKind | null; mostWater?: (depart: number) => number | null; current?: (depart: number) => DepartureDto['current'] },
): DepartureDto[] {
  const first = series.times[0]?.getTime()
  const last = series.times.at(-1)?.getTime()
  if (first === undefined || last === undefined) return []
  const out: DepartureDto[] = []
  for (let t = Math.max(first, Math.ceil(opts.now / HOUR) * HOUR); t <= last; t += HOUR) {
    const p = passage(points, series, { depart: new Date(t), speed: opts.speed, reverse: opts.reverse, from: opts.from ?? 0, ...(opts.clock ? { clock: opts.clock } : {}), rateOnly: true })
    const setOut = p.points[0]?.position
    const { rating, pace } = p
    const closed = closedAt(pace)
    const departLight = setOut ? lightOf(darkAt(setOut.latitude, setOut.longitude, t), t) : 'day'
    const night = rating.warnings.find((w) => w.kind === 'darkArrival')
    out.push({
      depart: new Date(t).toISOString(),
      arrive: p.arrive.toISOString(),
      level: rating.level,
      dark: night ? (night.afterDusk ? 'dark' : night.beforeSunrise ? 'sunrise' : 'sunset') : 'day',
      departDark: departLight !== 'day',
      departLight,
      broken: rating.broken,
      ...sailIndexOf(p),
      water: opts.water?.(t) ?? null,
      mostWater: opts.mostWater?.(t) ?? null,
      current: opts.current?.(t) ?? null,
      wait: pace.stops.reduce((sum, s) => sum + s.wait, 0),
      closed: closed && { kind: closed.kind, until: isoOf(closed.closed!.until) },
      covered: rating.level !== null && rating.coveredUntil === null,
    })
  }
  return out
}

/**
 * Each departure's place among those that may be suggested, 1 the best, by the same rules as the windows; null for the others. For
 * the best of any part of the week (the route page's box shows 24 hours; owner, 2026-12-29: nothing there rather than the least
 * bad, so none with a lock or bridge closed on the way either, which the windows only put last).
 */
export function rankDepartures<D extends DepartureDto>(list: D[], opts: SuggestOptions = DEFAULT_SUGGEST): Array<D & { rank: number | null }> {
  const ranks = new Map(list.filter((d) => suggestable(d, opts) && !d.closed).sort(compareDepartures).map((d, i) => [d, i + 1]))
  return list.map((d) => ({ ...d, rank: ranks.get(d) ?? null }))
}

/**
 * Runs of neighbouring suggestable departures alike in tier (Easy and Light together), Sail index step, broken sea and water, ranked by the best
 * departure in each; the best `n`.
 */
export function bestWindows(list: DepartureDto[], n = BEST_WINDOWS, opts: SuggestOptions = DEFAULT_SUGGEST): DepartureWindowDto[] {
  const runs: DepartureDto[][] = []
  let run: DepartureDto[] = []
  const alike = (a: DepartureDto, b: DepartureDto) =>
    Date.parse(b.depart) - Date.parse(a.depart) === HOUR && tier(a) === tier(b) && sailStep(a) === sailStep(b) && a.broken === b.broken && a.water === b.water && a.closed?.until === b.closed?.until && (a.mostWater === null) === (b.mostWater === null)
  for (const d of list) {
    if (!suggestable(d, opts)) {
      // it breaks the run
      if (run.length) runs.push(run)
      run = []
      continue
    }
    const prev = run.at(-1)
    if (prev && !alike(prev, d)) {
      runs.push(run)
      run = []
    }
    run.push(d)
  }
  if (run.length) runs.push(run)
  return runs
    .map((r) => ({ r, best: r.reduce((m, d) => (compareDepartures(d, m) < 0 ? d : m)) }))
    .sort((a, b) => compareDepartures(a.best, b.best))
    .slice(0, n)
    .map(({ r, best }) => ({ from: r[0]!.depart, to: r.at(-1)!.depart, best: best.depart }))
}
