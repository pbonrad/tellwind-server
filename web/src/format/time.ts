import { formatLocale } from './units.ts'

/**
 * Dates and times in the browser's time zone (owner's decision) and locale. The API speaks
 * ISO 8601 UTC; `timeZone` is only passed by tests.
 */

const NONE = '—'

type Input = string | Date | null | undefined

const toDate = (v: Input): Date | undefined => {
  if (v === null || v === undefined) return undefined
  const d = typeof v === 'string' ? new Date(v) : v
  return Number.isNaN(d.getTime()) ? undefined : d
}

const fmt = (options: Intl.DateTimeFormatOptions, timeZone?: string) =>
  new Intl.DateTimeFormat(formatLocale(), { ...options, ...(timeZone ? { timeZone } : {}) })

/** "2 Dec 2026, 10:30" */
export function formatDateTime(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ dateStyle: 'medium', timeStyle: 'short' }, timeZone).format(d) : NONE
}

/** "2 Dec 2026" */
export function formatDate(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ dateStyle: 'medium' }, timeZone).format(d) : NONE
}

/** "10:30" */
export function formatTime(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ timeStyle: 'short' }, timeZone).format(d) : NONE
}

/** "Thu 10 Dec" (forecast days). */
export function formatDay(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ weekday: 'short', day: 'numeric', month: 'short' }, timeZone).format(d) : NONE
}

/** "Thu" and "10 Dec": a forecast day on two lines (narrow phones). */
export function formatDayParts(v: Input, timeZone?: string): [string, string] {
  const d = toDate(v)
  return d ? [fmt({ weekday: 'short' }, timeZone).format(d), fmt({ day: 'numeric', month: 'short' }, timeZone).format(d)] : [NONE, '']
}

/** "Wed 16, 14:00": a day within the week ahead, short (the route's pinned departure on a phone, 0.18.1). */
export function formatWeekdayDayTime(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ weekday: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, timeZone).format(d) : NONE
}

/** "Sat" */
export function formatWeekday(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ weekday: 'short' }, timeZone).format(d) : NONE
}

/** "Thu 24": a day of the coming week. */
export function formatWeekdayDay(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ weekday: 'short', day: 'numeric' }, timeZone).format(d) : NONE
}

/** "Thu 16:00" (the wind slider on phones: within the next two days the weekday is enough). */
export function formatWeekdayTime(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ weekday: 'short', hour: 'numeric', minute: '2-digit' }, timeZone).format(d) : NONE
}

/** The local calendar day of a time, as a key ("2026-12-10"): groups forecast steps by day. */
export function dayKey(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(d) : NONE
}

/** "14:35", on another day "Fri 02:10". */
export function formatClock(v: Input, now: Date): string {
  return dayKey(v) === dayKey(now) ? formatTime(v) : formatWeekdayTime(v)
}

/** "December 2026" (track list headings). */
export function formatMonth(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ month: 'long', year: 'numeric' }, timeZone).format(d) : NONE
}

/**
 * Time since `v` in words, in the interface language: "just now", "5 minutes ago", "2 days ago".
 * `language` is the interface language (the sentence is text, not a number).
 */
export function formatRelative(v: Input, language: string, now: Date = new Date(), style: Intl.RelativeTimeFormatStyle = 'long'): string {
  const d = toDate(v)
  if (!d) return NONE
  const seconds = Math.round((d.getTime() - now.getTime()) / 1000)
  const abs = Math.abs(seconds)
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style })
  if (abs < 45) return rtf.format(0, 'second')
  if (abs < 45 * 60) return rtf.format(Math.round(seconds / 60), 'minute')
  if (abs < 22 * 3600) return rtf.format(Math.round(seconds / 3600), 'hour')
  if (abs < 26 * 86400) return rtf.format(Math.round(seconds / 86400), 'day')
  if (abs < 320 * 86400) return rtf.format(Math.round(seconds / (30 * 86400)), 'month')
  return rtf.format(Math.round(seconds / (365 * 86400)), 'year')
}

/**
 * When an offline boat was last seen, always with the time (sailor review: "yesterday" left open whether it was the
 * evening or the morning): "12 minutes ago", "today 14:05", "yesterday 21:00", "Sun, 20 Dec, 21:00".
 */
export function formatLastSeen(v: Input, language: string, now: Date = new Date()): string {
  const d = toDate(v)
  if (!d) return NONE
  const ago = now.getTime() - d.getTime()
  if (ago < 45 * 60_000) return formatRelative(d, language, now)
  const day = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  if (dayKey(d) === dayKey(now)) return `${day.format(0, 'day')} ${formatTime(d)}`
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (dayKey(d) === dayKey(yesterday)) return `${day.format(-1, 'day')} ${formatTime(d)}`
  return ago < 300 * 86_400_000 ? fmt({ weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d) : formatDateTime(d)
}

/** "2–9 Dec 2026", "28 Nov – 3 Dec 2026" (trip dates); the end is inclusive as shown. */
export function formatDateRange(start: Input, end: Input, timeZone?: string): string {
  const a = toDate(start)
  const b = toDate(end)
  if (!a || !b) return NONE
  // a trip ending at midnight ends on the day before (end of day)
  const last = b > a && isMidnight(b, timeZone) ? new Date(b.getTime() - 1) : b
  return fmt({ dateStyle: 'medium' }, timeZone).formatRange(a, last < a ? a : last)
}

/** "3 Dec 2026, 10:00–16:00", or with both dates when the range crosses midnight (a track's time). */
export function formatDateTimeRange(start: Input, end: Input, timeZone?: string): string {
  const a = toDate(start)
  const b = toDate(end)
  if (!a || !b) return NONE
  return fmt({ dateStyle: 'medium', timeStyle: 'short' }, timeZone).formatRange(a, b < a ? a : b)
}

function isMidnight(d: Date, timeZone?: string): boolean {
  return fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, timeZone).format(d) === '00:00'
}

/** An instant as the value of an `<input type="datetime-local">` in the browser's time zone. */
export function toLocalInput(v: Input): string {
  const d = toDate(v)
  if (!d) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** The value of an `<input type="datetime-local">` (browser's time zone) as an ISO instant. */
export function fromLocalInput(value: string): string | undefined {
  const d = new Date(value) // without zone: read as local time
  return value && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined
}
