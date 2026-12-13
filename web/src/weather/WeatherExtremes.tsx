import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import type { Extremes } from './rows.ts'

/**
 * The way at a glance as tiles like the weather card's (owner's wish, route weather in 0.16; tracks too since 0.17):
 * wind lowest to highest (the lowest says whether it was a motor), the strongest gust (amber from `gustWarn`, m/s,
 * the boat's gust threshold where it is known) and the highest waves. Whole kn like the table.
 */
export function WeatherExtremes({ x, label, gustWarn = null }: { x: Extremes | null; label: string; gustWarn?: number | null }) {
  if (!x || (x.windMax === null && x.gustMax === null && x.waveMax === null)) return null
  const wind = (v: number) => measure('windSpeed', v, 0).value
  const strong = gustWarn !== null && x.gustMax !== null && x.gustMax >= gustWarn
  return (
    <dl className="weather-tiles route-passage-extremes" aria-label={label}>
      {x.windMin !== null && x.windMax !== null ? (
        <div className="weather-tile">
          <dt>{t('weather.wind')}</dt>
          <dd className="weather-tile-value">
            {wind(x.windMin) === wind(x.windMax)
              ? format('windSpeed', x.windMax, 0)
              : t('routeWeather.windRange', { min: wind(x.windMin), max: wind(x.windMax), unit: unitOf('windSpeed') })}
          </dd>
        </div>
      ) : null}
      {x.gustMax !== null ? (
        <div className={strong ? 'weather-tile weather-tile-warned' : 'weather-tile'}>
          <dt>{t('routeWeather.maxGusts')}</dt>
          <dd className="weather-tile-value">
            {format('windSpeed', x.gustMax, 0)}
            {strong ? <span className="visually-hidden">, {t('routeWeather.gustsWarn')}</span> : null}
          </dd>
        </div>
      ) : null}
      {x.waveMax !== null ? (
        <div className="weather-tile">
          <dt>{t('routeWeather.maxWaves')}</dt>
          <dd className="weather-tile-value">{format('waveHeight', x.waveMax)}</dd>
        </div>
      ) : null}
    </dl>
  )
}
