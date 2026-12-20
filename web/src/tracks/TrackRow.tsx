import type { PointerEvent, ReactNode } from 'react'
import { Link } from 'react-router'
import type { Track } from '../api/schema.gen.ts'
import { trackCountries, trackRoute } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { CountryFlags } from '../stats/flags.tsx'
import { LevelBadge, SailIndexBadge } from '../weather/WeatherOverview.tsx'

/** Only a mouse or pen hovers: a tap would leave the track marked after the finger is gone. */
const hovers = (e: PointerEvent) => e.pointerType === 'mouse' || e.pointerType === 'pen'

/**
 * One track in a short list (a trip, a shared trip, a route's History; 0.21): the route, then flags and level badge
 * together on the right of the first line (owner's wish 2026-12-18, as on the Tracks page: long names wrap on the
 * left, the badges line up), the start below and `numbers` beside it. `onHover` gets the track's id while the
 * pointer or focus is on the row (the trip's map marks it), null when it leaves.
 */
export function TrackRow({
  track,
  numbers,
  to,
  state,
  onHover,
}: {
  track: Track
  numbers: ReactNode
  to?: string | undefined
  state?: unknown
  onHover?: ((id: string | null) => void) | undefined
}) {
  const row = (
    <>
      <span className="trip-track-route">
        <span className="trip-track-name">{trackRoute(track)}</span>
        <span className="trip-track-tags">
          <CountryFlags codes={trackCountries(track)} />
          <LevelBadge level={track.level} />
          {track.sailIndex ? <SailIndexBadge value={track.sailIndex} /> : null}
        </span>
      </span>
      <span className="muted trip-track-when">
        {formatDate(track.start.ts)}, {formatTime(track.start.ts)}
      </span>
      <span className="trip-track-numbers">{numbers}</span>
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
