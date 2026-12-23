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
