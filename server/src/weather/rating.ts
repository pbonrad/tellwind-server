import { KNOT } from '../tracks/params.ts'
import { darkAt, lightOf } from './sun.ts'
import { isThunder } from './warnings.ts'

/**
 * How demanding a passage is, and its weather alerts (release 0.18, owner's decisions). Pure: the same samples
 * give the same answer, nothing stored. Routes use it now; tracks and the dashboard may later (0.19), so it
 * knows samples (where and when the boat is, the forecast there), not routes.
 *
 * The level follows OhMyWind's route complexity (its rules; their code is AGPL-3.0, this is ours). Each sample's
 * level is the stronger of a wind axis (sustained wind, whole knots, on Beaufort's edges: under 11 / 17 / 22 /
 * 28 / over, i.e. F4 / F5 / F6 / F7; or the gusts on bands 1.5 times as high, whichever is higher) and a sea axis (significant wave height, Douglas: under 0.5 / 1.25 / 2.5 /
 * 4 m / over), 1 easy … 5 dangerous, plus one (at most 5) where the sea there is broken: wind against tide or
 * short chop that is not following. The passage's level is its worst sample's, so the badge and the line agree
 * (0.18.1, owner's decision; 0.18 added the +1 for a broken sea anywhere to the worst axis anywhere, OhMyWind's
 * way). The numbers were tuned for a cruiser in 0.18.1 (sailor review, owner's decision; 0.18 used OhMyWind's
 * 10 / 15 / 20 / 25 kn, chop from 0.8 m, wind against tide from 10 kn over 1.5 kn). Gusts count since 0.19.1 (owner's
 * decision 2026-12-17: 12 kn gusting 27 is no "Light" day), on their own bands so that ordinary gusts (1.3 to 1.45
 * times the wind) leave the level alone and only squally ones raise it. Thunder, heavy rain,
 * poor visibility, an arrival after dark, a beat and too little wind to sail are alerts only. For planning, not
 * for navigation.
 */

const RAD = Math.PI / 180

/** Wind bands (kn): below the first = 1 calm, … , from the last = 5 very strong. */
export const WIND_BANDS_KN = [11, 17, 22, 28] as const
/**
 * Gust bands (kn): the wind bands times 1.5, rounded (0.19.1). Gusts from 26 kn are also the alert (GUST_KN), so a
 * gust alert always means level 3 or more there. The simulator showed that gusts on the wind's own bands would raise
 * 96 % of passages, a third of them by two levels.
 */
export const GUST_BANDS_KN = [17, 26, 33, 42] as const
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

/**
 * The wind on the course (owner's decisions 2026-12-17, after a route rated "Easy" that was a dead beat): the true
 * wind closer than BEAT_ANGLE to the bow cannot be sailed straight (a cruiser tacks through about 90°); up to
 * CLOSE_HAULED_ANGLE close-hauled, to FOLLOWING_ANGLE reaching, beyond downwind. Under LIGHT_WIND_KN (whole knots)
 * too light to sail, whatever the angle (7 since 2026-12-20, owner's decision: under 7 kn they motor). Alerts only: never the level, which stays about how strong wind and sea are.
 */
export const BEAT_ANGLE = 45 * RAD
export const CLOSE_HAULED_ANGLE = 60 * RAD
export const LIGHT_WIND_KN = 7
/**
 * A beat or a calm shorter than this (m, 2 nm) is no alert: the route's points are about a mile apart, so one point
 * at a bend would raise one. The summary counts every stretch.
 */
export const MIN_SAIL_RUN_M = 2 * 1852

export type Sailing = 'beat' | 'closeHauled' | 'reaching' | 'downwind' | 'light'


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
  | 'upwind'
  | 'lightWind'
  | 'strongCurrent'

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
  /** It sets or raises the level (wind, sea, wind against tide, short chop not following, gusts above the wind). */
  counts: boolean
  /** Gusts only: the mean wind where the gusts peak (m/s; null where unknown), "Gusts up to 29 kn, wind 20 kn". */
  wind?: number | null
  /** darkArrival only (0.18.1): past civil dusk; false in the twilight after sunset ("Arrival after sunset"). */
  afterDusk?: boolean
  /** darkArrival only: in the twilight before sunrise, not the one after sunset ("Arrival before sunrise"). */
  beforeSunrise?: boolean
  /** darkArrival only (0.18.1): the next sunrise, "dark until 08:07"; null in a polar night. */
  sunrise?: string | null
  /** upwind and lightWind only: the distance along the passage with it (m). */
  distance?: number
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
  /** The strongest gust (m/s) where the gusts set the level (0.19.1); else null. */
  gust: number | null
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
  /** The wind axis at its worst: the sustained wind's level or the gusts', whichever is higher (0.19.1). */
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
export const gustLevel = (v: RatingValues) => (v.windGust === null ? null : band(Math.round(v.windGust / KNOT), GUST_BANDS_KN))
/** The wind axis: the sustained wind's level or the gusts', whichever is higher (0.19.1). */
export const windAxis = (v: RatingValues) => {
  const w = windLevel(v)
  const g = gustLevel(v)
  return w === null ? g : g === null ? w : Math.max(w, g)
}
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

/** Too little wind to sail (whole knots, as shown). */
export const lightWind = (v: RatingValues) => v.windSpeed !== null && Math.round(v.windSpeed / KNOT) < LIGHT_WIND_KN

/** The wind's angle off the bow (rad, 0..π); null where the wind's direction or the course is missing. */
export const offTheBow = (v: RatingValues, course: number | null) =>
  course === null || v.windDirection === null ? null : angleBetween(course, v.windDirection)

/** How the boat has the wind there: too light first, then by the angle off the bow; null where unknown. */
export function sailingOf(v: RatingValues, course: number | null): Sailing | null {
  if (lightWind(v)) return 'light'
  if (v.windSpeed === null) return null
  const a = offTheBow(v, course)
  if (a === null) return null
  // by whole degrees, as the page shows the angle (the edges rounded too: 60 · RAD / RAD is not quite 60)
  const deg = Math.round(a / RAD)
  const edge = (x: number) => Math.round(x / RAD)
  return deg < edge(BEAT_ANGLE) ? 'beat' : deg <= edge(CLOSE_HAULED_ANGLE) ? 'closeHauled' : deg <= edge(FOLLOWING_ANGLE) ? 'reaching' : 'downwind'
}

/**
 * The stretch of the passage each sample stands for (m): from half way to the sample before to half way to the
 * next (the route line's colours split the same way, web planned/routeWeather.ts).
 */
export function stretches(samples: RatingSample[]): number[] {
  return samples.map((s, i) => {
    const before = i > 0 ? (samples[i - 1]!.along + s.along) / 2 : s.along
    const after = i < samples.length - 1 ? (samples[i + 1]!.along + s.along) / 2 : s.along
    return Math.max(0, after - before)
  })
}


interface SampleRating {
  level: number
  values: RatingValues
  wind: number | null
  gust: number | null
  sea: number | null
  /** The broken sea that adds one there (null where none, or at 5 already). */
  broken: 'windAgainstTide' | 'shortChop' | null
}

/** A sample's own level and why: the stronger axis (wind or gusts, sea), plus one (at most 5) for a broken sea there. */
function sampleRating(s: RatingSample): SampleRating | null {
  const v = s.weather
  if (!v) return null
  const wind = windLevel(v)
  const gust = gustLevel(v)
  const sea = seaLevel(v)
  if (wind === null && gust === null && sea === null) return null
  const base = Math.max(wind ?? 1, gust ?? 1, sea ?? 1)
  const broken = base >= 5 ? null : againstTide(v) ? 'windAgainstTide' : shortChop(v) && !following(v, s.course) ? 'shortChop' : null
  return { level: base + (broken ? 1 : 0), values: v, wind, gust, sea, broken }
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
  const gust = worst(at.filter((x) => x.gust === level), (v) => v.windGust)
  const waveHeight = worst(at.filter((x) => x.sea === level), (v) => v.waveHeight)
  if (wind !== null || gust !== null || waveHeight !== null) return { wind, gust, waveHeight, broken: null }
  // only a broken sea lifts it: the axes one below at those places, and the broken sea (wind against tide first)
  return {
    wind: worst(at.filter((x) => x.wind === level - 1), (v) => v.windSpeed),
    gust: worst(at.filter((x) => x.gust === level - 1), (v) => v.windGust),
    waveHeight: worst(at.filter((x) => x.sea === level - 1), (v) => v.waveHeight),
    broken: at.some((x) => x.broken === 'windAgainstTide') ? 'windAgainstTide' : 'shortChop',
  }
}

/** A sample's own level (the line's colour there): its axes, plus one for a broken sea there. */
export const sampleLevel = (s: RatingSample): number | null => sampleRating(s)?.level ?? null

interface Rule {
  kind: RatingWarningKind
  on: (v: RatingValues, s: RatingSample) => boolean
  value?: (v: RatingValues, s: RatingSample) => number | null
  /** The peak is the lowest value. */
  lowest?: boolean
  counts: (run: RatingSample[]) => boolean
  /** The run's own fields (distance) from its samples and their stretches (m); null: no alert. */
  extra?: (run: RatingSample[], lengths: number[]) => Partial<RatingWarningDto> | null
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
/** The distance of a run; runs shorter than MIN_SAIL_RUN_M are no alert (null). */
const sailRun = (lengths: number[]): number | null => {
  const d = sum(lengths)
  return d >= MIN_SAIL_RUN_M ? d : null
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
  // counts where the gusts raise a place's level above its sustained wind and its sea (0.19.1)
  { kind: 'gusts', on: gusty, value: (v) => v.windGust, counts: (run) => run.some((s) => (gustLevel(s.weather!) ?? 0) > Math.max(windLevel(s.weather!) ?? 1, seaLevel(s.weather!) ?? 1)) },
  { kind: 'thunder', on: (v) => isThunder(v.conditionId), counts: () => false },
  { kind: 'rain', on: (v) => v.rain1h !== null && v.rain1h >= HEAVY_RAIN_MM, value: (v) => v.rain1h, counts: () => false },
  {
    kind: 'upwind',
    on: (v, s) => sailingOf(v, s.course) === 'beat',
    value: (v, s) => offTheBow(v, s.course),
    lowest: true,
    counts: () => false,
    extra: (_run, lengths) => {
      const distance = sailRun(lengths)
      return distance === null ? null : { distance }
    },
  },
  {
    kind: 'lightWind',
    on: lightWind,
    value: (v) => v.windSpeed,
    lowest: true,
    counts: () => false,
    extra: (_run, lengths) => {
      const distance = sailRun(lengths)
      return distance === null ? null : { distance }
    },
  },
  {
    kind: 'visibility',
    on: (v) => v.visibility !== null && v.visibility < POOR_VISIBILITY_M,
    value: (v) => v.visibility,
    lowest: true,
    counts: () => false,
  },
]

/** One warning per unbroken run of samples where a rule holds (samples beyond the forecast break a run). */
function runsOf(samples: RatingSample[], rule: Rule, lengths: number[]): RatingWarningDto[] {
  const out: RatingWarningDto[] = []
  let run: number[] = []
  const close = () => {
    if (!run.length) return
    const at = run.map((i) => samples[i]!)
    const extra = rule.extra ? rule.extra(at, run.map((i) => lengths[i]!)) : {}
    if (extra === null) {
      run = []
      return
    }
    let peak: number | null = null
    let peakSample: RatingSample | null = null
    for (const s of at) {
      const x = rule.value?.(s.weather!, s) ?? null
      if (x !== null && (peak === null || (rule.lowest ? x < peak : x > peak))) {
        peak = x
        peakSample = s
      }
    }
    const first = at[0]!
    const last = at.at(-1)!
    const peakAt = peakSample?.ts ?? null
    out.push({
      kind: rule.kind,
      from: first.ts,
      to: last.ts,
      fromAlong: first.along,
      toAlong: last.along,
      peak,
      peakAt: peakAt ?? first.ts,
      counts: rule.counts(at),
      ...(rule.kind === 'gusts' ? { wind: (peakSample ?? first).weather!.windSpeed } : {}),
      ...extra,
    })
    run = []
  }
  samples.forEach((s, i) => {
    if (s.weather && rule.on(s.weather, s)) run.push(i)
    else close()
  })
  close()
  return out
}

/**
 * The order alerts are read in (0.18.1, sailor review, owner's decision): those that set or raise the level first,
 * then thunderstorms (never folded away), a current as strong as the boat (2026-12-27), a beat (2026-12-17: the question "can I sail it?" right after them), gusts,
 * too little wind, short chop from astern, rain, visibility, an arrival after dark; within each by time.
 */
const ORDER: RatingWarningKind[] = ['thunder', 'strongCurrent', 'upwind', 'gusts', 'lightWind', 'shortChop', 'rain', 'visibility', 'darkArrival']
const importance = (w: RatingWarningDto) => (w.counts ? 0 : 1 + ORDER.indexOf(w.kind))

/**
 * The level and alerts over a passage's samples (in order), and each sample's own level. `arrival`: when and
 * where the boat arrives, for the darkness alert (needs no forecast). `against`: where the current is as strong as the
 * boat (planned/pace.ts), an alert that never counts in the level.
 */
export function rate(
  samples: RatingSample[],
  arrival?: { ts: string; along: number; latitude: number; longitude: number },
  against?: Pick<RatingWarningDto, 'from' | 'to' | 'fromAlong' | 'toAlong'> | null,
): { rating: RatingDto; levels: Array<number | null> } {
  const covered = samples.filter((s) => s.weather)
  const max = (xs: Array<number | null>) => xs.reduce<number | null>((m, x) => (x === null ? m : m === null ? x : Math.max(m, x)), null)
  const wind = max(covered.map((s) => windAxis(s.weather!)))
  const sea = max(covered.map((s) => seaLevel(s.weather!)))
  const broken = covered.some((s) => againstTide(s.weather!) || (shortChop(s.weather!) && !following(s.weather!, s.course)))
  // the worst stretch (the badge and the line agree, 0.18.1)
  const rated = samples.map(sampleRating)
  const level = max(rated.map((x) => x?.level ?? null))
  const lastCovered = covered.at(-1)
  const coveredUntil = lastCovered && samples.at(-1)!.weather === null ? lastCovered.ts : null

  const lengths = stretches(samples)
  const warnings = RULES.flatMap((r) => runsOf(samples, r, lengths))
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
        beforeSunrise: lightOf(night, at) === 'sunrise',
        sunrise: night.sunrise === null ? null : new Date(night.sunrise).toISOString(),
      })
    }
  }
  if (against) warnings.push({ kind: 'strongCurrent', ...against, peak: null, peakAt: null, counts: false })
  warnings.sort((a, b) => importance(a) - importance(b) || Date.parse(a.from) - Date.parse(b.from))
  return {
    rating: { level, setBy: level === null ? null : setByOf(rated, level), windLevel: wind, seaLevel: sea, broken, coveredUntil, warnings },
    levels: rated.map((x) => x?.level ?? null),
  }
}
