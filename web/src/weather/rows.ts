import type { RouteWeatherFlags, RouteWeatherPoint, WeatherObservation } from '../api/schema.gen.ts'

/**
 * One row of weather along a way (release 0.17: the route's forecast and a track's recorded weather share the tiles,
 * the charts and the table): when, how far from the start, and the values, flat and in Signal K units. `rain` is a
 * chance (0..1) for a forecast and mm in the hour for a recording, as the table's header says.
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
  /** A route's marks (gusts from the boat's threshold, thunder, wind against current); none for a track. */
  flags?: RouteWeatherFlags
}

/** A route's points as rows (the forecast's chance of rain). */
export function routeRows(points: RouteWeatherPoint[]): WeatherRow[] {
  return points.map((p) => ({
    key: String(p.along),
    ts: p.ts,
    along: p.along,
    position: p.position,
    course: p.direction,
    flags: p.flags,
    weather: p.weather
      ? {
          icon: p.weather.icon,
          conditionId: p.weather.conditionId,
          description: p.weather.description,
          temperature: p.weather.temperature,
          windSpeed: p.weather.windSpeed,
          windDirection: p.weather.windDirection,
          windGust: p.weather.windGust,
          waveHeight: p.weather.waveHeight,
          waveDirection: p.weather.waveDirection,
          currentDrift: p.weather.currentDrift,
          currentSet: p.weather.currentSet,
          rain: p.weather.precipitation,
        }
      : null,
  }))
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
