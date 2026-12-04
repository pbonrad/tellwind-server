import { countryName, Flag } from '../stats/flags.tsx'
import { useState } from 'react'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext } from 'react-router'
import type { Boat, Trip, TripState } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn, type MessageKey } from '../i18n/index.ts'
import { ErrorMessage, ListSkeleton, showError } from '../pages/misc.tsx'
import { MapThumb } from '../tracks/TrackThumb.tsx'
import { MapCredits } from '../tracks/TracksPage.tsx'
import { TripForm } from './TripForm.tsx'
import { useCreateTrip, useTrips } from './queries.ts'

const SECTIONS: Array<{ state: TripState; label: MessageKey }> = [
  { state: 'current', label: 'trips.current' },
  { state: 'planned', label: 'trips.planned' },
  { state: 'past', label: 'trips.past' },
]

/** Trips: current, planned (soonest first) and past (newest first), and "New trip". */
export function TripsPage() {
  const boat = useOutletContext<Boat>()
  usePageTitle(t('nav.trips'), boatName(boat))
  const trips = useTrips(boat.id)
  const create = useCreateTrip(boat.id)
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)

  if (trips.isPending) return <ListSkeleton title={t('nav.trips')} rows={3} />
  if (showError(trips) || trips.data === undefined) return <ErrorMessage error={trips.error} onRetry={() => void trips.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}/trips`
  const newTrip = (
    <button type="button" className="button-primary" onClick={() => setCreating(true)}>
      <Icon name="plus" size={18} />
      {t('trips.new')}
    </button>
  )

  return (
    <section className="page tracks-page trips-page">
      <div className="page-head">
        <h1>{t('nav.trips')}</h1>
        {trips.data.length ? newTrip : null}
      </div>

      {!trips.data.length ? (
        // the button belongs to the empty card here, not to the far end of the page
        <div className="card empty">
          <h2>{t('trips.none')}</h2>
          <p className="muted">{t('trips.noneText')}</p>
          <p className="actions">{newTrip}</p>
        </div>
      ) : (
        SECTIONS.map(({ state, label }) => {
          const list = trips.data.filter((trip) => trip.state === state)
          if (state === 'planned') list.reverse() // the next one first
          return list.length ? (
            <section key={state} className="month" aria-label={t(label)}>
              <h2 className="month-head">
                <span>{t(label)}</span>
              </h2>
              <ul className="track-list">
                {list.map((trip) => (
                  <li key={trip.id}>
                    <TripCard trip={trip} to={`${base}/${encodeURIComponent(trip.id)}`} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null
        })
      )}
      {trips.data.some((trip) => trip.geometry) ? <MapCredits /> : null}

      {creating ? (
        <TripForm
          busy={create.isPending}
          error={create.error}
          onClose={() => {
            setCreating(false)
            create.reset()
          }}
          onSave={(input) =>
            create.mutate(input, { onSuccess: (trip) => void navigate(`${base}/${encodeURIComponent(trip.id)}`) })
          }
        />
      ) : null}
    </section>
  )
}

/** Start and end place of a trip: "Kiel → Bagenkop", or "Round trip from Kiel". */
export function tripRoute(trip: Trip): string | undefined {
  const a = trip.startPlace?.name
  const b = trip.endPlace?.name
  if (!a && !b) return undefined
  if (a && a === b && trip.state === 'past') return t('trips.roundTrip', { place: a })
  return a && b && a !== b ? `${a} → ${b}` : `${a ?? '…'} → ${b ?? '…'}`
}

/** At most this many flags on a card; the rest as "+N". */
const MAX_FLAGS = 8

/** The flags of the countries a trip's tracks started or ended in; their names for screen readers and as tooltip. */
function Countries({ codes }: { codes: string[] }) {
  if (codes.length === 0) return null
  const names = codes.map(countryName).join(', ')
  const more = codes.length - MAX_FLAGS
  return (
    <p className="trip-flags" title={names}>
      {codes.slice(0, more > 0 ? MAX_FLAGS - 1 : MAX_FLAGS).map((c) => (
        <Flag key={c} code={c} />
      ))}
      {more > 0 ? <span className="trip-flags-more muted">+{more + 1}</span> : null}
      <span className="visually-hidden">{t('trips.countries', { names })}</span>
    </p>
  )
}

function TripCard({ trip, to }: { trip: Trip; to: string }) {
  const route = tripRoute(trip)
  return (
    <Link className="track-card" to={to}>
      <MapThumb
        cacheKey={`trip-${trip.id}`}
        lines={trip.geometry}
        live={trip.state === 'current'}
        fallback={
          <div className="thumb-empty">
            <Icon name="trips" size={28} />
          </div>
        }
      />
      <div className="track-card-main">
        <p className="track-route">
          <span>{trip.title}</span>
          {trip.state === 'current' ? <span className="badge-live">{t('trips.now')}</span> : null}
          {trip.shared ? (
            <span className="badge" title={t('trips.sharedHint')}>
              {t('trips.shared')}
            </span>
          ) : null}
        </p>
        <p className="track-when muted">
          {formatDateRange(trip.start, trip.end)}
          {route ? ` · ${route}` : ''}
        </p>
        <p className="track-numbers">
          {trip.summary.trackCount ? (
            <>
              <span>{tn('count.tracks', trip.summary.trackCount)}</span>
              <span>{formatDistance(trip.summary.distance)}</span>
              <span>{formatDuration(trip.summary.underwaySeconds)}</span>
            </>
          ) : (
            <span className="muted">{trip.state === 'planned' ? t('trips.notStarted') : t('trips.noTracks')}</span>
          )}
        </p>
        <Countries codes={trip.countries} />
      </div>
      <Icon name="chevron" />
    </Link>
  )
}
