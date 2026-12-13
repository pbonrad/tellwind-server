import { useState } from 'react'
import type { ForecastStep } from '../api/schema.gen.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { dayKey, formatDayParts, formatTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { WaveGlyph } from '../tracks/WeatherList.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { ForecastCharts } from './ForecastCharts.tsx'

type View = 'list' | 'chart'
const VIEW_KEY = 'tellwind.forecastView'

/** The List / Chart choice, remembered in the browser (owner's decision in 0.17). */
function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'chart' ? 'chart' : 'list'
  } catch {
    return 'list'
  }
}

/** Hours shown one by one; later days are summed up per day. */
const HOURS = 24
/** A rain chance below this is not worth a word. */
const RAIN_SHOWN = 0.2

/** The raindrop drawn before a chance of rain (here and in the map's weather popup). */
export function RainDrop() {
  return (
    <svg className="rain-drop" width="9" height="12" viewBox="0 0 9 12" aria-hidden="true">
      <path d="M4.5 1C3 3.6 1 5.8 1 7.9a3.5 3.5 0 0 0 7 0C8 5.8 6 3.6 4.5 1z" fill="currentColor" />
    </svg>
  )
}

/** A raindrop before the chance of rain, so the bare percentage reads as one. */
function RainChance({ chance }: { chance: number }) {
  return (
    <span className="forecast-rain" title={t('forecast.rainChance')}>
      <RainDrop />
      <span className="visually-hidden">{t('forecast.rainChance')}: </span>
      {format('percent', chance)}
    </span>
  )
}

/** Wind as "12 kn" with its arrow; the direction in words for screen readers. */
function Wind({ speed, from }: { speed: number | null; from: number | null }) {
  return (
    <span className="forecast-wind">
      <WindArrow from={from} />
      {format('windSpeed', speed)}
      {from !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', from)}</span> : null}
    </span>
  )
}

interface Day {
  key: string
  ts: string
  steps: ForecastStep[]
}

/** One step around midday stands for the day's weather (icon, words). */
function middayOf(day: Day, timeZone?: string): ForecastStep {
  const hour = (s: ForecastStep) => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(s.ts)))
  return day.steps.reduce((best, s) => (Math.abs(hour(s) - 13) < Math.abs(hour(best) - 13) ? s : best))
}

const maxOf = (values: Array<number | null>) => {
  const v = values.filter((x): x is number => x !== null)
  return v.length ? Math.max(...v) : null
}
const minOf = (values: Array<number | null>) => {
  const v = values.filter((x): x is number => x !== null)
  return v.length ? Math.min(...v) : null
}

/**
 * The forecast in 3-hour steps (Open-Meteo, about a week): the next 24 hours step by step, then one row
 * per day with the weather around midday, lowest and highest temperature, strongest wind and gust, the
 * highest waves (at sea) and the chance of rain. Times in the browser's time zone, like everywhere.
 * `marked`: steps (their `ts`) a weather warning peaks at, outlined.
 */
export function Forecast({ steps, now, timeZone, marked = [] }: { steps: ForecastStep[]; now: Date; timeZone?: string; marked?: string[] }) {
  const [view, setView] = useState<View>(storedView)
  const choose = (v: View) => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // private mode: the choice lasts for this page only
    }
  }
  const ahead = steps.filter((s) => Date.parse(s.ts) > now.getTime())
  const hours = ahead.filter((s) => Date.parse(s.ts) <= now.getTime() + HOURS * 3_600_000)
  const anyGust = hours.some((s) => s.windGust !== null)
  const days: Day[] = []
  const today = dayKey(now, timeZone)
  for (const s of ahead) {
    const key = dayKey(s.ts, timeZone)
    if (key === today) continue
    const day = days.find((d) => d.key === key)
    if (day) day.steps.push(s)
    else days.push({ key, ts: s.ts, steps: [s] })
  }
  // the last day is often a few hours only: leave it out
  const fullDays = days.filter((d) => d.steps.length >= 4)
  if (!hours.length && !fullDays.length) return null
  return (
    <section className="forecast card-flat" aria-label={t('forecast.title')}>
      <div className="forecast-top">
        <h3 className="section-label">{t('forecast.title')}</h3>
        <div className="segmented" role="group" aria-label={t('forecast.view')}>
          {(['list', 'chart'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => choose(v)}>
              {t(`forecast.view.${v}`)}
            </button>
          ))}
        </div>
      </div>
      {view === 'chart' ? <ForecastCharts steps={ahead} marked={marked} {...(timeZone ? { timeZone } : {})} /> : null}
      {view === 'list' && hours.length ? (
        // focusable: it scrolls sideways, keyboard users scroll it with the arrow keys
        <ol className="forecast-hours" aria-label={t('forecast.hours')} tabIndex={0}>
          {hours.map((s) => (
            <li key={s.ts} className={marked.includes(s.ts) ? 'forecast-warned' : undefined}>
              <span className="forecast-time">
                {formatTime(s.ts, timeZone)}
                {/* a weather warning's peak (owner and crew dashboard) */}
                {marked.includes(s.ts) ? <span className="visually-hidden">, {t('warning.title')}</span> : null}
              </span>
              <WeatherIcon icon={s.icon} conditionId={s.conditionId} size={28} label={s.description ?? s.condition ?? undefined} />
              <span className="forecast-temp">{format('temperature', s.temperature, 0)}</span>
              <Wind speed={s.windSpeed} from={s.windDirection} />
              {/* gusts under the wind (the warnings are about gusts); a step without one keeps its line, so the rows below stay level */}
              {anyGust ? <span className="forecast-gust muted">{s.windGust !== null ? t('forecast.gustsShort', { gust: format('windSpeed', s.windGust) }) : '\u00a0'}</span> : null}
              {/* every step, 0 % too: the waves below stay on one line across the steps */}
              {s.precipitation !== null ? <RainChance chance={s.precipitation} /> : null}
              {s.waveHeight !== null ? <Waves height={s.waveHeight} /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {view === 'list' && fullDays.length ? (
        <table className="forecast-days">
          <caption className="visually-hidden">{t('forecast.days')}</caption>
          <thead className="forecast-head">
            <tr>
              <th scope="col">
                <span className="visually-hidden">{t('forecast.day')}</span>
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('forecast.conditions')}</span>
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('forecast.temperature')}</span>
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('forecast.wind')}</span>
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('forecast.rainWaves')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {fullDays.map((d) => {
              const midday = middayOf(d, timeZone)
              const rain = maxOf(d.steps.map((s) => s.precipitation))
              const gust = maxOf(d.steps.map((s) => s.windGust))
              const strongest = d.steps.reduce((a, s) => ((s.windSpeed ?? -1) > (a.windSpeed ?? -1) ? s : a))
              return (
                <tr key={d.key}>
                  <th scope="row">
                    {/* two lines on narrow phones (dashboard.css), so the table fits a 320 px screen */}
                    <span>{formatDayParts(d.ts, timeZone)[0]}</span> <span>{formatDayParts(d.ts, timeZone)[1]}</span>
                  </th>
                  <td>
                    <WeatherIcon icon={midday.icon} conditionId={midday.conditionId} size={28} label={midday.description ?? midday.condition ?? undefined} />
                  </td>
                  {/* highest above lowest (owner's wish): two short lines instead of one long range */}
                  <td className="forecast-range">
                    <span>
                      <span className="forecast-range-label">{t('forecast.max')}</span> {format('temperature', maxOf(d.steps.map((s) => s.temperature)), 0)}
                    </span>
                    <span>
                      <span className="forecast-range-label">{t('forecast.min')}</span> {format('temperature', minOf(d.steps.map((s) => s.temperature)), 0)}
                    </span>
                  </td>
                  <td>
                    <Wind speed={strongest.windSpeed} from={strongest.windDirection} />
                    {gust !== null ? <span className="forecast-gust muted">{t('forecast.gustsShort', { gust: format('windSpeed', gust) })}</span> : null}
                  </td>
                  {/* rain over the day's highest waves in one column: two short lines keep the rows low */}
                  <td className="forecast-rain-waves">
                    {rain !== null && rain >= RAIN_SHOWN ? <RainChance chance={rain} /> : null}
                    {maxWave(d) !== null ? <Waves height={maxWave(d)!} /> : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : null}
    </section>
  )
}

const maxWave = (d: Day) => maxOf(d.steps.map((s) => s.waveHeight))

/** Wave height with a small wave glyph; the word for screen readers. */
function Waves({ height }: { height: number }) {
  return (
    <span className="forecast-waves">
      <span className="visually-hidden">{t('forecast.waves')} </span>
      <WaveGlyph />
      {format('waveHeight', height)}
    </span>
  )
}
