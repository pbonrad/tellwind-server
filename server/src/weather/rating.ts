import { KNOT } from '../tracks/params.ts'
import { darkAt } from './sun.ts'
import { isThunder } from './warnings.ts'

/**
 * How demanding a passage is, and its weather alerts (release 0.18, owner's decisions). Pure: the same samples
 * give the same answer, nothing stored. Routes use it now; tracks and the dashboard may later (0.19), so it
 * knows samples (where and when the boat is, the forecast there), not routes.
 *
 * The level follows OhMyWind's route complexity (numbers and rules only; their code is AGPL-3.0, this is
 * ours): the stronger of a wind axis (strongest sustained wind, whole knots: under 10 / 15 / 20 / 25 / over)
 * and a sea axis (highest significant wave, Douglas: under 0.5 / 1.25 / 2.5 / 4 m / over), 1 easy …
 * 5 dangerous, plus one level (at most 5, once) for a broken sea: wind against tide or short chop that is not
 * following. Gusts, thunder, heavy rain, poor visibility and an arrival after dark are alerts only. For
 * planning, not for navigation.
 */

const RAD = Math.PI / 180

/** Wind bands (kn): below the first = 1 calm, … , from the last = 5 very strong. */
export const WIND_BANDS_KN = [10, 15, 20, 25] as const
/** Sea bands (m, Douglas): below the first = 1 flat, … , from the last = 5 very rough. */
export const SEA_BANDS_M = [0.5, 1.25, 2.5, 4] as const
/** Wind from this (kn; the "strong" band) is an alert. */
export const STRONG_WIND_KN = 20
/** Waves from this (m; "moderate" sea) are an alert. */
export const ROUGH_SEA_M = 1.25
/** Wind against tide: a current from this speed (kn) … */
export const AGAINST_TIDE_DRIFT_KN = 1.5
/** … flowing at least this far (rad) from where the wind blows to … */
export const AGAINST_TIDE_ANGLE = 120 * RAD
/** … under a wind from this speed (kn): against a breath of wind a current makes no steep sea. */
export const AGAINST_TIDE_WIND_KN = 10
/** Short chop: waves from this height (m) … */
export const CHOP_HEIGHT_M = 0.8
/** … steeper than this (height / peak period², m/s²). */
export const CHOP_STEEPNESS = 0.05
/** Chop counts as following (alert, no extra level) where the course runs at least this far (rad) off the wind. */
export const FOLLOWING_ANGLE = 120 * RAD
/** Gusts from this speed (kn) are an alert under way (the boat's moored gust setting is not used here). */
export const GUST_KN = 26
/** Rain (mm in an hour) from this is an alert. */
export const HEAVY_RAIN_MM = 4
/** Visibility below this (m, 1 nm) is an alert. */
export const POOR_VISIBILITY_M = 1852

/** The forecast values the rating reads (Signal K units); a route's `RouteWeatherValuesDto` has them. */
export interface RatingValues {
  windSpeed: number | null
  /** Where the wind comes from (rad). */
  windDirection: number | null
  windGust: number | null
  waveHeight: number | null
  wavePeriod: number | null
  wavePeakPeriod: number | null
  currentDrift: number | null
  /** Where the current flows to (rad). */
  currentSet: number | null
  rain1h: number | null
  visibility: number | null
  conditionId: number | null
}

/** Where and when the boat is, in order along the passage, and the forecast there (null beyond it). */
export interface RatingSample {
  ts: string
  /** m from the departure */
  along: number
  /** The direction sailed there (rad). */
  course: number | null
  weather: RatingValues | null
}

export type RatingWarningKind =
  | 'wind'
  | 'sea'
  | 'windAgainstTide'
  | 'shortChop'
  | 'gusts'
  | 'thunder'
  | 'rain'
  | 'visibility'
  | 'darkArrival'

export interface RatingWarningDto {
  kind: RatingWarningKind
  /** The first and last sample with it (a stretch of the passage); departure = arrival for `darkArrival`. */
  from: string
  to: string
  fromAlong: number
  toAlong: number
  /** The strongest value there (Signal K units; the lowest for `visibility`); null for thunder and darkness. */
  peak: number | null
  /** When that value is reached; for `darkArrival` the sunset before the arrival (null in a polar night). */
  peakAt: string | null
  /** It sets or raises the level (wind, sea, wind against tide, short chop not following). */
  counts: boolean
}

export interface RatingDto {
  /** 1 easy · 2 moderate · 3 sustained · 4 demanding · 5 dangerous; null without any forecast on the passage. */
  level: number | null
  windLevel: number | null
  seaLevel: number | null
  /** Wind against tide or short chop (not following) somewhere: one level added. */
  broken: boolean
  /** The last sample with a forecast, where the forecast ends before the arrival; else null. */
  coveredUntil: string | null
  warnings: RatingWarningDto[]
}

/** The smaller angle between two directions (rad). */
export const angleBetween = (a: number, b: number) => {
  const d = Math.abs((((a - b) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))
  return d > Math.PI ? 2 * Math.PI - d : d
}

const band = (value: number, bands: readonly number[]) => 1 + bands.filter((b) => value >= b).length

export const windLevel = (v: RatingValues) => (v.windSpeed === null ? null : band(Math.round(v.windSpeed / KNOT), WIND_BANDS_KN))
export const seaLevel = (v: RatingValues) => (v.waveHeight === null ? null : band(v.waveHeight, SEA_BANDS_M))

/** Wind against tide: the current flows against where the wind blows to (the wind comes from where it flows to). */
export function againstTide(v: RatingValues): boolean {
  if (v.windSpeed === null || v.windDirection === null || v.currentDrift === null || v.currentSet === null) return false
  return (
    v.windSpeed >= AGAINST_TIDE_WIND_KN * KNOT &&
    v.currentDrift >= AGAINST_TIDE_DRIFT_KN * KNOT &&
    angleBetween(v.windDirection, v.currentSet) <= Math.PI - AGAINST_TIDE_ANGLE
  )
}

/** Short chop: high and steep waves; the peak period, else the mean one (shorter: errs towards warning). */
export function shortChop(v: RatingValues): boolean {
  const period = v.wavePeakPeriod ?? v.wavePeriod
  if (v.waveHeight === null || period === null || period <= 0) return false
  return v.waveHeight >= CHOP_HEIGHT_M && v.waveHeight / (period * period) > CHOP_STEEPNESS
}

/** The course runs FOLLOWING_ANGLE or more off the wind (the wind and sea from astern). */
export const following = (v: RatingValues, course: number | null) =>
  course !== null && v.windDirection !== null && angleBetween(course, v.windDirection) >= FOLLOWING_ANGLE

export const gusty = (v: RatingValues) => v.windGust !== null && v.windGust >= GUST_KN * KNOT

/** A sample's own level (the line's colour there): its axes, plus one for a broken sea there. */
export function sampleLevel(s: RatingSample): number | null {
  const v = s.weather
  if (!v) return null
  const w = windLevel(v)
  const sea = seaLevel(v)
  if (w === null && sea === null) return null
  const broken = againstTide(v) || (shortChop(v) && !following(v, s.course))
  return Math.min(5, Math.max(w ?? 1, sea ?? 1) + (broken ? 1 : 0))
}

interface Rule {
  kind: RatingWarningKind
  on: (v: RatingValues, s: RatingSample) => boolean
  value?: (v: RatingValues) => number | null
  /** The peak is the lowest value. */
  lowest?: boolean
  counts: (run: RatingSample[]) => boolean
}

const RULES: Rule[] = [
  { kind: 'wind', on: (v) => v.windSpeed !== null && Math.round(v.windSpeed / KNOT) >= STRONG_WIND_KN, value: (v) => v.windSpeed, counts: () => true },
  { kind: 'sea', on: (v) => v.waveHeight !== null && v.waveHeight >= ROUGH_SEA_M, value: (v) => v.waveHeight, counts: () => true },
  { kind: 'windAgainstTide', on: againstTide, value: (v) => v.currentDrift, counts: () => true },
  {
    kind: 'shortChop',
    on: shortChop,
    value: (v) => v.waveHeight,
    counts: (run) => run.some((s) => !following(s.weather!, s.course)),
  },
  { kind: 'gusts', on: gusty, value: (v) => v.windGust, counts: () => false },
  { kind: 'thunder', on: (v) => isThunder(v.conditionId), counts: () => false },
  { kind: 'rain', on: (v) => v.rain1h !== null && v.rain1h >= HEAVY_RAIN_MM, value: (v) => v.rain1h, counts: () => false },
  {
    kind: 'visibility',
    on: (v) => v.visibility !== null && v.visibility < POOR_VISIBILITY_M,
    value: (v) => v.visibility,
    lowest: true,
    counts: () => false,
  },
]

/** One warning per unbroken run of samples where a rule holds (samples beyond the forecast break a run). */
function runsOf(samples: RatingSample[], rule: Rule): RatingWarningDto[] {
  const out: RatingWarningDto[] = []
  let run: RatingSample[] = []
  const close = () => {
    if (!run.length) return
    let peak: number | null = null
    let peakAt: string | null = null
    for (const s of run) {
      const x = rule.value?.(s.weather!) ?? null
      if (x !== null && (peak === null || (rule.lowest ? x < peak : x > peak))) {
        peak = x
        peakAt = s.ts
      }
    }
    const first = run[0]!
    const last = run.at(-1)!
    out.push({
      kind: rule.kind,
      from: first.ts,
      to: last.ts,
      fromAlong: first.along,
      toAlong: last.along,
      peak,
      peakAt: peakAt ?? first.ts,
      counts: rule.counts(run),
    })
    run = []
  }
  for (const s of samples) {
    if (s.weather && rule.on(s.weather, s)) run.push(s)
    else close()
  }
  close()
  return out
}

/**
 * The level and alerts over a passage's samples (in order), and each sample's own level. `arrival`: when and
 * where the boat arrives, for the darkness alert (needs no forecast).
 */
export function rate(
  samples: RatingSample[],
  arrival?: { ts: string; along: number; latitude: number; longitude: number },
): { rating: RatingDto; levels: Array<number | null> } {
  const covered = samples.filter((s) => s.weather)
  const max = (xs: Array<number | null>) => xs.reduce<number | null>((m, x) => (x === null ? m : m === null ? x : Math.max(m, x)), null)
  const wind = max(covered.map((s) => windLevel(s.weather!)))
  const sea = max(covered.map((s) => seaLevel(s.weather!)))
  const broken = covered.some((s) => againstTide(s.weather!) || (shortChop(s.weather!) && !following(s.weather!, s.course)))
  const base = max([wind, sea])
  const level = base === null ? null : Math.min(5, base + (broken ? 1 : 0))
  const lastCovered = covered.at(-1)
  const coveredUntil = lastCovered && samples.at(-1)!.weather === null ? lastCovered.ts : null

  const warnings = RULES.flatMap((r) => runsOf(samples, r))
  if (arrival) {
    const at = Date.parse(arrival.ts)
    const night = darkAt(arrival.latitude, arrival.longitude, at)
    if (night.dark) {
      warnings.push({
        kind: 'darkArrival',
        from: arrival.ts,
        to: arrival.ts,
        fromAlong: arrival.along,
        toAlong: arrival.along,
        peak: null,
        peakAt: night.sunset === null ? null : new Date(night.sunset).toISOString(),
        counts: false,
      })
    }
  }
  warnings.sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
  return {
    rating: { level, windLevel: wind, seaLevel: sea, broken, coveredUntil, warnings },
    levels: samples.map(sampleLevel),
  }
}
