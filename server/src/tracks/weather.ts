import type { Pool } from '../db.ts'
import { fixesAlong, lastAtOrBefore, type WeatherDto } from '../api/queries.ts'
import { getSeries, type SeriesDto } from '../api/series.ts'
import { between, harbourTide, TIDE_WINDOW_HOURS, type HarbourTideDto, type RouteWeatherValuesDto } from '../planned/weather.ts'
import { rate, stretches, type RatingDto } from '../weather/rating.ts'
import { sailIndexOver, type SailIndexDto } from '../planned/departures.ts'
import { haversine } from './geo.ts'
import type { WeatherService } from '../weather/provider.ts'
import { MARINE_FROM } from '../openmeteo.ts'

/**
 * A track's weather like a route's (release 0.20, owner's decisions 2026-12-18): the level, the alerts and the topics
 * over the time the boat was out, from what it recorded and the weather stored with the track. The wind is the
 * boat's where it measured one (TWS, its highest TWS in the interval as the gust, TWD), elsewhere the model's; every
 * other value is the model's (Open-Meteo; the plugin records no air, rain or sea). Computed on each request, never
 * stored; the harbours' high and low water are cached (the past does not change). Not for navigation.
 */

const HOUR = 3_600_000
const TAU = 2 * Math.PI
/** Chart points over the track: the records as they are up to this many, else buckets (like the History charts). */
export const TRACK_WEATHER_POINTS = 300
/** Observations further apart than this are not interpolated between (a gap without weather). */
export const MAX_GAP_MS = 3 * HOUR
/** Outside two observations close enough, the nearest one within this. */
export const NEAREST_MS = 1.5 * HOUR

export const PATHS = {
  tws: 'environment.wind.speedTrue',
  twd: 'environment.wind.directionTrue',
  twa: 'environment.wind.angleTrueWater',
  cog: 'navigation.courseOverGroundTrue',
  heading: 'navigation.headingTrue',
} as const

export interface TrackWeatherSampleDto {
  ts: string
  /** Always `passage`: a track has no hours before or after (the shape of a route's sample, so the web shares code). */
  phase: 'passage'
  /** m sailed from the track's start */
  along: number
  position: { latitude: number; longitude: number }
  /** rad: the course over ground there (or towards the next fix) */
  direction: number
  weather: RouteWeatherValuesDto | null
  /** The rating's level there (1 … 5), the line's colour; null without wind and sea. */
  level: number | null
  /** Where `weather`'s wind comes from: the boat's instruments or the model; null without any wind. */
  windSource: 'boat' | 'model' | null
  /** The model's wind where the boat measured its own (the chart's faint line); else null. */
  model: { windSpeed: number | null; windGust: number | null; windDirection: number | null } | null
  /** The true wind angle the boat measured (rad, starboard positive); null without. */
  twa: number | null
}

export interface TrackWeatherDto {
  depart: string
  arrive: string
  ended: boolean
  distance: number
  timeline: TrackWeatherSampleDto[]
  harbourTides: { departure: HarbourTideDto | null; arrival: HarbourTideDto | null }
  rating: RatingDto
  /** The track's Sail index, as a route's (owner's decision 2026-12-20); null without a level or any wind. */
  sailIndex: SailIndexDto | null
  /** The weather services the stored weather came from (for the credit). */
  sources: Array<WeatherDto['source']>
  simulated: boolean
}

/** What a track's weather is worked out from (a track detail, owner's or shared, has it). */
export interface TrackForWeather {
  start: { ts: string; position: { latitude: number; longitude: number } }
  end: { ts: string; position: { latitude: number; longitude: number } }
  ended: boolean
  distance: number
  /** Oldest first, hidden ranges already left out. */
  weather: WeatherDto[]
}

/** A stored observation as the values a route's sample carries (rain and snow together, no chance of rain). */
export function observationValues(w: WeatherDto): RouteWeatherValuesDto {
  return {
    ts: w.observedAt,
    temperature: w.temperature,
    feelsLike: w.feelsLike,
    windSpeed: w.windSpeed,
    windDirection: w.windDirection,
    windGust: w.windGust,
    precipitation: null,
    rain1h: w.rain1h === null && w.snow1h === null ? null : (w.rain1h ?? 0) + (w.snow1h ?? 0),
    conditionId: w.conditionId,
    description: w.description ?? w.condition,
    icon: w.icon,
    visibility: w.visibility,
    waveHeight: w.waves?.height ?? null,
    waveDirection: w.waves?.direction ?? null,
    wavePeriod: w.waves?.period ?? null,
    wavePeakPeriod: w.waves?.peakPeriod ?? null,
    currentDrift: w.waterCurrent?.drift ?? null,
    currentSet: w.waterCurrent?.set ?? null,
    seaLevel: w.seaLevel,
  }
}

/**
 * The model's weather at `t` (ms): between the observations around it where they lie at most MAX_GAP_MS apart, else
 * the nearest within NEAREST_MS, else null. `times` sorted, the observations' snapshot times. Pure.
 */
export function modelAt(times: number[], values: RouteWeatherValuesDto[], t: number): RouteWeatherValuesDto | null {
  const i = lastAtOrBefore(times, t)
  const [a, b] = [i >= 0 ? i : null, i + 1 < times.length ? i + 1 : null]
  if (a !== null && b !== null && times[b]! - times[a]! <= MAX_GAP_MS) {
    const span = times[b]! - times[a]!
    return span > 0 ? between(values[a]!, values[b]!, (t - times[a]!) / span) : values[a]!
  }
  const near = [a, b].filter((k): k is number => k !== null).sort((x, y) => Math.abs(times[x]! - t) - Math.abs(times[y]! - t))[0]
  return near !== undefined && Math.abs(times[near]! - t) <= NEAREST_MS ? values[near]! : null
}

const norm = (a: number) => ((a % TAU) + TAU) % TAU

/** How far (m) either side of a sample its course made good reaches: 2 nm, longer than most tacks. */
export const MADE_GOOD_M = 2 * 1852
/** Under this (m) between the reach's ends the boat went round in a small space: its own course there instead. */
export const MADE_GOOD_MIN_M = 0.25 * 1852

/**
 * The course made good at each sample (rad): from the sample `MADE_GOOD_M` back along the track to the one as far
 * ahead (as far as the track goes). What the rating measures the wind against on a track (owner's decision
 * 2026-12-20), as a route's line: a beat sailed by tacking steers about 45° off the wind, but makes good into it, so
 * against each sample's own course it would read as close-hauled. `along` ascending. Pure.
 */
export function madeGood(samples: Array<{ along: number; position: { latitude: number; longitude: number }; direction: number }>): number[] {
  let back = 0
  let ahead = 0
  return samples.map((s, i) => {
    while (samples[back]!.along < s.along - MADE_GOOD_M) back++
    if (ahead < i) ahead = i
    while (ahead + 1 < samples.length && samples[ahead + 1]!.along <= s.along + MADE_GOOD_M) ahead++
    const [a, b] = [samples[back]!.position, samples[ahead]!.position]
    if (haversine({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude }) < MADE_GOOD_MIN_M) return s.direction
    return bearing([a.latitude, a.longitude], [b.latitude, b.longitude])
  })
}

/** The bearing from one fix to another (rad, true). */
function bearing(a: [number, number], b: [number, number]): number {
  const RAD = Math.PI / 180
  const [la1, la2] = [a[0] * RAD, b[0] * RAD]
  const dl = (b[1] - a[1]) * RAD
  return norm(Math.atan2(Math.sin(dl) * Math.cos(la2), Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl)))
}

const BLANK: Omit<RouteWeatherValuesDto, 'ts'> = {
  temperature: null, feelsLike: null, windSpeed: null, windDirection: null, windGust: null, precipitation: null,
  rain1h: null, conditionId: null, description: null, icon: null, visibility: null, waveHeight: null,
  waveDirection: null, wavePeriod: null, wavePeakPeriod: null, currentDrift: null, currentSet: null, seaLevel: null,
}

/**
 * The timeline and rating from the boat's series (TWS with its max, TWD, TWA, COG, heading; positions), the distance
 * sailed at each sample (`along`, null where unknown) and the track's stored weather. Samples without a fix are left
 * out. Pure.
 */
export function trackPassage(
  series: Pick<SeriesDto, 'ts' | 'values' | 'max' | 'positions'>,
  along: Array<number | null>,
  track: TrackForWeather,
): { timeline: TrackWeatherSampleDto[]; rating: RatingDto; sailIndex: SailIndexDto | null } {
  const obs = track.weather
  const times = obs.map((w) => Date.parse(w.recordTs))
  const values = obs.map(observationValues)
  const col = (path: string) => series.values[path] ?? []
  const [tws, twsMax, twd, twa, cog, heading] = [col(PATHS.tws), series.max[PATHS.tws] ?? [], col(PATHS.twd), col(PATHS.twa), col(PATHS.cog), col(PATHS.heading)]
  const fixes = series.positions
  const timeline: Array<Omit<TrackWeatherSampleDto, 'level'>> = []
  series.ts.forEach((ts, i) => {
    const at = fixes[i]
    const dist = along[i]
    if (!at || dist == null) return
    const t = Date.parse(ts)
    // the course: COG, else towards the next fix that differs (the one before at the end)
    const next = fixes.slice(i + 1).find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
    const prev = fixes.slice(0, i).reverse().find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
    const direction = cog[i] ?? (next ? bearing(at, next) : prev ? bearing(prev, at) : 0)
    const model = modelAt(times, values, t)
    const speed = tws[i] ?? null
    let weather = model
    let windSource: TrackWeatherSampleDto['windSource'] = model?.windSpeed != null ? 'model' : null
    let modelWind: TrackWeatherSampleDto['model'] = null
    if (speed !== null) {
      // the boat's own wind (owner's decision): where it comes from by TWD, else the heading (or course) and TWA
      const angle = twa[i] ?? null
      const from = twd[i] ?? (angle !== null ? norm((heading[i] ?? direction) + angle) : (model?.windDirection ?? null))
      const gust = Math.max(speed, twsMax[i] ?? speed)
      weather = { ...(model ?? { ts: new Date(t).toISOString(), ...BLANK }), windSpeed: speed, windGust: gust, windDirection: from }
      windSource = 'boat'
      modelWind = model ? { windSpeed: model.windSpeed, windGust: model.windGust, windDirection: model.windDirection } : null
    }
    timeline.push({
      ts,
      phase: 'passage',
      along: Math.max(0, dist),
      position: { latitude: at[0], longitude: at[1] },
      direction: norm(direction),
      weather,
      windSource,
      model: modelWind,
      twa: twa[i] ?? null,
    })
  })
  // the wind measured against the course made good, as on a route (owner's decision 2026-12-20): alerts and Sail index
  const made = madeGood(timeline)
  const samples = timeline.map((s, k) => ({ ts: s.ts, along: s.along, course: made[k]!, weather: s.weather }))
  const { rating, levels } = rate(
    samples,
    // after dark only where the track has ended (one under way has not arrived)
    track.ended ? { ts: track.end.ts, along: track.distance, ...track.end.position } : undefined,
  )
  const lengths = stretches(samples)
  const sailIndex = rating.level === null ? null : sailIndexOver(samples.map((s, k) => ({ ...s, length: lengths[k]! })), track.distance)
  return { timeline: timeline.map((s, k) => ({ ...s, level: levels[k] ?? null })), rating, sailIndex }
}

/**
 * The distance sailed at each series time: at the first fix in its bucket (the series' position is that fix), else
 * the newest before it. `bucketSeconds` 0: records as they are, each its own fix.
 */
export function alongAtSamples(ts: string[], bucketSeconds: number, fixes: { times: number[]; along: number[] }): Array<number | null> {
  return ts.map((x) => {
    const t = Date.parse(x)
    const end = t + Math.max(bucketSeconds * 1000 - 1, 0)
    // the last fix at or before the bucket's end, then back to the first one inside the bucket
    let k = lastAtOrBefore(fixes.times, end)
    if (k < 0) return null
    while (k > 0 && fixes.times[k - 1]! >= t) k--
    return fixes.along[k]!
  })
}

/**
 * High and low water at a track's harbours (0.20): the hourly sea level around the departure and the arrival, asked
 * from the weather service once and stored (`harbour_sea_levels`, owner's decision 2026-12-18: the past does not
 * change; a track under way has no arrival). Null on land, before the marine archive (2022), on failures (not
 * stored: the next look asks again) or without a service.
 */
export class TrackTides {
  readonly #service: Pick<WeatherService, 'seaLevels'> | undefined
  readonly #pool: Pool
  /** Requests under way, so two looks at once ask once. */
  readonly #pending = new Map<string, Promise<HarbourTideDto | null>>()

  constructor(service: Pick<WeatherService, 'seaLevels'> | undefined, pool: Pool) {
    this.#service = service
    this.#pool = pool
  }

  at(boatId: string, position: { latitude: number; longitude: number }, ts: string): Promise<HarbourTideDto | null> {
    const at = Date.parse(ts)
    if (!this.#service || at < MARINE_FROM) return Promise.resolve(null)
    const place = { lat: Number(position.latitude.toFixed(3)), lon: Number(position.longitude.toFixed(3)), at: new Date(Math.round(at / 60_000) * 60_000) }
    const key = `${boatId},${place.lat},${place.lon},${place.at.getTime()}`
    const pending = this.#pending.get(key)
    if (pending) return pending
    const value = this.#levels(boatId, position, place)
      .then((s) => (s ? harbourTide(s.times, s.levels.map((seaLevel) => ({ seaLevel })), at) : null))
      .catch(() => null)
      .finally(() => this.#pending.delete(key))
    this.#pending.set(key, value)
    return value
  }

  /** The stored sea levels, else asked and stored; null when the service fails. */
  async #levels(
    boatId: string,
    position: { latitude: number; longitude: number },
    place: { lat: number; lon: number; at: Date },
  ): Promise<{ times: Date[]; levels: Array<number | null> } | null> {
    const { rows } = await this.#pool.query<{ times: Date[]; levels: Array<number | null> }>(
      'SELECT times, levels FROM harbour_sea_levels WHERE boat_id = $1 AND latitude = $2 AND longitude = $3 AND at = $4',
      [boatId, place.lat, place.lon, place.at],
    )
    if (rows[0]) return rows[0]
    const span = TIDE_WINDOW_HOURS * HOUR
    const at = place.at.getTime()
    let answer: { times: Date[]; levels: Array<number | null> }
    try {
      answer = await this.#service!.seaLevels(position.latitude, position.longitude, new Date(at - span), new Date(at + span))
    } catch {
      return null
    }
    await this.#pool.query(
      `INSERT INTO harbour_sea_levels (boat_id, latitude, longitude, at, times, levels) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING`,
      [boatId, place.lat, place.lon, place.at, answer.times, answer.levels],
    )
    return answer
  }
}

/** A track's weather (owner's track page and shared tracks): see the module comment. */
export async function trackWeather(pool: Pool, boatId: string, track: TrackForWeather, tides?: TrackTides): Promise<TrackWeatherDto> {
  const from = new Date(track.start.ts)
  const to = new Date(Date.parse(track.end.ts) + 1)
  const [series, fixes] = await Promise.all([
    getSeries(pool, boatId, from, to, Object.values(PATHS), TRACK_WEATHER_POINTS),
    fixesAlong(pool, boatId, from, new Date(track.end.ts)),
  ])
  const { timeline, rating, sailIndex } = trackPassage(series, alongAtSamples(series.ts, series.bucketSeconds, fixes), track)
  const [departure, arrival] = await Promise.all([
    tides ? tides.at(boatId, track.start.position, track.start.ts) : null,
    tides && track.ended ? tides.at(boatId, track.end.position, track.end.ts) : null,
  ])
  const sources = [...new Set(track.weather.map((w) => w.source))]
  return {
    depart: track.start.ts,
    arrive: track.end.ts,
    ended: track.ended,
    distance: track.distance,
    timeline,
    harbourTides: { departure, arrival },
    rating,
    sailIndex,
    sources,
    simulated: sources.includes('simulated'),
  }
}
