import type { ForecastStep } from '../api/schema.gen.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { dayKey, formatDay, formatTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { WaveGlyph } from '../tracks/WeatherList.tsx'

/** Hours shown one by one; later days are summed up per day. */
const HOURS = 24
/** A rain chance below this is not worth a word. */
const RAIN_SHOWN = 0.2

/** The wind's direction as an arrow pointing where it blows to (meteorology gives where it comes from). */
export function WindArrow({ from }: { from: number | null }) {
  if (from === null) return null
  return (
    <svg className="wind-arrow" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: `rotate(${(from * 180) / Math.PI + 180}deg)` }}>
      <path d="M6 1v9M2.5 6.5 6 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A raindrop before the chance of rain, so the bare percentage reads as one. */
function RainChance({ chance }: { chance: number }) {
  return (
    <span className="forecast-rain" title={t('forecast.rainChance')}>
      <svg className="rain-drop" width="9" height="12" viewBox="0 0 9 12" aria-hidden="true">
        <path d="M4.5 1C3 3.6 1 5.8 1 7.9a3.5 3.5 0 0 0 7 0C8 5.8 6 3.6 4.5 1z" fill="currentColor" />
      </svg>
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
 */
export function Forecast({ steps, now, timeZone }: { steps: ForecastStep[]; now: Date; timeZone?: string }) {
  const ahead = steps.filter((s) => Date.parse(s.ts) > now.getTime())
  const hours = ahead.filter((s) => Date.parse(s.ts) <= now.getTime() + HOURS * 3_600_000)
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
      <h3 className="section-label">{t('forecast.title')}</h3>
      {hours.length ? (
        // focusable: it scrolls sideways, keyboard users scroll it with the arrow keys
        <ol className="forecast-hours" aria-label={t('forecast.hours')} tabIndex={0}>
          {hours.map((s) => (
            <li key={s.ts}>
              <span className="forecast-time">{formatTime(s.ts, timeZone)}</span>
              <WeatherIcon icon={s.icon} conditionId={s.conditionId} size={28} label={s.description ?? s.condition ?? undefined} />
              <span className="forecast-temp">{format('temperature', s.temperature, 0)}</span>
              <Wind speed={s.windSpeed} from={s.windDirection} />
              {/* every step, 0 % too: the waves below stay on one line across the steps */}
              {s.precipitation !== null ? <RainChance chance={s.precipitation} /> : null}
              {s.waveHeight !== null ? <Waves height={s.waveHeight} /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {fullDays.length ? (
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
                  <th scope="row">{formatDay(d.ts, timeZone)}</th>
                  <td>
                    <WeatherIcon icon={midday.icon} conditionId={midday.conditionId} size={28} label={midday.description ?? midday.condition ?? undefined} />
                  </td>
                  <td className="forecast-range">
                    {format('temperature', minOf(d.steps.map((s) => s.temperature)), 0)} – {format('temperature', maxOf(d.steps.map((s) => s.temperature)), 0)}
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
