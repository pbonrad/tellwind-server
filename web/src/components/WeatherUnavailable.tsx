import { ApiError } from '../api/client.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/**
 * Weather that could not be loaded (release 0.17: one look everywhere: weather now and forecast, route weather, the
 * weather at a map point, the wind overlay): what is missing, why in plain words (too many requests: wait a minute;
 * else the weather service isn't answering) and "Try again". `retrying` while a new attempt runs.
 */
export function WeatherUnavailable({
  error,
  onRetry,
  retrying = false,
  title = t('weather.unavailable'),
  compact = false,
}: {
  error: unknown
  onRetry: () => void
  retrying?: boolean
  title?: string
  /** One line for small panels (the wind overlay): no icon. */
  compact?: boolean
}) {
  const busy = error instanceof ApiError && error.status === 429
  return (
    <div className={compact ? 'weather-unavailable compact' : 'weather-unavailable'} role="status">
      {compact ? null : <Icon name="warning" size={20} />}
      <div>
        <p className="weather-unavailable-title">{title}</p>
        <p className="muted">{busy ? t('pick.tooMany') : t('weather.notAnswering')}</p>
      </div>
      <button type="button" className="button-small" onClick={onRetry} disabled={retrying}>
        {retrying ? t('weather.retrying') : t('error.retry')}
      </button>
    </div>
  )
}
