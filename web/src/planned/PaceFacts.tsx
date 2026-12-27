import type { RoutePace } from '../api/schema.gen.ts'
import { formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'

/** Less than this (s) the current is not worth a word. */
const CURRENT_FROM_S = 5 * 60

/**
 * What the current, locks and bridges do to the passage's time, under the arrival (owner's decision 2026-12-27: always there
 * when something counts, without a tap); nothing where nothing does. `opening`: bridges on the way open, so without an air
 * height it says that they are not counted.
 */
export function PaceFacts({ pace, opening }: { pace: RoutePace; opening: boolean }) {
  const { current, locks, bridges } = pace
  const facts = [
    ...(Math.abs(current) >= CURRENT_FROM_S ? [{ text: t(current < 0 ? 'pace.saves' : 'pace.costs'), seconds: Math.abs(current) }] : []),
    ...(locks.count ? [{ text: tn('pace.locks', locks.count), seconds: locks.seconds }] : []),
    ...(bridges.count ? [{ text: tn('pace.bridges', bridges.count), seconds: bridges.seconds }] : []),
  ]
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
