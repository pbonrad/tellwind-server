import type { WeatherWarning as Warning } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { formatWeekdayTime } from '../format/time.ts'
import { formatWindSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { useWeatherNow } from './mooring.ts'

/** "Gusts up to 32 kn from SW, Thu 14:00" / "Thunderstorms from Thu 17:00", in the user's units and time zone. */
export function warningText(w: Warning): string {
  if (w.kind === 'thunder') return t('warning.thunder', { time: formatWeekdayTime(w.from) })
  return t('warning.gusts', { gust: formatWindSpeed(w.gust, 0), time: formatWeekdayTime(w.peakAt) })
}

/**
 * Weather warnings on the owner's and crew's dashboard (release 0.14; never on share pages): what the
 * notifications warn about, from the same forecast the weather card shows (one request, the query is
 * shared). `onOpen`: makes it a button that opens the Weather tab.
 */
export function WeatherWarnings({ boatId, position, onOpen }: { boatId: string; position: { latitude: number; longitude: number }; onOpen?: () => void }) {
  const weather = useWeatherNow({ boatId }, position)
  const warnings = weather.data?.warnings ?? []
  if (!warnings.length) return null
  return (
    <div className="weather-warnings">
      {warnings.map((w) => {
        const content = (
          <>
            <Icon name="warning" size={16} />
            <span>{warningText(w)}</span>
            {w.kind === 'gusts' && w.direction !== null ? <WindArrow from={w.direction} /> : null}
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
