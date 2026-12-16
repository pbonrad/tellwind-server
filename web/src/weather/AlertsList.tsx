import type { RouteRatingWarning } from '../api/schema.gen.ts'
import { formatDay, formatTime, formatWeekdayTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'

/** What an alert says, in the user's units: "Rough sea, up to 1.8 m". */
export function alertText(w: RouteRatingWarning): string {
  const peak = w.peak
  switch (w.kind) {
    case 'wind':
      return t('alert.wind', { value: format('windSpeed', peak, 0) })
    case 'sea':
      return t('alert.sea', { value: format('waveHeight', peak) })
    case 'windAgainstTide':
      return t('alert.windAgainstTide', { value: format('speed', peak) })
    case 'shortChop':
      return t(w.counts ? 'alert.shortChop' : 'alert.shortChopFollowing', { value: format('waveHeight', peak) })
    case 'gusts':
      return t('alert.gusts', { value: format('windSpeed', peak, 0) })
    case 'thunder':
      return t('alert.thunder')
    case 'rain':
      return t('alert.rain', { value: format('precipitation', peak) })
    case 'visibility':
      return t('alert.visibility', { value: format('distance', peak) })
    case 'darkArrival':
      return w.peakAt ? t('alert.darkArrival', { sunset: formatTime(w.peakAt) }) : t('alert.darkArrivalPolar')
  }
}

/** When: one time, or from–to ("Thu 14:00–17:00", the day again where it changes). */
export function alertWhen(w: RouteRatingWarning): string {
  if (w.from === w.to) return formatWeekdayTime(w.from)
  const sameDay = formatDay(w.from) === formatDay(w.to)
  return `${formatWeekdayTime(w.from)}–${sameDay ? formatTime(w.to) : formatWeekdayTime(w.to)}`
}

/**
 * The passage's alerts above the charts (release 0.18, owner's decisions after OhMyWind): one line each, in order
 * of time, with its time; a tap shows that moment on the charts and the map (`onPick`). Those that set or raise the
 * level carry the level's mark, the others the alert colour. Says so when there are none.
 */
export function AlertsList({ warnings, onPick }: { warnings: RouteRatingWarning[]; onPick: (w: RouteRatingWarning) => void }) {
  return (
    <section className="alerts" aria-label={t('alert.title')}>
      <h3 className="section-label">{t('alert.title')}</h3>
      {warnings.length ? (
        <ul className="alerts-list">
          {warnings.map((w) => (
            <li key={`${w.kind}-${w.from}`}>
              <button type="button" className={w.counts ? 'alert counts' : 'alert'} onClick={() => onPick(w)}>
                <span className="alert-mark" aria-hidden="true" />
                <span className="alert-text">{alertText(w)}</span>
                <span className="alert-when muted">{alertWhen(w)}</span>
                {w.counts ? <span className="visually-hidden">, {t('alert.counts')}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="alerts-none muted">{t('alert.none')}</p>
      )}
    </section>
  )
}
