import type { WeatherNow } from '../api/schema.gen.ts'
import { formatPressureChange } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'

export type PressureTrendValue = NonNullable<WeatherNow['pressureTrend']>
export type Tendency = 'steady' | 'risingSlowly' | 'rising' | 'risingQuickly' | 'fallingSlowly' | 'falling' | 'fallingQuickly'

/**
 * The barometric tendency in the shipping forecast's words, from the change over 3 hours (Pa):
 * below 0.5 hPa steady, up to 1.5 slowly, up to 3.5 plain, more quickly (more than 3.5 hPa falling in
 * 3 hours often brings wind).
 */
export function tendencyOf(change: number): Tendency {
  const hpa = Math.abs(change) / 100
  if (hpa < 0.5) return 'steady'
  const way = change > 0 ? 'rising' : 'falling'
  if (hpa <= 1.5) return `${way}Slowly`
  if (hpa <= 3.5) return way
  return `${way}Quickly`
}

/** The arrow's angle: flat when steady, steeper the faster the change (up = rising). */
const ANGLE: Record<Tendency, number> = {
  steady: 0,
  risingSlowly: -25,
  rising: -45,
  risingQuickly: -70,
  fallingSlowly: 25,
  falling: 45,
  fallingQuickly: 70,
}

/** The tendency in words: "falling, 2.1 hPa in 3 h" (forecast: "expected"). */
export function trendText(trend: PressureTrendValue): string {
  const tendency = tendencyOf(trend.change)
  const words = t(`pressure.${tendency}` as MessageKey)
  if (tendency === 'steady') return t(trend.basis === 'forecast' ? 'pressure.forecast' : 'pressure.observed', { trend: words })
  return t(trend.basis === 'forecast' ? 'pressure.forecastChange' : 'pressure.observedChange', {
    trend: words,
    change: formatPressureChange(trend.change),
  })
}

/** An arrow after the pressure; its words as tooltip and for screen readers. */
export function PressureTrend({ trend }: { trend: PressureTrendValue }) {
  const tendency = tendencyOf(trend.change)
  const text = trendText(trend)
  return (
    <span className={`pressure-trend pressure-${tendency}`} title={text}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ transform: `rotate(${ANGLE[tendency]}deg)` }}>
        <path d="M1.5 7h10M8 3.5 11.5 7 8 10.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="visually-hidden">, {text}</span>
    </span>
  )
}
