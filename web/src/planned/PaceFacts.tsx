import type { RoutePace } from '../api/schema.gen.ts'
import { formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'

/** Less than this (s) the current is not worth a word. */
const CURRENT_FROM_S = 5 * 60

/** What the current does to the time, compared with none; null: not worth a word. */
const currentFact = (current: number) => (Math.abs(current) >= CURRENT_FROM_S ? { text: t(current < 0 ? 'pace.saves' : 'pace.costs'), seconds: Math.abs(current) } : null)

const timeText = (seconds: number, rough: boolean) => (rough ? t('pace.about', { time: formatDuration(seconds) }) : formatDuration(seconds))

/** The same as one line, for the box with everything the departure decides. `rough`: by Open-Meteo's current, less certain. */
export function currentText(current: number, rough = false): string {
  const fact = currentFact(current)
  return fact ? `${fact.text} ${timeText(fact.seconds, rough)}` : t('current.noDifference')
}

/** As short as it gets, at the end of its line there: "−22 min", "+1 h 05 min", "about −40 min". */
export function currentShort(current: number, rough = false): string {
  const text = `${currentFact(current) ? (current < 0 ? '−' : '+') : '±'}${formatDuration(currentFact(current) ? Math.abs(current) : 0)}`
  return rough ? t('pace.about', { time: text }) : text
}

/**
 * What the current, locks and bridges do to the passage's time, under the arrival (owner's decision 2026-12-27: always there
 * when something counts, without a tap); nothing where nothing does. `opening`: bridges on the way open, so without an air
 * height it says that they are not counted. `currentAbove`: the box above says what that does (owner, 2026-12-29).
 */
export function PaceFacts({ pace, opening, currentAbove = false }: { pace: RoutePace; opening: boolean; currentAbove?: boolean }) {
  const { current, locks, bridges } = pace
  const flow = currentAbove ? null : currentFact(current)
  const facts: { text: string; seconds: number; rough?: boolean }[] = [
    ...(flow ? [{ ...flow, rough: pace.currentRough }] : []),
    ...(locks.count ? [{ text: tn('pace.locks', locks.count), seconds: locks.seconds }] : []),
    ...(bridges.count ? [{ text: tn('pace.bridges', bridges.count), seconds: bridges.seconds }] : []),
  ]
  const waits = pace.stops.filter((s) => s.wait >= 60)
  if (waits.length) {
    const kinds = new Set(waits.map((s) => s.kind))
    const text = kinds.size > 1 ? t('pace.waitsBoth') : tn(kinds.has('lock') ? 'pace.waitsLock' : 'pace.waitsBridge', waits.length)
    facts.push({ text, seconds: waits.reduce((sum, s) => sum + s.wait, 0) })
  }
  const uncounted = opening && !pace.airHeight
  if (!facts.length && !uncounted) return null
  return (
    <ul className="pace-facts muted" aria-label={t('pace.title')}>
      {facts.map((f) => (
        <li key={f.text}>
          {f.text} <strong>{timeText(f.seconds, f.rough ?? false)}</strong>
        </li>
      ))}
      {uncounted ? <li>{t('pace.noAirHeight')}</li> : null}
    </ul>
  )
}
