import { KNOT } from '../tracks/params.ts'
import { darkAt } from './sun.ts'
import { isThunder } from './warnings.ts'

/**
 * How demanding a passage is, and its weather alerts (release 0.18, owner's decisions). Pure: the same samples
 * give the same answer, nothing stored. Routes use it now; tracks and the dashboard may later (0.19), so it
 * knows samples (where and when the boat is, the forecast there), not routes.
 *
 * The level follows OhMyWind's route complexity (its rules; their code is AGPL-3.0, this is ours). Each sample's
 * level is the stronger of a wind axis (sustained wind, whole knots, on Beaufort's edges: under 11 / 17 / 22 /
 * 28 / over, i.e. F4 / F5 / F6 / F7) and a sea axis (significant wave height, Douglas: under 0.5 / 1.25 / 2.5 /
 * 4 m / over), 1 easy … 5 dangerous, plus one (at most 5) where the sea there is broken: wind against tide or
 * short chop that is not following. The passage's level is its worst sample's, so the badge and the line agree
 * (0.18.1, owner's decision; 0.18 added the +1 for a broken sea anywhere to the worst axis anywhere, OhMyWind's
 * way). The numbers were tuned for a cruiser in 0.18.1 (sailor review, owner's decision; 0.18 used OhMyWind's
 * 10 / 15 / 20 / 25 kn, chop from 0.8 m, wind against tide from 10 kn over 1.5 kn). Gusts, thunder, heavy rain,
 * poor visibility and an arrival after dark are alerts only. For planning, not for navigation.
 */

const RAD = Math.PI / 180

/** Wind bands (kn): below the first = 1 calm, … , from the last = 5 very strong. */
export const WIND_BANDS_KN = [11, 17, 22, 28] as const
/** Sea bands (m, Douglas): below the first = 1 flat, … , from the last = 5 very rough. */
export const SEA_BANDS_M = [0.5, 1.25, 2.5, 4] as const
/** Wind from this (kn; F6, "strong breeze") is an alert. */
export const STRONG_WIND_KN = 22
/** Waves from this (m; Douglas "moderate" sea) are an alert; the web says "rough" from 2.5 m. */
export const MODERATE_SEA_M = 1.25
/**
 * Wind against tide: a wind from `windKn` with a current from `driftKn` (either line), the current flowing
 * at least AGAINST_TIDE_ANGLE from where the wind blows to. Against a breath of wind a current makes no steep
 * sea; a strong stream does it under less wind.
 */
export const AGAINST_TIDE = [
  { windKn: 15, driftKn: 1 },
  { windKn: 10, driftKn: 2 },
] as const
export const AGAINST_TIDE_ANGLE = 120 * RAD
/** Short chop: waves from this height (m) … */
export const CHOP_HEIGHT_M = 1
/** … steeper than this (height / peak period², m/s²); only with a peak period (a mean one is shorter). */
export const CHOP_STEEPNESS = 0.06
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
  /** Gusts only: the mean wind where the gusts peak (m/s; null where unknown), "Gusts up to 29 kn, wind 20 kn". */
  wind?: number | null
  /** darkArrival only (0.18.1): past civil dusk; false in the twilight after sunset ("Arrival after sunset"). */
  afterDusk?: boolean
  /** darkArrival only (0.18.1): the next sunrise, "dark until 08:07"; null in a polar night. */
  sunrise?: string | null
}

/**
 * What sets the passage's level (0.18.1, owner's decision after trying the first moment with it: that named a wind
 * the alerts and tiles did not show): every axis that reaches the level, with its worst value on the passage, so
 * the line agrees with the alerts ("up to 1.4 m") and the tiles. Where only a broken sea lifts the level there, the
 * axes one below it at those places, with the broken sea.
 */
export interface RatingSetByDto {
  /** The strongest sustained wind (m/s) where the wind sets the level; else null. */
  wind: number | null
  /** The highest significant wave (m) where the sea sets the level; else null. */
  waveHeight: number | null
  /** The broken sea that lifts the level, where no axis reaches it alone; else null. */
  broken: 'windAgainstTide' | 'shortChop' | null
}

export interface RatingDto {
  /**
   * 1 easy · 2 light · 3 sustained · 4 demanding · 5 dangerous; null without any forecast on the passage. The worst
   * sample's own level (0.18.1, owner's decision: the badge is the worst stretch of the line).
   */
  level: number | null
  /** What set the level; null with it. */
  setBy: RatingSetByDto | null
  windLevel: number | null
  seaLevel: number | null
  /** Wind against tide or short chop (not following) somewhere: one level added there. */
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
  const wind = v.windSpeed
  const drift = v.currentDrift
  return (
    AGAINST_TIDE.some((l) => wind >= l.windKn * KNOT && drift >= l.driftKn * KNOT) &&
    angleBetween(v.windDirection, v.currentSet) <= Math.PI - AGAINST_TIDE_ANGLE
  )
}

/**
 * Short chop: high and steep waves, by the peak period. Without one the rule is skipped: the mean period is
 * shorter and would make almost any wind sea "steep" (sailor review, 0.18.1).
 */
export function shortChop(v: RatingValues): boolean {
  const period = v.wavePeakPeriod
  if (v.waveHeight === null || period === null || period <= 0) return false
  return v.waveHeight >= CHOP_HEIGHT_M && v.waveHeight / (period * period) > CHOP_STEEPNESS
}

/** The course runs FOLLOWING_ANGLE or more off the wind (the wind and sea from astern). */
export const following = (v: RatingValues, course: number | null) =>
  course !== null && v.windDirection !== null && angleBetween(course, v.windDirection) >= FOLLOWING_ANGLE

export const gusty = (v: RatingValues) => v.windGust !== null && v.windGust >= GUST_KN * KNOT

interface SampleRating {
  level: number
  values: RatingValues
  wind: number | null
  sea: number | null
  /** The broken sea that adds one there (null where none, or at 5 already). */
  broken: 'windAgainstTide' | 'shortChop' | null
}

/** A sample's own level and why: the stronger axis, plus one (at most 5) for a broken sea there. */
function sampleRating(s: RatingSample): SampleRating | null {
  const v = s.weather
  if (!v) return null
  const wind = windLevel(v)
  const sea = seaLevel(v)
  if (wind === null && sea === null) return null
  const base = Math.max(wind ?? 1, sea ?? 1)
  const broken = base >= 5 ? null : againstTide(v) ? 'windAgainstTide' : shortChop(v) && !following(v, s.course) ? 'shortChop' : null
  return { level: base + (broken ? 1 : 0), values: v, wind, sea, broken }
}

/** What sets `level` over the samples' ratings; see RatingSetByDto. */
function setByOf(rated: Array<SampleRating | null>, level: number): RatingSetByDto {
  const at = rated.filter((x): x is SampleRating => x !== null && x.level === level)
  const worst = (xs: SampleRating[], value: (v: RatingValues) => number | null) =>
    xs.reduce<number | null>((m, x) => {
      const y = value(x.values)
      return y === null ? m : m === null ? y : Math.max(m, y)
    }, null)
  const wind = worst(at.filter((x) => x.wind === level), (v) => v.windSpeed)
  const waveHeight = worst(at.filter((x) => x.sea === level), (v) => v.waveHeight)
  if (wind !== null || waveHeight !== null) return { wind, waveHeight, broken: null }
  // only a broken sea lifts it: the axes one below at those places, and the broken sea (wind against tide first)
  return {
    wind: worst(at.filter((x) => x.wind === level - 1), (v) => v.windSpeed),
    waveHeight: worst(at.filter((x) => x.sea === level - 1), (v) => v.waveHeight),
    broken: at.some((x) => x.broken === 'windAgainstTide') ? 'windAgainstTide' : 'shortChop',
  }
}

/** A sample's own level (the line's colour there): its axes, plus one for a broken sea there. */
export const sampleLevel = (s: RatingSample): number | null => sampleRating(s)?.level ?? null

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
  { kind: 'sea', on: (v) => v.waveHeight !== null && v.waveHeight >= MODERATE_SEA_M, value: (v) => v.waveHeight, counts: () => true },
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
    let peakSample: RatingSample | null = null
    for (const s of run) {
      const x = rule.value?.(s.weather!) ?? null
      if (x !== null && (peak === null || (rule.lowest ? x < peak : x > peak))) {
        peak = x
        peakSample = s
      }
    }
    const first = run[0]!
    const last = run.at(-1)!
    const peakAt = peakSample?.ts ?? null
    out.push({
      kind: rule.kind,
      from: first.ts,
      to: last.ts,
      fromAlong: first.along,
      toAlong: last.along,
      peak,
      peakAt: peakAt ?? first.ts,
      counts: rule.counts(run),
      ...(rule.kind === 'gusts' ? { wind: (peakSample ?? first).weather!.windSpeed } : {}),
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
 * The order alerts are read in (0.18.1, sailor review, owner's decision): those that set or raise the level first,
 * then thunderstorms (never folded away), gusts, short chop from astern, rain, visibility, an arrival after dark;
 * within each by time.
 */
const ORDER: RatingWarningKind[] = ['thunder', 'gusts', 'shortChop', 'rain', 'visibility', 'darkArrival']
const importance = (w: RatingWarningDto) => (w.counts ? 0 : 1 + ORDER.indexOf(w.kind))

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
  // the worst stretch (the badge and the line agree, 0.18.1)
  const rated = samples.map(sampleRating)
  const level = max(rated.map((x) => x?.level ?? null))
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
        afterDusk: night.afterDusk,
        sunrise: night.sunrise === null ? null : new Date(night.sunrise).toISOString(),
      })
    }
  }
  warnings.sort((a, b) => importance(a) - importance(b) || Date.parse(a.from) - Date.parse(b.from))
  return {
    rating: { level, setBy: level === null ? null : setByOf(rated, level), windLevel: wind, seaLevel: sea, broken, coveredUntil, warnings },
    levels: rated.map((x) => x?.level ?? null),
  }
}
