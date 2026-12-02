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

/** "December 2026" (track list headings). */
export function formatMonth(v: Input, timeZone?: string): string {
  const d = toDate(v)
  return d ? fmt({ month: 'long', year: 'numeric' }, timeZone).format(d) : NONE
}

/**
 * Time since `v` in words, in the interface language: "just now", "5 minutes ago", "2 days ago".
 * `language` is the interface language (the sentence is text, not a number).
 */
export function formatRelative(v: Input, language: string, now: Date = new Date()): string {
  const d = toDate(v)
  if (!d) return NONE
  const seconds = Math.round((d.getTime() - now.getTime()) / 1000)
  const abs = Math.abs(seconds)
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  if (abs < 45) return rtf.format(0, 'second')
  if (abs < 45 * 60) return rtf.format(Math.round(seconds / 60), 'minute')
  if (abs < 22 * 3600) return rtf.format(Math.round(seconds / 3600), 'hour')
  if (abs < 26 * 86400) return rtf.format(Math.round(seconds / 86400), 'day')
  if (abs < 320 * 86400) return rtf.format(Math.round(seconds / (30 * 86400)), 'month')
  return rtf.format(Math.round(seconds / (365 * 86400)), 'year')
}
