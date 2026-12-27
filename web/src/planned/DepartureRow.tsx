import { useCallback, useId, useState } from 'react'
import type { PlannedRoute, UserBoat } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatTime, formatWeekdayDayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { DeparturePicker } from './DeparturePicker.tsx'
import { useDeparture, type PassageChoice } from './passageChoice.ts'

/**
 * The departure above a route's tabs (owner, 2026-12-27: it decides the weather, and the depths and times in "On the way"), pinned
 * while the page scrolls (0.17), on one row since 0.18.1 (UX review U1); the direction is swapped in the passage, where its
 * ends are (owner's decision).
 */
export function DepartureRow({ boat, route, passage }: { boat: UserBoat; route: PlannedRoute; passage: PassageChoice }) {
  const { previewAt, previewChosen, laterOk, forecastEnd, shift } = useDeparture(boat, route, passage)
  return (
    <div className="route-weather-controls" ref={passage.row}>
      <Departure departAt={previewAt} chosen={previewChosen} laterOk={laterOk} max={forecastEnd} onText={passage.setDepartText} onShift={shift} />
    </div>
  )
}

/**
 * The departure (owner's wishes: easy to shift by an hour, calmer than a form): ‹ the day and time written out ›,
 * the written time opens Tellwind's own picker (`DeparturePicker`, days and hours with "Done"; the browser's had no way
 * to close it, owner's report 2026-12-17), "Now" back to now (its own button after the stepper, greyed while the departure is now, so nothing moves); both the direction and
 * the departure span the panel.
 */
function Departure({
  departAt,
  chosen,
  laterOk,
  max,
  onText,
  onShift,
}: {
  departAt: string
  chosen: boolean
  laterOk: boolean
  max: string | undefined
  onText: (text: string) => void
  onShift: (hours: number) => void
}) {
  const [open, setOpen] = useState(false)
  const pickerId = useId()
  const close = useCallback(() => setOpen(false), [])
  return (
    <div className="route-depart" role="group" aria-label={t('routeWeather.depart')}>
      <span className="visually-hidden">{t('routeWeather.depart')}</span>
      <div className="route-depart-row">
        <div className="route-depart-stepper">
          <button
            type="button"
            className="icon-button"
            onClick={() => onShift(-1)}
            disabled={!chosen}
            aria-label={t('routeWeather.earlier')}
            title={t('routeWeather.earlier')}
          >
            <Icon name="back" size={18} />
          </button>
          <button
            type="button"
            className="route-depart-when"
            aria-label={`${t('routeWeather.depart')}: ${chosen ? formatWeekdayDayTime(departAt) : t('routeWeather.departNow', { time: formatTime(departAt) })}`}
            aria-expanded={open}
            aria-controls={pickerId}
            onClick={() => setOpen((o) => !o)}
          >
            <span>{chosen ? formatWeekdayDayTime(departAt) : t('routeWeather.departNow', { time: formatTime(departAt) })}</span>
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => onShift(1)}
            disabled={!laterOk}
            aria-label={t('routeWeather.later')}
            title={t('routeWeather.later')}
          >
            <Icon name="chevron" size={18} />
          </button>
        </div>
        <button type="button" className="route-depart-now" onClick={() => onText('')} disabled={!chosen}>
          {t('routeWeather.now')}
        </button>
      </div>
      {open ? <DeparturePicker id={pickerId} departAt={departAt} max={max} onPick={onText} onClose={close} /> : null}
    </div>
  )
}
