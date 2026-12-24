import type { PointerEvent, ReactNode } from 'react'
import { Link } from 'react-router'
import type { Track } from '../api/schema.gen.ts'
import { trackCountries, trackRoute } from '../dashboard/values.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { CountryFlags } from '../stats/flags.tsx'
import { LevelBadge, SailIndexBadge } from '../weather/WeatherOverview.tsx'

/** Only a mouse or pen hovers: a tap would leave the track marked after the finger is gone. */
const hovers = (e: PointerEvent) => e.pointerType === 'mouse' || e.pointerType === 'pen'

/**
 * One track in a short list (a trip, a shared trip, a route's History; 0.21): the route with the flags on the
 * right of its first line, the start below with `numbers` beside it, then level and Sail index on a row of their own
 * (owner's decision 2026-12-23: beside the name there was no room for all of them; the Tracks page has it). `done`: in a
 * trip's plan, a ✓ where the planned legs below have their number, so the names line up. `onHover` gets the track's id while the
 * pointer or focus is on the row (the trip's map marks it), null when it leaves.
 */
export function TrackRow({
  track,
  numbers,
  to,
  state,
  done = false,
  visitor = false,
  onHover,
}: {
  track: Track
  numbers: ReactNode
  to?: string | undefined
  state?: unknown
  done?: boolean
  /** On a share page: without the Sail index, a planner's number nobody explains there (owner's decision 2026-12-23). */
  visitor?: boolean
  onHover?: ((id: string | null) => void) | undefined
}) {
  const sailIndex = visitor ? null : track.sailIndex
  const row = (
    <>
      {done ? (
        <span className="trip-track-done">
          <Icon name="check" size={16} />
          <span className="visually-hidden">{t('legs.sailed')}: </span>
        </span>
      ) : null}
      <span className="trip-track-route">
        <span className="trip-track-name">{trackRoute(track)}</span>
        <span className="trip-track-tags">
          <CountryFlags codes={trackCountries(track)} />
        </span>
      </span>
      <span className="muted trip-track-when">
        {formatDate(track.start.ts)}, {formatTime(track.start.ts)}
      </span>
      <span className="trip-track-numbers">{numbers}</span>
      {track.level || sailIndex ? (
        <span className="trip-track-badges">
          <LevelBadge level={track.level} />
          {sailIndex ? <SailIndexBadge value={sailIndex} /> : null}
        </span>
      ) : null}
    </>
  )
  const events = onHover
    ? {
        onPointerEnter: (e: PointerEvent) => hovers(e) && onHover(track.id),
        onPointerLeave: (e: PointerEvent) => hovers(e) && onHover(null),
        onFocus: () => onHover(track.id),
        onBlur: () => onHover(null),
      }
    : {}
  return to ? (
    <Link to={to} state={state} {...events}>
      {row}
    </Link>
  ) : (
    <div className="trip-track" {...events}>
      {row}
    </div>
  )
}
