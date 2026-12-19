import { KNOT } from '../tracks/params.ts'
import { sailingOf as windOnCourse } from '../weather/rating.ts'
import type { ForecastSeries } from '../weather/provider.ts'
import { darkAt } from '../weather/sun.ts'
import { passage, type Passage, type RoutePoint } from './weather.ts'

/**
 * The best departures along a planned route (2026-12-19, owner's decisions): every whole hour of the forecast
 * rated as a departure, over the forecast the route already holds (no further call), so the route page can show
 * them all at once (a strip by level) with a few suggested windows. The level says how demanding a passage is and is
 * never changed here; how well it sails is a choice of its own (owner's decisions): Easy and Light passages in an ideal
 * sailing wind first (`GOOD_WIND_KN` for `GOOD_WIND_SHARE` of the way), then Easy and Light ones that are sailable
 * (owner's decisions 2026-12-19: Ideal · Sailable · Poor, "light airs" is force 1 to a
 * sailor), then Easy and Light ones that are a poor sail (sailed less than `POOR_SAILS` of the way: upwind or too little wind for the rest;
 * more: you can't sail properly in either), then Sustained, Demanding, Dangerous. Easy and Light count the same within
 * a group (a sailor prefers force 4 to force 2). Then arriving in daylight, no wind against tide or short chop, the
 * most of the way sailed (`sails`: neither upwind nor in too little wind), the earlier. Any hour counts, night departures too. For planning, not for
 * navigation. Pure.
 */

const HOUR = 3_600_000

/** Arriving in daylight, in the twilight after sunset, or after dark (the rating's `darkArrival`). */
export type ArrivalLight = 'day' | 'sunset' | 'dark'

/**
 * How the passage sails: an ideal sailing wind, sailable, or a poor sail (upwind or too little wind). Whether lighter or
 * fresher than ideal is not said (owner's decision 2026-12-19): the level shows it, as fresher (over 16 kn) is Level 3.
 */
export type Sailing = 'ideal' | 'sailable' | 'poor'


export interface DepartureDto {
  depart: string
  arrive: string
  /** The passage's level (1 easy … 5 dangerous); null without any forecast on it. */
  level: number | null
  dark: ArrivalLight
  /** The sun is down where the boat sets out, at the departure. */
  departDark: boolean
  /** Wind against tide or short chop (not following) somewhere on the passage. */
  broken: boolean
  /** m upwind (a beat), by the share of the points passed: short stretches too, unlike the alert. */
  upwind: number
  /** m with too little wind to sail, by the share of the points passed. */
  lightWind: number
  /**
   * The share of the way sailed, 0..1: neither upwind nor in too little wind (owner's decision 2026-12-19: one number
   * in place of the miles; a point is one or the other, never counted twice).
   */
  sails: number
  /** m in a good sailing wind (`GOOD_WIND_KN`), by the share of the points passed. */
  goodWind: number
  sailing: Sailing
  /** The forecast reaches to the arrival; else the passage is rated only in part and never suggested. */
  covered: boolean
}

export interface DepartureWindowDto {
  /** The first and last departure hour of a run of neighbouring hours alike in group, light and broken sea. */
  from: string
  to: string
  /** The best departure in it: the one a tap chooses. */
  best: string
}

/** A good sailing wind, mean kn rounded (owner's decision 2026-12-19: force 3 to 4, a cruising boat sails well). */
export const GOOD_WIND_KN = { min: 10, max: 16 } as const
/** A good sailing wind for this share of the way or more, and `IDEAL_SAILS` sailed, make an ideal sail. */
export const GOOD_WIND_SHARE = 1 / 2
/**
 * An ideal sail is sailed this share of the way or more (owner's decision 2026-12-19: "Ideal · sails 73 %" read as
 * a contradiction).
 */
export const IDEAL_SAILS = 0.8
/**
 * Sailed less than this share of the way, upwind or with too little wind for the rest, is a poor sail (owner's
 * decisions 2026-12-19: both count the same; under half, as a third on the wind is a normal cruise, not a poor one).
 */
export const POOR_SAILS = 0.5

/** Suggested windows at most. */
export const BEST_WINDOWS = 3

const SAILING_ORDER: Record<Sailing, number> = { ideal: 0, sailable: 1, poor: 2 }

/** Easy and Light (owner's decision 2026-12-19): they count the same and come before Sustained. */
const MILD = 2

/** Easy and Light first, then Sustained, Demanding, Dangerous; unrated last. */
const tier = (d: Pick<DepartureDto, 'level'>) => (d.level === null ? 9 : d.level <= MILD ? 0 : d.level)

export interface SuggestOptions {
  /**
   * Suggest only departures that arrive in daylight (default; owner's decision 2026-12-19: it depends on the route,
   * so the user chooses, per route in the browser). Those after sunset or dark stay in the list, never suggested.
   */
  daylightOnly: boolean
  /** Suggest only departures in daylight where the boat sets out (off by default: any hour counts). */
  departDaylight: boolean
}

export const DEFAULT_SUGGEST: SuggestOptions = { daylightOnly: true, departDaylight: false }

/**
 * Better first: Easy and Light, then each harder level; within that the sail (ideal, sailable, a poor sail), then a broken sea, then the most of the way sailed, then earlier. Easy and Light count the same. The light
 * at departure and arrival is no part of it (owner's decision 2026-12-19): the daylight filters decide that.
 */
export function compareDepartures(a: DepartureDto, b: DepartureDto): number {
  return (
    tier(a) - tier(b) ||
    SAILING_ORDER[a.sailing] - SAILING_ORDER[b.sailing] ||
    Number(a.broken) - Number(b.broken) ||
    b.sails - a.sails ||
    Date.parse(a.depart) - Date.parse(b.depart)
  )
}

/** Whether a departure may be suggested: the forecast reaches its arrival, and (when asked) it departs and arrives in daylight. */
export const suggestable = (d: DepartureDto, opts: SuggestOptions = DEFAULT_SUGGEST) =>
  d.covered && (!opts.daylightOnly || d.dark === 'day') && (!opts.departDaylight || !d.departDark)

/** How a passage sails, and the miles behind it (the departures' and the route card's, one rule). */
export interface SailingDto {
  sailing: Sailing
  /** m in a good sailing wind (`GOOD_WIND_KN`), by the share of the points passed. */
  goodWind: number
  /** m upwind (a beat), by the share of the points passed: short stretches too, unlike the alert. */
  upwind: number
  /** m with too little wind to sail, by the share of the points passed. */
  lightWind: number
  /**
   * The share of the way sailed, 0..1: neither upwind nor in too little wind (owner's decision 2026-12-19: one number
   * in place of the miles; a point is one or the other, never counted twice).
   */
  sails: number
}

/**
 * An ideal sail (`GOOD_WIND_KN` for `GOOD_WIND_SHARE` of the way and `IDEAL_SAILS` sailed), a poor one (less than
 * `POOR_SAILS` sailed), else sailable.
 */
export function sailingOf(p: Pick<Passage, 'points' | 'distance' | 'rating'>): SailingDto {
  // the points are evenly spaced along the route: their share is the share of the way. Each point is too little wind
  // or a beat or neither, as the rating's alerts see it (`sailingOf` in weather/rating.ts), so none counts twice; short
  // stretches count too, which the alerts leave out under 2 nm (owner's decision 2026-12-19: 10 nm of 100 becalmed
  // sails 90 %)
  const rated = p.points.filter((x) => x.weather?.windSpeed != null)
  let inBand = 0
  let beat = 0
  let calm = 0
  for (const x of rated) {
    const kn = Math.round(x.weather!.windSpeed! / KNOT)
    if (kn >= GOOD_WIND_KN.min && kn <= GOOD_WIND_KN.max) inBand++
    const how = windOnCourse(x.weather!, x.direction)
    if (how === 'light') calm++
    else if (how === 'beat') beat++
  }
  const share = (n: number) => (rated.length ? n / rated.length : 0)
  const goodWind = share(inBand) * p.distance
  const upwind = share(beat) * p.distance
  const lightWind = share(calm) * p.distance
  const sails = rated.length ? 1 - share(beat + calm) : 0
  const poor = rated.length > 0 && sails < POOR_SAILS
  const goodBand = rated.length > 0 && share(inBand) >= GOOD_WIND_SHARE
  const sailing: Sailing = poor ? 'poor' : goodBand && sails >= IDEAL_SAILS ? 'ideal' : 'sailable'
  return { sailing, goodWind, upwind, lightWind, sails }
}

/**
 * Every whole hour from `now` (the next whole hour, or the forecast's first) to the forecast's last, as a departure
 * at `speed` in the direction asked.
 */
export function departures(
  points: RoutePoint[],
  series: ForecastSeries,
  opts: { speed: number; reverse: boolean; now: number },
): DepartureDto[] {
  const first = series.times[0]?.getTime()
  const last = series.times.at(-1)?.getTime()
  if (first === undefined || last === undefined) return []
  const out: DepartureDto[] = []
  for (let t = Math.max(first, Math.ceil(opts.now / HOUR) * HOUR); t <= last; t += HOUR) {
    const p = passage(points, series, { depart: new Date(t), speed: opts.speed, reverse: opts.reverse, rateOnly: true })
    const setOut = p.points[0]?.position
    const { rating } = p
    const night = rating.warnings.find((w) => w.kind === 'darkArrival')
    const { sailing, goodWind, upwind, lightWind, sails } = sailingOf(p)
    out.push({
      depart: new Date(t).toISOString(),
      arrive: p.arrive.toISOString(),
      level: rating.level,
      dark: night ? (night.afterDusk ? 'dark' : 'sunset') : 'day',
      departDark: setOut ? darkAt(setOut.latitude, setOut.longitude, t).dark : false,
      broken: rating.broken,
      upwind,
      lightWind,
      goodWind,
      sailing,
      sails,
      covered: rating.level !== null && rating.coveredUntil === null,
    })
  }
  return out
}

/**
 * Runs of neighbouring suggestable departures alike in tier (Easy and Light together), sailing and broken sea, ranked by the best
 * departure in each; the best `n`.
 */
export function bestWindows(list: DepartureDto[], n = BEST_WINDOWS, opts: SuggestOptions = DEFAULT_SUGGEST): DepartureWindowDto[] {
  const runs: DepartureDto[][] = []
  let run: DepartureDto[] = []
  const alike = (a: DepartureDto, b: DepartureDto) =>
    Date.parse(b.depart) - Date.parse(a.depart) === HOUR && tier(a) === tier(b) && a.sailing === b.sailing && a.broken === b.broken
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
