import type { WeatherWarning as Warning } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatClock, formatWeekdayTime } from '../format/time.ts'
import { compass } from '../format/compass.ts'
import { formatWindSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { useWeatherNow } from './mooring.ts'

/** "Thu 11:00–20:00", over midnight "Thu 23:00–Fri 05:00". The word joiner keeps a line from ending at the dash. */
const period = (w: Warning) => `${formatWeekdayTime(w.from)}–\u2060${formatClock(w.to, new Date(w.from))}`

/** "Gusts at the boat to 32 kn SW, Thu 11:00–20:00, strongest 14:00" / "Thunderstorms at the boat, Thu 17:00–20:00", in the user's units and time zone. */
export function warningText(w: Warning): string {
  if (w.kind === 'thunder') return t('warning.thunder', { time: period(w) })
  // the direction in letters: an arrow at the end read like "open" (2026-12-24)
  const gust = [formatWindSpeed(w.gust, 0), compass(w.direction)].filter(Boolean).join(' ')
  // a single hour: nothing more to say about when it is strongest
  return Date.parse(w.to) - Date.parse(w.from) <= 3_600_000
    ? t('warning.gusts', { gust, time: period(w) })
    : t('warning.gustsPeriod', { gust, time: period(w), peak: formatClock(w.peakAt, new Date(w.from)) })
}

/**
 * Weather warnings on the owner's and crew's dashboard (release 0.14; never on share pages): what the
 * notifications warn about, from the same forecast the weather card shows (one request, the query is
 * shared). `onOpen`: makes it a button that opens the Weather tab.
 */
export function WeatherWarnings({ boatId, position, onOpen }: { boatId: string; position: { latitude: number; longitude: number }; onOpen?: () => void }) {
  const weather = useWeatherNow({ boatId }, position)
  // a forecast kept without internet: what it warned of may be over
  const warnings = (weather.data?.warnings ?? []).filter((w) => Date.parse(w.to) > Date.now())
  if (!warnings.length) return null
  return (
    <div className="weather-warnings">
      {warnings.map((w) => {
        const content = (
          <>
            <Icon name="warning" size={16} />
            <span>{warningText(w)}</span>
          </>
        )
        return onOpen ? (
          <button key={w.kind} type="button" className="weather-warning" onClick={onOpen} title={t('warning.open')}>
            {content}
          </button>
        ) : (
          <p key={w.kind} className="weather-warning">
            {content}
          </p>
        )
      })}
    </div>
  )
}
