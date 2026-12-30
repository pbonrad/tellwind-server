/**
 * Clock times in notifications (owner's decision 2026-12-30): a push service may hold a message for hours, and "in about
 * 5 hours" is wrong by then. A clock writes a moment as "14:05"; without one the texts keep their relative times.
 */
export type Clock = (at: Date) => string

/** For Web Push: the moment itself in braces. The service worker (web/public/sw.js) writes it in the device's own time. */
export const deviceClock: Clock = (at) => `{${at.toISOString()}}`

const DAY = 24 * 3600_000

/**
 * For ntfy and Apprise (`NOTIFY_TIME_ZONE`): "14:05" today, "Thu 14:05" on another day (never "tomorrow": the message may be
 * read the day after), with the date from six days away. The service worker has a twin of these rules.
 */
export function zoneClock(timeZone: string, now: Date): Clock {
  const fmt = (options: Intl.DateTimeFormatOptions, at: Date) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(at)
  const day = (at: Date) => fmt({ dateStyle: 'short' }, at)
  return (at) => {
    const time = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, at)
    if (day(at) === day(now)) return time
    const far = Math.abs(at.getTime() - now.getTime()) >= 6 * DAY
    return `${fmt({ weekday: 'short' }, at)} ${far ? `${fmt({ day: 'numeric', month: 'short' }, at)} ` : ''}${time}`
  }
}

/** An estimate to the nearest ten minutes: "around 16:20", never "around 16:23". */
export const roughly = (at: Date) => new Date(Math.round(at.getTime() / 600_000) * 600_000)
