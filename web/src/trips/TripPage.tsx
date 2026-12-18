import { useHarbourPins } from '../map/OnTheWay.tsx'
import { useMemo, useState } from 'react'
import { EngineSplit, SailedShare } from '../tracks/EngineSplit.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, MultiLineString, TripDetail } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { ShareButton, SharedBadge } from '../shares/ShareButton.tsx'
import { ExportMenu } from '../tracks/ExportMenu.tsx'
import { TripForm } from './TripForm.tsx'
import { tripRoute } from './TripsPage.tsx'
import { useDeleteTrip, useTrip, useUpdateTrip } from './queries.ts'
import type { BackState } from '../tracks/TrackPage.tsx'
import { TrackRow } from '../tracks/TrackRow.tsx'

/** One trip: its tracks on a map, summary, description, the tracks (linked), edit, export, delete. */
export function TripPage() {
  const boat = useOutletContext<Boat>()
  const { tripId = '' } = useParams()
  const query = useTrip(boat.id, tripId)
  const trip = query.data
  usePageTitle(trip?.title ?? t('nav.trips'), boatName(boat))
  const lines = useMemo<MultiLineString | null>(
    () => (trip?.tracks.length ? { type: 'MultiLineString', coordinates: trip.tracks.map((tr) => tr.geometry.coordinates) } : null),
    [trip],
  )
  // the track pointed at in the list (0.21, owner's wish): marked on the map, the others faded
  const [hoverId, setHoverId] = useState<string | null>(null)
  const focus = useMemo(() => trip?.tracks.find((tr) => tr.id === hoverId)?.geometry ?? null, [trip, hoverId])
  // the pins open the harbour there (0.23): the first track's start, the last one's end
  const lastTrack = trip?.tracks[trip.tracks.length - 1]
  const pins = useHarbourPins(trip?.tracks[0]?.start ?? null, lastTrack?.ended ? lastTrack.end : null)

  if (query.isPending) return <Loading />
  if (showError(query) || !trip) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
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
          <div className="trip-title">
            <h1>{trip.title}</h1>
            <EditTrip boatId={boat.id} trip={trip} />
          </div>
          <p className="muted track-date">
            {formatDateRange(trip.start, trip.end)}
            {trip.state === 'current' ? <span className="badge-live">{t('trips.now')}</span> : null}
            {trip.state === 'planned' ? <span className="badge">{t('trips.plannedBadge')}</span> : null}
            <SharedBadge shares={trip.shares} />
          </p>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={trip.id}
          track={lines}
          start={first?.start.position ?? null}
          end={last?.ended ? last.end.position : null}
          startHome={first?.start.home ?? false}
          endHome={last?.end.home ?? false}
          fitKey={`${trip.id}-${trip.tracks.length}`}
          focus={focus}
          seamarks
          way={pins}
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
            <EngineSplit engine={trip.summary.engine} />
          </section>
          {trip.description ? (
            <section className="trip-description" aria-label={t('trip.description')}>
              <p>{trip.description}</p>
            </section>
          ) : null}
          <TripTracks trip={trip} base={base} onHover={setHoverId} />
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

/** The tracks of the trip, newest first, each linking to its page; the one pointed at is marked on the map (0.21). */
function TripTracks({ trip, base, onHover }: { trip: TripDetail; base: string; onHover: (id: string | null) => void }) {
  return (
    <section className="trip-tracks" aria-labelledby="trip-tracks-title">
      <h2 className="section-label" id="trip-tracks-title">
        {tn('count.tracks', trip.tracks.length)}
      </h2>
      {trip.tracks.length ? (
        <ol>
          {[...trip.tracks].reverse().map((track) => (
            <li key={track.id}>
              <TrackRow
                track={track}
                to={track.ended ? `${base}/tracks/${encodeURIComponent(track.id)}` : base}
                // the track page's back link then leads here instead of to the track list
                state={{ back: { to: `${base}/trips/${encodeURIComponent(trip.id)}`, label: trip.title } } satisfies BackState}
                onHover={onHover}
                numbers={
                  <>
                    {formatDistance(track.distance)} · {formatDuration(track.durationSeconds)}
                    {track.engine ? <SailedShare engine={track.engine} separator /> : null}
                  </>
                }
              />
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{trip.state === 'planned' ? t('trip.noTracksYet') : t('trip.noTracks')}</p>
      )}
    </section>
  )
}

/** Pencil next to the title: title, dates and description in the trip form. */
function EditTrip({ boatId, trip }: { boatId: string; trip: TripDetail }) {
  const [open, setOpen] = useState(false)
  const update = useUpdateTrip(boatId, trip.id)
  return (
    <>
      <button type="button" className="icon-button" onClick={() => setOpen(true)} aria-label={t('trip.edit')} title={t('trip.edit')}>
        <Icon name="pencil" size={18} />
      </button>
      {open ? (
        <TripForm
          trip={trip}
          busy={update.isPending}
          error={update.error}
          onClose={() => {
            setOpen(false)
            update.reset()
          }}
          onSave={(input) => update.mutate(input, { onSuccess: () => setOpen(false) })}
        />
      ) : null}
    </>
  )
}

function Actions({ boatId, trip, base }: { boatId: string; trip: TripDetail; base: string }) {
  const [dialog, setDialog] = useState<'delete' | null>(null)
  const remove = useDeleteTrip(boatId)
  const navigate = useNavigate()
  return (
    <section className="track-actions" aria-label={t('trip.actions')}>
      <ShareButton boatId={boatId} target={{ tripId: trip.id }} shares={trip.shares} tripEnd={trip.end} />
      <ExportMenu boatId={boatId} tripId={trip.id} disabled={!trip.tracks.length} />
      <button type="button" className="button-danger button-icon" onClick={() => setDialog('delete')} aria-label={t('trip.delete')} title={t('trip.delete')}>
        <Icon name="trash" size={18} />
      </button>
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
