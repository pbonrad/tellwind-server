import { KNOT } from '../tracks/params.ts'
import type { ForecastStepDto } from './now.ts'

/** The owner's thresholds (`boats.weather_alert`; release 0.14). */
export interface WeatherAlertSettings {
  /** Gusts from this speed on (kn). */
  gustKn: number
  /** Thunderstorms. */
  thunder: boolean
}
export const DEFAULT_WEATHER_ALERT: WeatherAlertSettings = { gustKn: 25, thunder: true }

/** How far ahead the forecast is looked at (h). */
export const WARNING_HOURS = 12
/** A gust warning goes on until the gusts drop this far below the threshold (kn), so it doesn't come and go. */
export const GUST_HYSTERESIS_KN = 3

export type WarningKind = 'gusts' | 'thunder'

export interface WeatherWarningDto {
  kind: WarningKind
  /** The first forecast step with it. */
  from: string
  /** The last one within WARNING_HOURS; steps in between may be without it. */
  to: string
  /** The step with the strongest gust (gusts) or the first with a thunderstorm. */
  peakAt: string
  /** Strongest gust (m/s); null for thunder without a gust value. */
  gust: number | null
  /** Where that wind comes from (rad). */
  direction: number | null
}

/** OpenWeatherMap-style ids 200–299 = thunderstorm (weather/wmo.ts maps WMO 95–99 there). */
export const isThunder = (conditionId: number | null) => conditionId !== null && conditionId >= 200 && conditionId < 300

/** From which gust on (m/s) a step counts: the threshold, a little lower while a gust warning is active. */
const gustLimit = (settings: WeatherAlertSettings, active: readonly WarningKind[]) =>
  (active.includes('gusts') ? settings.gustKn - GUST_HYSTERESIS_KN : settings.gustKn) * KNOT
const isGusty = (s: ForecastStepDto, limit: number) => s.windGust !== null && s.windGust >= limit

/**
 * Every step ahead (its `ts`) with such gusts or a thunderstorm, for the marks in the forecast: by the same rules as
 * the warnings, but over the whole forecast, not only WARNING_HOURS. Pure.
 */
export function warnedSteps(forecast: ForecastStepDto[], settings: WeatherAlertSettings, now: Date, active: readonly WarningKind[] = []): string[] {
  const limit = gustLimit(settings, active)
  return forecast.filter((s) => Date.parse(s.ts) > now.getTime() && (isGusty(s, limit) || (settings.thunder && isThunder(s.conditionId)))).map((s) => s.ts)
}

/**
 * Warnings in the forecast steps within WARNING_HOURS after `now`. Pure. `active`: kinds warned about before;
 * a gust warning stays while the gusts are within GUST_HYSTERESIS_KN of the threshold.
 */
export function weatherWarnings(
  forecast: ForecastStepDto[],
  settings: WeatherAlertSettings,
  now: Date,
  active: readonly WarningKind[] = [],
): WeatherWarningDto[] {
  const until = now.getTime() + WARNING_HOURS * 3600_000
  const steps = forecast.filter((s) => {
    const t = Date.parse(s.ts)
    return t > now.getTime() && t <= until
  })
  const warnings: WeatherWarningDto[] = []
  const limit = gustLimit(settings, active)
  const gusty = steps.filter((s) => isGusty(s, limit))
  if (gusty.length) {
    const peak = gusty.reduce((a, b) => (b.windGust! > a.windGust! ? b : a))
    warnings.push({ kind: 'gusts', from: gusty[0]!.ts, to: gusty.at(-1)!.ts, peakAt: peak.ts, gust: peak.windGust, direction: peak.windDirection })
  }
  const stormy = settings.thunder ? steps.filter((s) => isThunder(s.conditionId)) : []
  if (stormy.length) {
    const first = stormy[0]!
    warnings.push({ kind: 'thunder', from: first.ts, to: stormy.at(-1)!.ts, peakAt: first.ts, gust: first.windGust, direction: first.windDirection })
  }
  return warnings
}

/** The settings as stored (unset fields default). */
export function alertSettings(stored: Partial<WeatherAlertSettings> | null | undefined): WeatherAlertSettings {
  return { ...DEFAULT_WEATHER_ALERT, ...(stored ?? {}) }
}
