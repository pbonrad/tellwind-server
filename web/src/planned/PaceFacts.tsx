import type { RoutePace } from '../api/schema.gen.ts'
import { formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'

/** Less than this (s) the current is not worth a word. */
const CURRENT_FROM_S = 5 * 60

/** What the current does to the time, compared with none; null: not worth a word. */
const currentFact = (current: number) => (Math.abs(current) >= CURRENT_FROM_S ? { text: t(current < 0 ? 'pace.saves' : 'pace.costs'), seconds: Math.abs(current) } : null)

/** The same as one line, for the box with everything the departure decides. */
export function currentText(current: number): string {
  const fact = currentFact(current)
  return fact ? `${fact.text} ${formatDuration(fact.seconds)}` : t('current.noDifference')
}

/** As short as it gets, at the end of its line there: "−22 min", "+1 h 05 min". */
export const currentShort = (current: number): string => `${current < 0 && currentFact(current) ? '−' : currentFact(current) ? '+' : '±'}${formatDuration(currentFact(current) ? Math.abs(current) : 0)}`

/**
 * What the current, locks and bridges do to the passage's time, under the arrival (owner's decision 2026-12-27: always there
 * when something counts, without a tap); nothing where nothing does. `opening`: bridges on the way open, so without an air
 * height it says that they are not counted. `currentAbove`: the box above says what that does (owner, 2026-12-29).
 */
export function PaceFacts({ pace, opening, currentAbove = false }: { pace: RoutePace; opening: boolean; currentAbove?: boolean }) {
  const { current, locks, bridges } = pace
  const flow = currentAbove ? null : currentFact(current)
  const facts = [
    ...(flow ? [flow] : []),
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
          {f.text} <strong>{formatDuration(f.seconds)}</strong>
        </li>
      ))}
      {uncounted ? <li>{t('pace.noAirHeight')}</li> : null}
    </ul>
  )
}
