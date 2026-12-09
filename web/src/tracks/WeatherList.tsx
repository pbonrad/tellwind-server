import type { WeatherObservation } from '../api/schema.gen.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'

/** The weather recorded along a track, one row per observation (track page, dashboard, share pages). */
export function WeatherList({ weather, title }: { weather: WeatherObservation[]; title?: string }) {
  return (
    <section className="weather-track" aria-label={title ?? t('track.weather')}>
      {title ? <h2 className="section-label">{title}</h2> : null}
      <ul>
        {weather.map((w) => (
          <li key={w.recordTs}>
            <span className="weather-track-time">{formatTime(w.recordTs)}</span>
            <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={26} label={w.description ?? w.condition ?? undefined} />
            <span className="weather-track-temp">{format('temperature', w.temperature)}</span>
            <span className="weather-track-wind">
              {format('windSpeed', w.windSpeed)}
              {w.windDirection !== null ? <span className="muted"> {format('bearing', w.windDirection)}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
