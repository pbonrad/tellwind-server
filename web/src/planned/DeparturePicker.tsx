import { useEffect, useRef } from 'react'
import { formatDay, formatTime, toLocalInput } from '../format/time.ts'
import { t } from '../i18n/index.ts'

const HOUR = 3_600_000
/** How far ahead the days reach while the forecast's end is not known yet (the server answers past it). */
const DEFAULT_DAYS = 7

/** Local midnight of a time. */
const dayStart = (ms: number) => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** The local day `day` (its midnight) at hour `h` (DST-safe: built from the calendar, not by adding hours). */
const atHour = (day: number, h: number) => {
  const d = new Date(day)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime()
}

/** The days a departure can be on: today up to the day of `max` (else a week), each as its local midnight. */
export function pickerDays(now: number, max: number | undefined): number[] {
  const last = dayStart(max ?? now + DEFAULT_DAYS * 24 * HOUR)
  const days: number[] = []
  for (let day = dayStart(now), i = 0; day <= last && i < 31; i++) {
    days.push(day)
    const d = new Date(day)
    day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
  }
  return days
}

/** A whole hour on `day` that is a departure: after now, not past the forecast's end. */
export const hourOk = (day: number, h: number, now: number, max: number | undefined) => {
  const at = atHour(day, h)
  return at > now && (max === undefined || at <= max)
}

/**
 * The departure's own picker (2026-12-17, owner's report: the browser's had only "Clear", no way to close it): the
 * days up to the forecast's end, the whole hours of the chosen day (as the ‹ › stepper's), and "Done"; it also closes
 * on Escape and a tap outside. A day keeps the hour where it can (else its first free one), an hour closes it.
 */
export function DeparturePicker({
  id,
  departAt,
  max,
  onPick,
  onClose,
}: {
  id: string
  departAt: string
  max: string | undefined
  onPick: (text: string) => void
  onClose: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const now = Date.now()
  const maxMs = max ? Date.parse(max) : undefined
  const at = Date.parse(departAt)
  const chosenDay = dayStart(at)
  const chosenHour = new Date(at).getHours()
  const days = pickerDays(now, maxMs)
  const hours = Array.from({ length: 24 }, (_, h) => h)

  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') onClose()
        return
      }
      // the button that opened it toggles by itself
      const target = e.target as Element
      if (!root.current?.contains(target) && !target.closest?.(`[aria-controls="${CSS.escape(id)}"]`)) onClose()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    // on a phone the pinned row sits low on the screen: the panel scrolled into view
    root.current?.scrollIntoView?.({ block: 'nearest' })
    root.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [id, onClose])

  const pickDay = (day: number) => {
    const free = hours.filter((h) => hourOk(day, h, now, maxMs))
    if (free.length === 0) return
    const h = free.includes(chosenHour) ? chosenHour : free[0]!
    onPick(toLocalInput(new Date(atHour(day, h))))
  }

  return (
    <div className="route-depart-picker" id={id} ref={root} role="group" aria-label={t('routeWeather.depart')}>
      <div className="route-depart-days" role="group" aria-label={t('routeWeather.day')}>
        {days.map((day) => (
          <button
            key={day}
            type="button"
            aria-pressed={day === chosenDay}
            disabled={!hours.some((h) => hourOk(day, h, now, maxMs))}
            onClick={() => pickDay(day)}
          >
            {day === dayStart(now) ? t('routeWeather.today') : formatDay(new Date(day))}
          </button>
        ))}
      </div>
      <div className="route-depart-hours" role="group" aria-label={t('routeWeather.hour')}>
        {hours.map((h) => (
          <button
            key={h}
            type="button"
            aria-pressed={h === chosenHour}
            disabled={!hourOk(chosenDay, h, now, maxMs)}
            onClick={() => {
              onPick(toLocalInput(new Date(atHour(chosenDay, h))))
              onClose()
            }}
          >
            {formatTime(new Date(atHour(chosenDay, h)))}
          </button>
        ))}
      </div>
      <div className="route-depart-picker-actions">
        <button type="button" className="button-small" onClick={onClose}>
          {t('common.done')}
        </button>
      </div>
    </div>
  )
}
