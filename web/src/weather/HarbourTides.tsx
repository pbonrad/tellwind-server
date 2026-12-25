import { TideCredit } from '../components/WeatherCredit.tsx'
import type { HarbourTide } from '../api/schema.gen.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'

/**
 * High and low water around the departure and the arrival (0.18, owner's decision), under the tide's chart: the one
 * before and the one after at each harbour. Said so where the sea level there hardly moves. A route's and, since 0.20,
 * a track's (out of planned/); `from` and `to` the harbours' names.
 */
export function HarbourTides({ tides, from, to }: { tides: { departure: HarbourTide; arrival: HarbourTide }; from: string; to: string }) {
  const harbour = (place: string, h: HarbourTide, label: 'departure' | 'arrival') => (
    <div>
      <dt>{t(`topic.tide.${label}Harbour`, { place })}</dt>
      <dd>
        {h && (h.before || h.after)
          ? [h.before, h.after]
              .filter((x) => x !== null)
              .map((x) => `${t(`topic.tide.${x.kind}`, { time: formatWeekdayTime(x.ts) })} ${format('waveHeight', x.height, 1)}`)
              .join(' · ')
          : t('topic.tide.none')}
      </dd>
    </div>
  )
  return (
    <div className="harbour-tides">
      <dl>
        {harbour(from, tides.departure, 'departure')}
        {harbour(to, tides.arrival, 'arrival')}
      </dl>
      <p className="muted">
        {t('weather.tideHint')} <TideCredit />
      </p>
    </div>
  )
}
