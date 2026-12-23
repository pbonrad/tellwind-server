import { useHarbourPins } from '../map/OnTheWay.tsx'
import { useMemo, useState } from 'react'
import { EngineSplit, SailedShare } from '../tracks/EngineSplit.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import type { BoatWithStatus, MultiLineString, TripDetail } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { ShareButton, SharedBadge } from '../shares/ShareButton.tsx'
import { ExportMenu } from '../tracks/ExportMenu.tsx'
import { draftOf, tripInput, type TripDraft } from './TripForm.tsx'
import { TripLegs } from './TripLegs.tsx'
import { useDestination } from '../planned/queries.ts'
import { sameHarbour, tracksBehind, wayPlanned } from './legs.ts'
import { tripRoute } from './TripsPage.tsx'
import { useDeleteTrip, useTrip, useUpdateTrip } from './queries.ts'
import type { BackState } from '../tracks/TrackPage.tsx'
import { TrackRow } from '../tracks/TrackRow.tsx'

/** One trip: its tracks on a map, summary, description, the tracks (linked), edit, export, delete. */
export function TripPage() {
  const boat = useOutletContext<BoatWithStatus>()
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
  // its fields while it is edited
  const [draft, setDraft] = useState<TripDraft | null>(null)
  const [hoverLeg, setHoverLeg] = useState<number | null>(null)
  const focus = useMemo(
    () => trip?.tracks.find((tr) => tr.id === hoverId)?.geometry ?? (hoverLeg === null ? null : (trip?.legs[hoverLeg]?.geometry ?? null)),
    [trip, hoverId, hoverLeg],
  )
  // the legs still to be sailed, dashed; none once the trip is over. The one being sailed only from the boat on, once its
  // end is the destination: the track shows the rest
  const sailing = trip?.legs.find((l) => l.state === 'underway')
  const bound = useDestination(boat.id, !!sailing).data
  const ahead = useMemo(() => (trip ? wayPlanned(trip.legs, sailing && bound?.line && sameHarbour(bound, sailing.to) ? bound : null) : null), [trip, sailing, bound])
  // the pins open the harbour there (0.23): the first track's start, the last one's end
  const lastTrack = trip?.tracks[trip.tracks.length - 1]
  const pins = useHarbourPins(trip?.tracks[0]?.start ?? null, lastTrack?.ended ? lastTrack.end : null)

  if (query.isPending) return <Loading />
  if (showError(query) || !trip) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}`
  const first = trip.tracks[0]
  const last = trip.tracks[trip.tracks.length - 1]
  const route = tripRoute(trip)
  const sailed = tracksBehind(trip.tracks, trip.legs)
  // before the first track the pins show where the plan starts and ends
  const plannedEnds = trip.tracks.length || trip.state === 'past' ? null : { start: trip.legs[0]?.from, end: trip.legs[trip.legs.length - 1]?.to }

  return (
    <div className="dash track-page trip-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={`${base}/trips`}>
            <Icon name="back" size={16} />
            {t('nav.trips')}
          </Link>
          <TripHead key={trip.id} boatId={boat.id} trip={trip} draft={draft} setDraft={setDraft} />
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={trip.id}
          track={lines}
          start={(plannedEnds?.start ?? first?.start)?.position ?? null}
          end={plannedEnds?.end?.position ?? (last?.ended ? last.end.position : null)}
          startHome={(plannedEnds?.start ?? first?.start)?.home ?? false}
          endHome={(plannedEnds?.end ?? last?.end)?.home ?? false}
          ahead={ahead}
          fitKey={`${trip.id}-${trip.tracks.length}-${trip.legs.map((l) => `${l.routeId}${l.reverse ? 'r' : ''}`).join(',')}`}
          focus={focus}
          seamarks
          way={pins}
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          {/* nothing sailed yet but planned: the legs say it all, three zeros would say nothing */}
          {trip.tracks.length || trip.state === 'past' || !trip.plan ? (
          <section className="track-summary" aria-label={t('track.summary')}>
            <div className="track-stats">
              <Stat label={t('dash.distance')} text={formatDistance(trip.summary.distance)} />
              <Stat label={t('trip.tracks')} text={String(trip.summary.trackCount)} />
              <Stat label={t('trips.underwayTime')} text={formatDuration(trip.summary.underwaySeconds)} />
            </div>
            {route ? <p className="track-wind">{route}</p> : null}
            <EngineSplit engine={trip.summary.engine} />
          </section>
          ) : null}
          {draft ? (
            <section className="trip-description">
              <textarea
                form={EDIT_FORM}
                className="inline-field"
                aria-label={t('trip.description')}
                placeholder={t('trip.description')}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                maxLength={10000}
                rows={1}
              />
            </section>
          ) : trip.description ? (
            <section className="trip-description" aria-label={t('trip.description')}>
              <p>{trip.description}</p>
            </section>
          ) : null}
          <TripLegs
            boat={boat}
            trip={trip}
            onHover={setHoverLeg}
            tracks={sailed.length ? <div className="trip-tracks"><TrackItems done tracks={sailed} trip={trip} base={base} onHover={setHoverId} /></div> : null}
          />
          {/* with a plan the tracks stand in its list; nothing to list before the first one */}
          {trip.state === 'past' || (trip.tracks.length && !trip.legs.length) ? <TripTracks trip={trip} base={base} onHover={setHoverId} /> : null}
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

function TrackItems({ done = false, tracks, trip, base, onHover }: { done?: boolean; tracks: TripDetail['tracks']; trip: TripDetail; base: string; onHover: (id: string | null) => void }) {
  return (
    <ol>
      {tracks.map((track) => (
        <li key={track.id}>
          <TrackRow
            track={track}
            done={done}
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
        <TrackItems tracks={[...trip.tracks].reverse()} trip={trip} base={base} onHover={onHover} />
      ) : (
        <p className="muted">{t('trip.noTracks')}</p>
      )}
    </section>
  )
}

/** The description's field belongs to the form in the header. */
const EDIT_FORM = 'trip-edit'

/**
 * Title, dates and state. The pencil turns them, and the description further down, into fields where they stand, and
 * itself into ✓ and ✕: the page keeps its layout (owner's wish 2026-12-23). The badges, which follow from the dates, make
 * room for the fields.
 */
function TripHead({ boatId, trip, draft, setDraft }: { boatId: string; trip: TripDetail; draft: TripDraft | null; setDraft: (draft: TripDraft | null) => void }) {
  const update = useUpdateTrip(boatId, trip.id)
  // the pencil comes back with the focus it had
  const [edited, setEdited] = useState(false)
  if (draft) {
    const { input, order } = tripInput(draft, trip)
    const close = () => {
      setDraft(null)
      update.reset()
    }
    return (
      <form
        id={EDIT_FORM}
        aria-label={t('trip.editTitle')}
        onSubmit={(e) => {
          e.preventDefault()
          if (input) update.mutate(input, { onSuccess: close })
        }}
      >
        <div className="trip-title">
          <input
            className="inline-field"
            aria-label={t('trip.title')}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            required
            maxLength={200}
            autoFocus
          />
          <button type="submit" className="icon-button trip-save" disabled={update.isPending || !input} aria-label={t('trip.save')} title={t('trip.save')}>
            <Icon name="check" size={20} />
          </button>
          <button type="button" className="icon-button" onClick={close} aria-label={t('common.cancel')} title={t('common.cancel')}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="muted track-date trip-dates">
          <input
            type="date"
            className="inline-field"
            aria-label={t('trip.start')}
            value={draft.start}
            onChange={(e) => setDraft({ ...draft, start: e.target.value })}
            required
          />
          –
          <input
            type="date"
            className="inline-field"
            aria-label={t('trip.end')}
            value={draft.end}
            min={draft.start}
            onChange={(e) => setDraft({ ...draft, end: e.target.value })}
            required
            aria-invalid={order}
          />
        </div>
        {order ? <p className="form-error">{t('trip.endBeforeStart')}</p> : null}
        {update.error ? (
          <p className="form-error" role="alert">
            {errorText(update.error)}
          </p>
        ) : null}
      </form>
    )
  }
  return (
    <>
      <div className="trip-title">
        <h1>{trip.title}</h1>
        <button
          type="button"
          className="icon-button"
          autoFocus={edited}
          onClick={() => {
            setEdited(true)
            setDraft(draftOf(trip))
          }}
          aria-label={t('trip.edit')}
          title={t('trip.edit')}
        >
          <Icon name="pencil" size={18} />
        </button>
      </div>
      <p className="muted track-date">
        {formatDateRange(trip.start, trip.end)}
        {trip.state === 'current' ? <span className="badge-live">{t('trips.now')}</span> : null}
        {trip.state === 'planned' ? <span className="badge">{t('trips.plannedBadge')}</span> : null}
        <SharedBadge shares={trip.shares} />
      </p>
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
