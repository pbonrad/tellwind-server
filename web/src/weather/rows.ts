import type { WeatherObservation } from '../api/schema.gen.ts'

/**
 * The weather one topic row, tile, badge or table cell reads (0.18.1, maintainer review C1): neutral, all nullable, in
 * Signal K units, so a track's recording can fill it as well as a route's forecast (0.19). A route's
 * `RouteWeatherValues` has these fields as they are; a recording leaves out what it has not (no chance of rain, no peak
 * period), and a topic without any value is greyed out (`topicHasData`).
 */
export interface TopicWeather {
  temperature: number | null
  feelsLike: number | null
  windSpeed: number | null
  /** rad, where it comes from */
  windDirection: number | null
  windGust: number | null
  /** The chance of rain, 0..1 (a forecast's). */
  precipitation: number | null
  /** Rain and snow in the hour (mm). */
  rain1h: number | null
  conditionId: number | null
  description: string | null
  icon: string | null
  waveHeight: number | null
  /** rad, where they come from */
  waveDirection: number | null
  wavePeriod: number | null
  wavePeakPeriod: number | null
  currentDrift: number | null
  /** rad, where it flows to */
  currentSet: number | null
  /** m above mean sea level */
  seaLevel: number | null
}

/**
 * One row of a track's recorded weather (release 0.17; the route's forecast had rows too until its own table and tiles
 * in 0.18): when, how far from the start, and the values, flat and in Signal K units; `rain` in mm in the hour.
 */
export interface WeatherRow {
  key: string
  ts: string
  /** m from the start; null where unknown (before a track's first fix). */
  along: number | null
  position: { latitude: number; longitude: number }
  /** rad: where the boat goes there (a route's direction); null for a track, whose wind angle the boat measures itself. */
  course: number | null
  weather: {
    icon: string | null
    conditionId: number | null
    description: string | null
    temperature: number | null
    windSpeed: number | null
    windDirection: number | null
    windGust: number | null
    waveHeight: number | null
    waveDirection: number | null
    currentDrift: number | null
    currentSet: number | null
    rain: number | null
  } | null
}

/** A track's observations as rows (rain and snow of the hour, mm). */
export function observationRows(weather: WeatherObservation[]): WeatherRow[] {
  return weather.map((w) => ({
    key: w.recordTs,
    ts: w.recordTs,
    along: w.along ?? null,
    position: w.position,
    course: null, // no angle column for a track; the map's badge works its angle out from the track's line (TrackWeather)
    weather: {
      icon: w.icon,
      conditionId: w.conditionId,
      description: w.description ?? w.condition,
      temperature: w.temperature,
      windSpeed: w.windSpeed,
      windDirection: w.windDirection,
      windGust: w.windGust,
      waveHeight: w.waves?.height ?? null,
      waveDirection: w.waves?.direction ?? null,
      currentDrift: w.waterCurrent?.drift ?? null,
      currentSet: w.waterCurrent?.set ?? null,
      rain: w.rain1h === null && w.snow1h === null ? null : (w.rain1h ?? 0) + (w.snow1h ?? 0),
    },
  }))
}

/** Lowest and highest wind, the strongest gust and the highest waves over the rows; null without any weather. */
export interface Extremes {
  windMin: number | null
  windMax: number | null
  gustMax: number | null
  waveMax: number | null
}

export function extremesOf(rows: WeatherRow[]): Extremes | null {
  const weather = rows.flatMap((r) => (r.weather ? [r.weather] : []))
  if (!weather.length) return null
  const values = (pick: (w: (typeof weather)[number]) => number | null) => weather.map(pick).filter((v): v is number => v !== null)
  const [wind, gusts, waves] = [values((w) => w.windSpeed), values((w) => w.windGust), values((w) => w.waveHeight)]
  return {
    windMin: wind.length ? Math.min(...wind) : null,
    windMax: wind.length ? Math.max(...wind) : null,
    gustMax: gusts.length ? Math.max(...gusts) : null,
    waveMax: waves.length ? Math.max(...waves) : null,
  }
}
