import { useMemo, useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, MultiLineString, TripDetail } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { endName } from '../dashboard/values.ts'
import { formatDate, formatDateRange, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading } from '../pages/misc.tsx'
import { ExportMenu } from '../tracks/ExportMenu.tsx'
import { TripForm } from './TripForm.tsx'
import { tripRoute } from './TripsPage.tsx'
import { useDeleteTrip, useTrip, useUpdateTrip } from './queries.ts'

/** One trip: its tracks on a map, summary, description, the tracks (linked), edit, export, delete. */
export function TripPage() {
  const boat = useOutletContext<Boat>()
  const { tripId = '' } = useParams()
  const query = useTrip(boat.id, tripId)
  const trip = query.data
  const lines = useMemo<MultiLineString | null>(
    () => (trip?.tracks.length ? { type: 'MultiLineString', coordinates: trip.tracks.map((tr) => tr.geometry.coordinates) } : null),
    [trip],
  )

  if (query.isPending) return <Loading />
  if (query.isError || !trip) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}`
  const first = trip.tracks[0]
  const last = trip.tracks[trip.tracks.length - 1]
  const route = tripRoute(trip)

  return (
    <div className="dash track-page trip-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={`${base}/trips`}>
            <Icon name="back" size={16} />
            {t('nav.trips')}
          </Link>
          <h1>{trip.title}</h1>
          <p className="muted track-date">
            {formatDateRange(trip.start, trip.end)}
            {trip.state === 'current' ? <span className="badge-live">{t('trips.now')}</span> : null}
            {trip.state === 'planned' ? <span className="badge">{t('trips.plannedBadge')}</span> : null}
          </p>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={trip.id}
          track={lines}
          start={first?.start.position ?? null}
          end={last?.ended ? last.end.position : null}
          fitKey={`${trip.id}-${trip.tracks.length}`}
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <section className="track-summary" aria-label={t('track.summary')}>
            <div className="track-stats">
              <Stat label={t('dash.distance')} text={formatDistance(trip.summary.distance)} />
              <Stat label={t('trip.tracks')} text={String(trip.summary.trackCount)} />
              <Stat label={t('trips.underwayTime')} text={formatDuration(trip.summary.underwaySeconds)} />
            </div>
            {route ? <p className="track-wind">{route}</p> : null}
          </section>
          {trip.description ? (
            <section className="trip-description" aria-label={t('trip.description')}>
              <p>{trip.description}</p>
            </section>
          ) : null}
          <TripTracks trip={trip} base={base} />
        </div>
        <Actions boatId={boat.id} trip={trip} base={base} />
      </div>
    </div>
  )
}

function Stat({ label, text }: { label: string; text: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{text}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}

/** The tracks of the trip, oldest first, each linking to its page. */
function TripTracks({ trip, base }: { trip: TripDetail; base: string }) {
  return (
    <section className="trip-tracks" aria-labelledby="trip-tracks-title">
      <h2 className="section-label" id="trip-tracks-title">
        {tn('count.tracks', trip.tracks.length)}
      </h2>
      {trip.tracks.length ? (
        <ol>
          {trip.tracks.map((track) => (
            <li key={track.id}>
              <Link to={track.ended ? `${base}/tracks/${encodeURIComponent(track.id)}` : base}>
                <span className="trip-track-route">
                  {endName(track.start)} → {track.ended ? endName(track.end) : t('dash.underway')}
                </span>
                <span className="muted trip-track-when">
                  {formatDate(track.start.ts)}, {formatTime(track.start.ts)}
                </span>
                <span className="trip-track-numbers">
                  {formatDistance(track.distance)} · {formatDuration(track.durationSeconds)}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{trip.state === 'planned' ? t('trip.noTracksYet') : t('trip.noTracks')}</p>
      )}
    </section>
  )
}

function Actions({ boatId, trip, base }: { boatId: string; trip: TripDetail; base: string }) {
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const update = useUpdateTrip(boatId, trip.id)
  const remove = useDeleteTrip(boatId)
  const navigate = useNavigate()
  return (
    <section className="track-actions" aria-label={t('trip.actions')}>
      <button type="button" className="button-secondary" onClick={() => setDialog('edit')}>
        <Icon name="pencil" size={18} />
        {t('trip.edit')}
      </button>
      <ExportMenu boatId={boatId} tripId={trip.id} disabled={!trip.tracks.length} />
      <button type="button" className="button-danger" onClick={() => setDialog('delete')}>
        <Icon name="trash" size={18} />
        {t('trip.delete')}
      </button>
      {dialog === 'edit' ? (
        <TripForm
          trip={trip}
          busy={update.isPending}
          error={update.error}
          onClose={() => {
            setDialog(null)
            update.reset()
          }}
          onSave={(input) => update.mutate(input, { onSuccess: () => setDialog(null) })}
        />
      ) : null}
      {dialog === 'delete' ? (
        <Dialog
          title={t('trip.deleteTitle')}
          onClose={() => {
            setDialog(null)
            remove.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setDialog(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(trip.id, { onSuccess: () => void navigate(`${base}/trips`, { replace: true }) })}
              >
                {t('trip.deleteConfirm')}
              </button>
            </>
          }
        >
          <p>{t('trip.deleteText', { title: trip.title })}</p>
          <p className="muted">{t('trip.deleteDetails')}</p>
          {remove.error ? (
            <p className="form-error" role="alert">
              {remove.error.message}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </section>
  )
}
