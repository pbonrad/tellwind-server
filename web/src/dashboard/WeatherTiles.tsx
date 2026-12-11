import type { WeatherObservation } from '../api/schema.gen.ts'
import { WindArrow } from '../components/WindArrow.tsx'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { RainDrop } from './Forecast.tsx'

/** A value and its unit never split over two lines (a narrow tile breaks after "gusts" instead). */
const together = (text: string) => text.replace(/ /g, ' ')

type Values = Pick<WeatherObservation, 'windSpeed' | 'windDirection' | 'windGust' | 'rain1h'> & { waves?: WeatherObservation['waves'] }

/**
 * Wind, waves and rain as three readings in one row (0.15.1; the map's weather popup and the weather card share them,
 * owner's wishes: centred, equal columns, value and unit never split). Wind with its gusts below (they share the wind's
 * arrow), waves with their period, rain = the chance in the next 3 hours when known (the forecast's first step), what
 * falls now below it; without a chance (a stored observation) the rain of the last hour.
 */
export function WeatherTiles({ weather: w, rainChance }: { weather: Values; rainChance?: number | null | undefined }) {
  const chance = rainChance ?? null
  const waves = w.waves?.height != null ? w.waves : null
  const rain = chance !== null || w.rain1h !== null
  if (w.windSpeed === null && !waves && !rain) return null
  return (
    <dl className="weather-tiles">
      {w.windSpeed !== null ? (
        <div className="weather-tile">
          <dt>{t('weather.wind')}</dt>
          <dd className="weather-tile-value">
            <WindArrow from={w.windDirection} />
            {format('windSpeed', w.windSpeed)}
            {w.windDirection !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', w.windDirection)}</span> : null}
          </dd>
          {w.windGust !== null ? <dd className="weather-tile-sub">{t('pick.gusts', { speed: together(format('windSpeed', w.windGust)) })}</dd> : null}
        </div>
      ) : null}
      {waves ? (
        <div className="weather-tile">
          <dt>{t('weather.waves')}</dt>
          <dd className="weather-tile-value">
            <WindArrow from={waves.direction} />
            {format('waveHeight', waves.height)}
            {waves.direction !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', waves.direction)}</span> : null}
          </dd>
          {waves.period !== null ? <dd className="weather-tile-sub">{t('pick.period', { period: together(format('period', waves.period)) })}</dd> : null}
        </div>
      ) : null}
      {chance !== null ? (
        <div className="weather-tile">
          <dt>{t('weather.rain')}</dt>
          <dd className="weather-tile-value">
            <RainDrop />
            {format('percent', chance)}
          </dd>
          <dd className="weather-tile-sub">{w.rain1h ? t('pick.rainNow', { amount: together(format('precipitation', w.rain1h)) }) : t('pick.rainNext')}</dd>
        </div>
      ) : w.rain1h !== null ? (
        <div className="weather-tile">
          <dt>{t('weather.rain')}</dt>
          <dd className="weather-tile-value">
            <RainDrop />
            {format('precipitation', w.rain1h)}
          </dd>
        </div>
      ) : null}
    </dl>
  )
}
