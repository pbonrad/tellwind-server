import { KNOT } from '../tracks/params.ts'
import type { WarningHour } from './now.ts'

/** The owner's thresholds (`boats.weather_alert`; release 0.14). */
export interface WeatherAlertSettings {
  /** Gusts from this speed on (kn). */
  gustKn: number
  /** Thunderstorms. */
  thunder: boolean
}
export const DEFAULT_WEATHER_ALERT: WeatherAlertSettings = { gustKn: 25, thunder: true }

/** How far ahead the forecast is looked at (h): as far as the forecast's hourly strip, so a mark there has its warning (owner, 2027-01-02). */
export const WARNING_HOURS = 24
/** A gust warning goes on until the gusts drop this far below the threshold (kn), so it doesn't come and go. */
export const GUST_HYSTERESIS_KN = 3

export type WarningKind = 'gusts' | 'thunder'

export interface WeatherWarningDto {
  kind: WarningKind
  /** When the first forecast hour with it starts; up to an hour ago when it is the running one. */
  from: string
  /** When the last one within WARNING_HOURS ends (`wholeSpell`: the end of a spell going on after them); hours in between may be without it. */
  to: string
  /** The end of the hour with the strongest gust (gusts) or of the first with a thunderstorm. */
  peakAt: string
  /** Strongest gust (m/s); null for thunder without a gust value. */
  gust: number | null
  /** Where that wind comes from (rad). */
  direction: number | null
}

/** OpenWeatherMap-style ids 200–299 = thunderstorm (weather/wmo.ts maps WMO 95–99 there). */
export const isThunder = (conditionId: number | null) => conditionId !== null && conditionId >= 200 && conditionId < 300

/** From which gust on (m/s) an hour counts: the threshold, a little lower while a gust warning is active. */
const gustLimit = (settings: WeatherAlertSettings, active: readonly WarningKind[]) =>
  (active.includes('gusts') ? settings.gustKn - GUST_HYSTERESIS_KN : settings.gustKn) * KNOT
const HOUR = 3600_000
const isGusty = (h: WarningHour, limit: number) => h.windGust !== null && h.windGust >= limit
/** An hour's values are for the hour up to its `ts` (Open-Meteo's gusts: the highest of that hour). */
const startOf = (h: WarningHour) => new Date(Date.parse(h.ts) - HOUR).toISOString()

export interface WarnedPeriodDto {
  from: string
  to: string
}

/**
 * When there are such gusts or a thunderstorm, for the marks in the forecast: by the same rules as the warnings, but
 * over the whole forecast, not only WARNING_HOURS; hours in a row are one period. The `warnings` shown with them are
 * marked from start to end, lulls too: the marks are the hours the warning names (owner, 2026-12-26). Pure.
 */
export function warnedPeriods(
  hours: WarningHour[],
  settings: WeatherAlertSettings,
  now: Date,
  active: readonly WarningKind[] = [],
  warnings: WeatherWarningDto[] = [],
): WarnedPeriodDto[] {
  const named = (h: WarningHour) => warnings.some((w) => Date.parse(h.ts) > Date.parse(w.from) && Date.parse(h.ts) <= Date.parse(w.to))
  const limit = gustLimit(settings, active)
  const periods: WarnedPeriodDto[] = []
  for (const h of hours) {
    if (Date.parse(h.ts) <= now.getTime() || !(isGusty(h, limit) || (settings.thunder && isThunder(h.conditionId)) || named(h))) continue
    const last = periods.at(-1)
    if (last?.to === startOf(h)) last.to = h.ts
    else periods.push({ from: startOf(h), to: h.ts })
  }
  return periods
}

/**
 * Warnings in the forecast hours within WARNING_HOURS after `now`, the running hour included. Pure. By the hour, not by
 * the 3-hour steps the forecast shows: a step's time is its end, up to 3 hours after the first gust. `active`: kinds
 * warned about before; a gust warning stays while the gusts are within GUST_HYSTERESIS_KN of the threshold. `wholeSpell`
 * (dashboard): a spell still going on after WARNING_HOURS is told to its end, with its strongest gust.
 */
export function weatherWarnings(
  hours: WarningHour[],
  settings: WeatherAlertSettings,
  now: Date,
  active: readonly WarningKind[] = [],
  { wholeSpell = false }: { wholeSpell?: boolean } = {},
): WeatherWarningDto[] {
  const until = now.getTime() + WARNING_HOURS * HOUR
  const ahead = hours.filter((h) => Date.parse(h.ts) > now.getTime())
  const pick = (is: (h: WarningHour) => boolean) => {
    const all = ahead.filter(is)
    let n = all.filter((h) => Date.parse(h.ts) <= until).length
    while (wholeSpell && n > 0 && all[n] && startOf(all[n]!) === all[n - 1]!.ts) n++
    return all.slice(0, n)
  }
  const warnings: WeatherWarningDto[] = []
  const limit = gustLimit(settings, active)
  const gusty = pick((h) => isGusty(h, limit))
  if (gusty.length) {
    const peak = gusty.reduce((a, b) => (b.windGust! > a.windGust! ? b : a))
    warnings.push({ kind: 'gusts', from: startOf(gusty[0]!), to: gusty.at(-1)!.ts, peakAt: peak.ts, gust: peak.windGust, direction: peak.windDirection })
  }
  const stormy = settings.thunder ? pick((h) => isThunder(h.conditionId)) : []
  if (stormy.length) {
    const first = stormy[0]!
    warnings.push({ kind: 'thunder', from: startOf(first), to: stormy.at(-1)!.ts, peakAt: first.ts, gust: first.windGust, direction: first.windDirection })
  }
  return warnings
}

/** The settings as stored (unset fields default). */
export function alertSettings(stored: Partial<WeatherAlertSettings> | null | undefined): WeatherAlertSettings {
  return { ...DEFAULT_WEATHER_ALERT, ...(stored ?? {}) }
}
