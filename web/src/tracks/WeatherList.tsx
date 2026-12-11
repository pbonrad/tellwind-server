import type { ReactNode } from 'react'
import type { WeatherObservation } from '../api/schema.gen.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WindArrow } from '../components/WindArrow.tsx'

/**
 * The weather recorded along a track (track page, dashboard, share pages): a table, one row per observation,
 * a header naming the columns (also on phones, where there is no mouse-over), and a tooltip per value with
 * the whole reading. Waves and current get a column only when an observation has them. Arrows point where
 * the wind, the waves and the water go; the degrees are there for screen readers.
 */
export function WeatherList({ weather, title }: { weather: WeatherObservation[]; title?: string }) {
  const waves = weather.some((w) => w.waves?.height != null)
  const current = weather.some((w) => w.waterCurrent?.drift != null)
  return (
    <section className="weather-track" aria-label={title ?? t('track.weather')}>
      {title ? <h2 className="section-label">{title}</h2> : null}
      <table>
        <thead>
          <tr>
            <th scope="col">{t('weather.time')}</th>
            <th scope="col">
              <span className="visually-hidden">{t('weather.sky')}</span>
            </th>
            <th scope="col" title={t('weather.airTemperature')}>
              {t('weather.temp')}
            </th>
            <th scope="col">{t('weather.wind')}</th>
            {waves ? <th scope="col">{t('weather.waves')}</th> : null}
            {current ? (
              <th scope="col" title={t('weather.currentHint')}>
                {t('weather.current')}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {weather.map((w) => (
            <tr key={w.recordTs}>
              <td>{formatTime(w.recordTs)}</td>
              <td title={w.description ?? w.condition ?? undefined}>
                <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={w.description ?? w.condition ?? undefined} />
              </td>
              <td className="weather-track-strong" title={feelsLike(w)}>
                {format('temperature', w.temperature)}
              </td>
              <td className="weather-track-strong weather-track-wind" title={windTitle(w)}>
                <Directed from={w.windDirection} words={w.windDirection !== null ? `${t('weather.from')} ${format('bearing', w.windDirection)}` : null}>
                  {format('windSpeed', w.windSpeed)}
                </Directed>
              </td>
              {waves ? (
                <td title={wavesTitle(w)}>
                  {w.waves?.height != null ? (
                    <Directed from={w.waves.direction} words={w.waves.direction !== null ? `${t('weather.from')} ${format('bearing', w.waves.direction)}` : null}>
                      {format('waveHeight', w.waves.height)}
                    </Directed>
                  ) : null}
                </td>
              ) : null}
              {current ? (
                <td title={currentTitle(w)}>
                  {w.waterCurrent?.drift != null ? (
                    // the current's set is where it flows to; the arrow takes where it comes from
                    <Directed
                      from={w.waterCurrent.set === null ? null : w.waterCurrent.set + Math.PI}
                      words={w.waterCurrent.set !== null ? `${t('weather.currentTo')} ${format('bearing', w.waterCurrent.set)}` : null}
                    >
                      {format('speed', w.waterCurrent.drift)}
                    </Directed>
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {credit(weather)}
    </section>
  )
}

/** An arrow pointing downwind (`from` as in `WindArrow`), the value, and the direction in words for screen readers. */
export function Directed({ from, words, children }: { from: number | null; words: string | null; children: ReactNode }) {
  return (
    <span className="weather-track-directed">
      {from !== null ? <WindArrow from={from} /> : null}
      {children}
      {words ? <span className="visually-hidden"> {words}</span> : null}
    </span>
  )
}

const join = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(', ')

function feelsLike(w: WeatherObservation): string | undefined {
  return w.feelsLike !== null ? `${t('weather.feelsLike')} ${format('temperature', w.feelsLike)}` : undefined
}

function windTitle(w: WeatherObservation): string {
  return join(
    `${t('weather.wind')} ${format('windSpeed', w.windSpeed)}`,
    w.windDirection !== null && `${t('weather.from')} ${format('bearing', w.windDirection)}`,
    w.windGust !== null && `${t('weather.gusts').toLowerCase()} ${format('windSpeed', w.windGust)}`,
  )
}

function wavesTitle(w: WeatherObservation): string | undefined {
  const v = w.waves
  if (v?.height == null) return undefined
  return join(
    `${t('weather.waves')} ${format('waveHeight', v.height)}`,
    v.direction !== null && `${t('weather.from')} ${format('bearing', v.direction)}`,
    v.period !== null && t('weather.wavePeriod', { s: Math.round(v.period) }),
    v.swellHeight !== null && `${t('weather.swell').toLowerCase()} ${format('waveHeight', v.swellHeight)}`,
  )
}

function currentTitle(w: WeatherObservation): string | undefined {
  const c = w.waterCurrent
  if (c?.drift == null) return undefined
  const reading = join(`${t('weather.current')} ${format('speed', c.drift)}`, c.set !== null && `${t('weather.currentTo')} ${format('bearing', c.set)}`)
  return `${reading}. ${t('weather.currentHint')}`
}

/** The credit for the services the list's weather came from (Open-Meteo asks for it wherever its data are shown). */
function credit(weather: WeatherObservation[]) {
  const sources = new Set(weather.map((w) => w.source))
  if (!sources.has('open-meteo') && !sources.has('openweathermap')) return null
  return (
    <p className="weather-source muted">
      {sources.has('open-meteo') ? <WeatherCredit source="open-meteo" /> : null}
      {sources.has('open-meteo') && sources.has('openweathermap') ? ' · ' : null}
      {sources.has('openweathermap') ? <WeatherCredit source="openweathermap" /> : null}
    </p>
  )
}

/** Two small waves (the words are there for screen readers). */
export function WaveGlyph() {
  return (
    <svg className="wave-glyph" width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
      <path d="M1 4c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0M1 8.5c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}
