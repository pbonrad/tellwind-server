/**
 * The weather service seen by the rest of the server (release 0.13: Open-Meteo, or simulated test data in
 * development). Values are normalised to Signal K units, like the boat's own data: K, Pa, ratio 0–1, m/s,
 * rad (direction the wind or waves come from, true), m, s; rain and snow in mm.
 */

export type WeatherSource = 'open-meteo' | 'simulated'

/** Sea state at a place; null where the marine model has no data (on land, lakes, rivers). */
export interface Waves {
  /** Significant height of all waves (m). */
  height: number | null
  direction: number | null
  /** Mean period (s). */
  period: number | null
  swellHeight: number | null
  swellDirection: number | null
  swellPeriod: number | null
  /** Peak period (s), for short chop: along a route (0.18) and recorded (0.20); the dashboard's forecast has none. */
  peakPeriod?: number | null
}

/**
 * The water's flow at a place (release 0.13.1), as Signal K names it (`environment.current`): `drift` = speed
 * (m/s), `set` = the direction it flows **to** (rad, true; unlike wind and waves, which give where they come
 * from). Rijkswaterstaat's model or the tide where they reach (currents/), else Open-Meteo's of about 8 km (with tides and
 * wave drift): an estimate, poor in narrow coastal waters.
 */
export interface WaterCurrent {
  drift: number | null
  set: number | null
  /** Open-Meteo's, for hours that the better forecast at this place doesn't reach (currents/). */
  rough?: boolean
  /** Along a route: Open-Meteo's, not the better ones of currents/; too poor near the coast to say when to leave. */
  ocean?: boolean
}

/** One moment's weather at a place, as stored in `weather_observations`. */
export interface WeatherValues {
  observedAt: Date
  temperature: number | null
  feelsLike: number | null
  /** At sea level. */
  pressure: number | null
  humidity: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  clouds: number | null
  visibility: number | null
  /** Rain and snow (water equivalent) in the hour up to `observedAt` (mm). */
  rain1h: number | null
  snow1h: number | null
  /** OpenWeatherMap-style condition code and icon (`weather/wmo.ts` maps WMO codes onto them). */
  conditionId: number | null
  condition: string | null
  description: string | null
  icon: string | null
  waves: Waves | null
  /** Sea surface temperature (K); null on land. */
  seaTemperature: number | null
  waterCurrent: WaterCurrent | null
  /** Sea level above mean sea level (m), tides included; null on land. */
  seaLevel: number | null
  /** The tide gauges or the tidal currents could not be asked: stored as it is, `marine` fills them in later. */
  marineLater?: boolean
}

/** Values plus where they came from; `raw` is kept with a stored observation. */
export interface WeatherReading {
  values: WeatherValues
  source: WeatherSource
  raw: unknown
}

/** One forecast hour: the values for the hour up to `observedAt`, plus the chance of precipitation. */
export interface ForecastHour extends WeatherValues {
  /** Probability of precipitation, 0..1. */
  precipitation: number | null
}

export interface Forecast {
  /** From the current hour on, hourly. */
  hours: ForecastHour[]
  /** Today's sunrise and sunset at the place; null during polar day or night. */
  sun: { rise: Date | null; set: Date | null }
  source: WeatherSource
}

export type MarineValues = Pick<WeatherValues, 'waves' | 'seaTemperature' | 'waterCurrent' | 'seaLevel'>

export interface HistoryPoint {
  lat: number
  lon: number
  at: Date
}

/** Hourly wind at grid points (m/s; u towards east, v towards north). */
export interface WindField {
  times: Date[]
  /** In the order of the points asked for; arrays as long as `times`, null where the model has none. */
  points: Array<{ u: Array<number | null>; v: Array<number | null> }>
}

/**
 * The hourly forecast at many points (the weather along a planned route, release 0.16): per point one entry per
 * hour of `times`, null where the model has none for that hour.
 */
export interface ForecastSeries {
  times: Date[]
  points: Array<Array<ForecastHour | null>>
}

/** Hours a forecast reaches back: the longest day (25 h) from its midnight, the step before that, and that step's 3 hours. */
export const PAST_HOURS = 30

export interface WeatherService {
  readonly source: WeatherSource
  /** The weather now, with waves where the sea has them. */
  current(lat: number, lon: number): Promise<WeatherReading>
  /** The hourly forecast (PAST_HOURS back, about a week ahead) and today's sun times. */
  forecast(lat: number, lon: number): Promise<Forecast>
  /**
   * The weather at past moments (late uploads, imports): one answer per point, in order; null where no
   * archive reaches. Hourly data: the hour nearest each point.
   */
  history(points: HistoryPoint[]): Promise<Array<WeatherReading | null>>
  /**
   * Only the sea (waves, water temperature, current, sea level) at past moments: fills these in for
   * observations stored before they were fetched (0.13.1). One answer per point; null where no archive
   * reaches or the archive has no such hour. Failures throw.
   */
  marine(points: HistoryPoint[]): Promise<Array<MarineValues | null>>
  /**
   * The hourly sea level (m above mean sea level) at one place over past or coming days (0.20: high and low water
   * at a track's harbours). `levels` as long as `times`, null where the model has none. Failures throw.
   */
  seaLevels(lat: number, lon: number, from: Date, to: Date): Promise<{ times: Date[]; levels: Array<number | null> }>
  /** Wind at many points for the next `hours` hours (map overlay). */
  wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField>
  /** The hourly forecast at many points for the next `hours` hours, waves and current where the sea has them. */
  series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries>
}

/** Wind speed and the direction it comes from → u/v (towards east / north). */
export function windVector(speed: number | null, from: number | null): { u: number | null; v: number | null } {
  if (speed === null || from === null) return { u: null, v: null }
  return { u: -speed * Math.sin(from), v: -speed * Math.cos(from) }
}
