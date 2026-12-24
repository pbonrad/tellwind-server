import type { PointerEvent, ReactNode } from 'react'
import { Link } from 'react-router'
import type { SharedLeg, TripLeg } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName, trackCountries } from '../dashboard/values.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { CountryFlags } from '../stats/flags.tsx'
import { legTitle, type AnyLeg } from './legs.ts'

/** Only a mouse or pen hovers: a tap would leave the leg marked after the finger is gone. */
const hovers = (e: PointerEvent) => e.pointerType === 'mouse' || e.pointerType === 'pen'

/**
 * The legs of a trip still to come, in order (owner's decisions 2026-12-23), on the trip page and on share pages: the one
 * being sailed or the next one marked, and where no route leads from one leg to the next, a line that says so (no buttons
 * there). `behind`: the legs before these, whose tracks stand above these instead; the numbers go on from them. The trip page adds
 * links and the next leg's weather (`below`), and while the legs are edited buttons in the place of the flags (`actions`;
 * `keyOf` keeps a moved row's focus). `onHover` gets the leg's index in the whole plan (the map marks it).
 */
export function LegList<L extends AnyLeg>({
  legs,
  behind,
  link,
  below,
  actions,
  keyOf,
  visitor = false,
  onHover,
}: {
  legs: L[]
  behind: L[]
  link?: ((leg: L) => { to: string; state?: unknown }) | undefined
  below?: (leg: L) => ReactNode
  actions?: ((index: number) => ReactNode) | undefined
  keyOf?: ((index: number) => number) | undefined
  /** On a share page: a gap is said plainly, without the warning sign (it is the owner's to close). */
  visitor?: boolean
  onHover: (index: number | null) => void
}) {
  return (
    <ol className="leg-list">
      {legs.map((leg, i) => {
        const to = link?.(leg)
        const index = keyOf?.(i) ?? behind.length + i
        const events = {
          onPointerEnter: (e: PointerEvent) => hovers(e) && onHover(index),
          onPointerLeave: (e: PointerEvent) => hovers(e) && onHover(null),
          onFocus: () => onHover(index),
          onBlur: () => onHover(null),
        }
        const before = legs[i - 1] ?? behind[behind.length - 1]
        return (
          <li key={index} data-state={leg.state} {...(leg.state === 'next' || leg.state === 'underway' ? { 'aria-current': 'step' as const } : {})}>
            {/* not under way: how the boat got there no longer matters */}
            {leg.gap && before && (leg.state === 'next' || leg.state === 'open') ? (
              <div className={visitor ? 'leg-gap plain' : 'leg-gap'}>
                {visitor ? null : <Icon name="warning" size={16} />}
                <p>{t('legs.gap', { from: shortEndName(before.to), to: shortEndName(leg.from) })}</p>
              </div>
            ) : null}
            {to ? (
              <Link className="leg-row" to={to.to} state={to.state} {...events}>
                <Row leg={leg} number={behind.length + i + 1} />
              </Link>
            ) : (
              <div className="leg-row" {...events}>
                <Row leg={leg} number={behind.length + i + 1} actions={actions?.(i)} />
              </div>
            )}
            {below?.(leg)}
          </li>
        )
      })}
    </ol>
  )
}

function Row({ leg, number, actions }: { leg: SharedLeg | TripLeg; number: number; actions?: ReactNode }) {
  return (
    <>
      <span className="leg-number">{number}</span>
      <span className="leg-name">{legTitle(leg)}</span>
      {actions ?? (
        <span className="leg-tags">
          <CountryFlags codes={trackCountries({ start: leg.from, end: leg.to, ended: true })} />
          {leg.state === 'underway' ? <span className="badge-live">{t('legs.underway')}</span> : null}
          {leg.state === 'next' ? <span className="badge">{t('legs.next')}</span> : null}
        </span>
      )}
      <span className="leg-details muted">
        {formatDistance(leg.distance)}
        {leg.state === 'skipped' ? ` · ${t('legs.notSailed')}` : null}
      </span>
    </>
  )
}

/** "3 of 9 legs · 120 nm of 310 nm", or "9 legs · 310 nm" before the first one is sailed. */
export function planProgress(p: { legs: number; sailed: number; distance: number; sailedDistance: number }): string {
  return p.sailed
    ? t('legs.progress', { sailed: String(p.sailed), legs: String(p.legs), done: formatDistance(p.sailedDistance), distance: formatDistance(p.distance) })
    : t(p.legs === 1 ? 'legs.total_one' : 'legs.total_other', { count: String(p.legs), distance: formatDistance(p.distance) })
}
