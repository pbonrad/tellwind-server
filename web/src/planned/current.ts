import type { RouteCurrent } from '../api/schema.gen.ts'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { QUARTER } from './water.ts'

export type CurrentWindow = RouteCurrent['windows'][number]

/** The passage's times are "about": to these minutes. */
const [LONGER_S, LOCK_MS] = [5 * 60, 10 * 60_000]

const about = (iso: string) => new Date(Math.round(Date.parse(iso) / LOCK_MS) * LOCK_MS).toISOString()

/** "11:45–17:00", with the weekdays where it is another day than `day`. */
export function spanText(w: { from: string; to: string }, day: string): string {
  const across = dayKey(w.from) !== dayKey(w.to)
  const named = across || dayKey(w.from) !== dayKey(day)
  return t('departures.window', { from: named ? formatWeekdayTime(w.from) : formatTime(w.from), to: across ? formatWeekdayTime(w.to) : formatTime(w.to) })
}

/** "11:45", with the weekday where it is another day than `day`. */
export const startText = (at: string, day: string) => (dayKey(at) === dayKey(day) ? formatTime(at) : formatWeekdayTime(at))

export const longerTime = (seconds: number) => formatDuration(Math.max(1, Math.round(seconds / LONGER_S)) * LONGER_S)
export const longerText = (seconds: number) => t('current.longer', { time: longerTime(seconds) })

export interface CurrentSays {
  fair: boolean
  title: string
  /** When to be at the lock before the tidal part, in the window of this departure or the next one. */
  lock: string | null
  /** The next departures with the current; undefined while the chosen one is among them. */
  next: CurrentWindow | undefined
}

/**
 * The current at a departure in words (0.39), for the route's page and the dashboard. Null where nothing is to be said: it makes no
 * difference, or is not known (yet). "Now" counts as the first quarter, as for the water.
 */
export function currentSays(c: RouteCurrent | undefined, departAt: string): CurrentSays | null {
  if (!c?.from || !c.windows.length) return null
  const at = Math.max(Date.parse(departAt), Date.parse(c.from))
  const longer = c.longer[Math.floor((at - Date.parse(c.from)) / QUARTER)]
  if (longer == null) return null
  const next = c.windows.find((w) => at < Date.parse(w.to) + QUARTER)
  const fair = !!next && at >= Date.parse(next.from)
  const lock = next?.atLock && { from: about(next.atLock.from), to: about(next.atLock.to) }
  return {
    fair,
    title: fair ? t('current.with') : longerText(longer),
    lock: lock ? t('current.atLock', { lock: c.lock?.name ?? t('current.theLock'), when: spanText(lock, departAt) }) : null,
    next: fair ? undefined : next,
  }
}
