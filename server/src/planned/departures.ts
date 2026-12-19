import { KNOT } from '../tracks/params.ts'
import type { ForecastSeries } from '../weather/provider.ts'
import { darkAt } from '../weather/sun.ts'
import { passage, type RoutePoint } from './weather.ts'

/**
 * The best departures along a planned route (2026-12-19, owner's decisions): every whole hour of the forecast
 * rated as a departure, over the forecast the route already holds (no further call), so the route page can show
 * them all at once (a strip by level) with a few suggested windows. The level says how demanding a passage is and is
 * never changed here; how well it sails is a choice of its own (owner's decisions): Easy and Light passages in a good
 * sailing wind first (`GOOD_WIND_KN` for `GOOD_WIND_SHARE` of the way), then Easy and Light ones in light airs, then
 * Easy and Light ones that are a poor sail (upwind and too little wind together for `POOR_SAIL_SHARE` of the way or
 * more: you can't sail properly in either), then Sustained, Demanding, Dangerous. Easy and Light count the same within
 * a group (a sailor prefers force 4 to force 2). Then arriving in daylight, no wind against tide or short chop, the
 * fewest miles upwind or in too little wind, the earlier. Any hour counts, night departures too. For planning, not for
 * navigation. Pure.
 */

const HOUR = 3_600_000

/** Arriving in daylight, in the twilight after sunset, or after dark (the rating's `darkArrival`). */
export type ArrivalLight = 'day' | 'sunset' | 'dark'

/** How the passage sails: a good sailing wind, light airs, or a poor sail (upwind or too little wind). */
export type Sailing = 'good' | 'light' | 'poor'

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
  /** m sailed upwind (the `upwind` alert's distance: every run's together). */
  upwind: number
  /** m with too little wind to sail (the `lightWind` alert's distance: every run's together). */
  lightWind: number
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
/** A good sailing wind for this share of the way or more makes a good sail. */
export const GOOD_WIND_SHARE = 1 / 2
/**
 * Upwind and too little wind over this share of the way make a poor sail (owner's decisions 2026-12-19: both count
 * the same, you can't sail properly in either).
 */
export const POOR_SAIL_SHARE = 1 / 3

/** Suggested windows at most. */
export const BEST_WINDOWS = 3

const LIGHT_ORDER: Record<ArrivalLight, number> = { day: 0, sunset: 1, dark: 2 }
const SAILING_ORDER: Record<Sailing, number> = { good: 0, light: 1, poor: 2 }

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
 * Better first: Easy and Light, then each harder level; within that the sail (a good sailing wind, light airs, a poor
 * sail), then the light at the arrival, then a broken sea, then the miles upwind or becalmed, then earlier. Easy and
 * Light count the same.
 */
export function compareDepartures(a: DepartureDto, b: DepartureDto): number {
  return (
    tier(a) - tier(b) ||
    SAILING_ORDER[a.sailing] - SAILING_ORDER[b.sailing] ||
    LIGHT_ORDER[a.dark] - LIGHT_ORDER[b.dark] ||
    Number(a.broken) - Number(b.broken) ||
    a.upwind + a.lightWind - (b.upwind + b.lightWind) ||
    Date.parse(a.depart) - Date.parse(b.depart)
  )
}

/** Whether a departure may be suggested: the forecast reaches its arrival, and (when asked) it departs and arrives in daylight. */
export const suggestable = (d: DepartureDto, opts: SuggestOptions = DEFAULT_SUGGEST) =>
  d.covered && (!opts.daylightOnly || d.dark === 'day') && (!opts.departDaylight || !d.departDark)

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
    // every run's distance, as the alert adds them up (mergeAlerts in the web app): the first run alone told
    // 4.3 nm where the alert said 25.8 nm
    const miles = (kind: 'upwind' | 'lightWind') =>
      rating.warnings.reduce((m, w) => (w.kind === kind ? m + (w.distance ?? 0) : m), 0)
    const lightWind = miles('lightWind')
    const upwind = miles('upwind')
    // the points are evenly spaced along the route: their share is the share of the way
    const rated = p.points.filter((x) => x.weather?.windSpeed != null)
    const inBand = rated.filter((x) => {
      const kn = Math.round(x.weather!.windSpeed! / KNOT)
      return kn >= GOOD_WIND_KN.min && kn <= GOOD_WIND_KN.max
    }).length
    const goodWind = rated.length ? (inBand / rated.length) * p.distance : 0
    const poor = p.distance > 0 && upwind + lightWind >= POOR_SAIL_SHARE * p.distance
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
      sailing: poor ? 'poor' : p.distance > 0 && goodWind >= GOOD_WIND_SHARE * p.distance ? 'good' : 'light',
      covered: rating.level !== null && rating.coveredUntil === null,
    })
  }
  return out
}

/**
 * Runs of neighbouring covered departures alike in tier (Easy and Light together), sailing, light at the arrival and broken sea, ranked by the best
 * departure in each; the best `n`.
 */
export function bestWindows(list: DepartureDto[], n = BEST_WINDOWS, opts: SuggestOptions = DEFAULT_SUGGEST): DepartureWindowDto[] {
  const runs: DepartureDto[][] = []
  let run: DepartureDto[] = []
  const alike = (a: DepartureDto, b: DepartureDto) =>
    Date.parse(b.depart) - Date.parse(a.depart) === HOUR && tier(a) === tier(b) && a.sailing === b.sailing && a.dark === b.dark && a.broken === b.broken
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
