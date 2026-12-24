import { t } from '../i18n/index.ts'
import { formatClock, formatTime, formatWeekday } from './time.ts'

const HOUR = 3_600_000

/**
 * An arrival under way: "14:35", "Fri 02:10"; more than a day ahead "Sat about 18:00", to the hour (sailor review: to the
 * minute it looked like a timetable, while it moved by hours in an evening).
 */
export function formatEta(v: string | Date, now: Date): string {
  const at = new Date(v).getTime()
  if (at - now.getTime() <= 24 * HOUR) return formatClock(v, now)
  // the full hour of the local clock (zones with half hours too)
  const d = new Date(at + HOUR / 2)
  d.setMinutes(0, 0, 0)
  return t('time.dayAbout', { day: formatWeekday(d), time: formatTime(d) })
}
