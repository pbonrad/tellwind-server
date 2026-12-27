import type { RouteClosed, RouteDeparture, RouteStop } from '../api/schema.gen.ts'
import { formatClock, formatDay, formatWeekdayTime } from '../format/time.ts'
import { formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'

/** From here on (ms) a weekday would be read as this week's. */
const SOON_MS = 6 * 86_400_000

/** "18:00", "Tue 06:00", "1 Apr": when a bridge or lock is worked again, seen from `from`. */
export const openingTime = (until: string, from: Date): string => (Date.parse(until) - from.getTime() > SOON_MS ? formatDay(until) : formatClock(until, from))

/** In place of an arrival (owner's decision 2026-12-27): something on the way is closed when the boat gets there, for longer than it waits. */
export const closedOnTheWay = ({ until }: RouteClosed, from: Date): string => (until ? t('closed.onTheWay', { when: openingTime(until, from) }) : t('closed.onTheWayLong'))

/** A departure's arrival, with the wait in it; or what is closed on the way. */
export function arrivalText(d: Pick<RouteDeparture, 'arrive' | 'depart' | 'wait' | 'closed'>, when = formatWeekdayTime(d.arrive)): string {
  if (d.closed) return d.closed.until ? t(`closed.${d.closed.kind}`, { when: formatWeekdayTimeOrDay(d.closed.until, d.depart) }) : t(`closed.${d.closed.kind}Long`)
  const arrives = t('departures.arrives', { when })
  return d.wait >= 60 ? `${arrives}, ${t('closed.waits', { time: formatDuration(d.wait) })}` : arrives
}
const formatWeekdayTimeOrDay = (until: string, depart: string) => (Date.parse(until) - Date.parse(depart) > SOON_MS ? formatDay(until) : formatWeekdayTime(until))

/** How a lock or bridge of the list is found, by its id in "On the way". */
export function foundAt(stops: RouteStop[] | undefined, id: string): { text: string; tone: 'alert' | 'open' } | { call: true } | null {
  const stop = stops?.find((s) => s.ids.includes(id))
  if (!stop) return null
  if (stop.heldBy === id) {
    const there = new Date(stop.ts)
    if (stop.closed) return { text: stop.closed.until ? t('closed.until', { when: openingTime(stop.closed.until, there) }) : t('closed.long'), tone: 'alert' }
    const opens = new Date(there.getTime() + stop.wait * 1000).toISOString()
    return { text: t('closed.opens', { when: openingTime(opens, there), time: formatDuration(stop.wait) }), tone: 'open' }
  }
  return stop.onCall.includes(id) ? { call: true } : null
}
