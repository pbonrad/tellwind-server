import { useEffect, useState, type FormEvent } from 'react'
import { EngineSplit } from './EngineSplit.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { trackRoute } from '../dashboard/values.ts'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, PlaceInput, TrackDetail, TrackEnd, Trip, WeatherObservation } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { SpeedWindCharts, type SeriesSource } from '../dashboard/HistoryCharts.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { countryName, Flag } from '../stats/flags.tsx'
import { formatDate, formatDateTime, formatTime } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatPosition, formatSpeed, formatWindSpeed } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { ShareButton, SharedBadge } from '../shares/ShareButton.tsx'
import { sharedTripsWith, useTrips } from '../trips/queries.ts'
import { ExportMenu } from './ExportMenu.tsx'
import { TrackDescription } from './TrackDescription.tsx'
import { windRange } from './TracksPage.tsx'
import { useDeleteTrack, useTrack, useUpdateTrack } from './queries.ts'

/** Where the back link leads when the track was opened from elsewhere (a trip's page). */
export interface BackState {
  back: { to: string; label: string }
}

const backFrom = (state: unknown): BackState['back'] | undefined => {
  const back = (state as Partial<BackState> | null)?.back
  return back && typeof back.to === 'string' && typeof back.label === 'string' ? back : undefined
}

/** One track: map, summary, places (editable), speed and wind charts, weather, export, delete. */
export function TrackPage() {
  const boat = useOutletContext<Boat>()
  const { trackId = '' } = useParams()
  const back = backFrom(useLocation().state)
  const trips = useTrips(boat.id)
  const query = useTrack(boat.id, trackId)
  const track = query.data

  usePageTitle(track ? trackRoute(track) : t('nav.tracks'), boatName(boat))
  if (query.isPending) return <Loading />
  if (showError(query) || !track) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}/tracks`
  const inSharedTrips = sharedTripsWith(track, trips.data)

  return (
    <div className="dash track-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={back?.to ?? base}>
            <Icon name="back" size={16} />
            {back?.label ?? t('nav.tracks')}
          </Link>
          <h1>{trackRoute(track)}</h1>
          <p className="muted track-date">
            {formatDate(track.start.ts)}
            {track.locked ? <span className="badge">{t('track.edited')}</span> : null}
            {!track.ended ? <span className="badge-live">{t('tracks.current')}</span> : null}
            <SharedBadge shares={track.shares} />
            {inSharedTrips.length ? (
              // one badge: to the trip, or with several (overlapping trips) to the trip list
              <Link
                className="badge badge-link"
                to={`/boats/${encodeURIComponent(boat.id)}/trips${inSharedTrips.length === 1 ? `/${encodeURIComponent(inSharedTrips[0]!.id)}` : ''}`}
                title={tn('share.inTripHint', inSharedTrips.length, { title: inSharedTrips.map((trip) => `"${trip.title}"`).join(', ') })}
              >
                {tn('share.inTrips', inSharedTrips.length)}
              </Link>
            ) : null}
          </p>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={track.id}
          track={track.geometry}
          start={track.start.position}
          end={track.ended ? track.end.position : null}
          startHome={track.start.home}
          endHome={track.end.home}
          motoring={track.motoring}
          fitKey={track.id}
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <section className="track-summary" aria-label={t('track.summary')}>
            <div className="track-stats">
              <Stat label={t('dash.duration')} text={formatDuration(track.durationSeconds)} />
              <Stat label={t('dash.distance')} text={formatDistance(track.distance)} />
              <Stat label={t('dash.avgSpeed')} text={formatSpeed(track.avgSpeed)} />
              <Stat label={t('track.maxSpeed')} text={formatSpeed(track.maxSpeed)} />
            </div>
            {track.trueWind ? (
              <p className="track-wind">
                <span className="muted">{t('tracks.tws')}</span> {windRange(track.trueWind)}
                {track.trueWind.gust !== null ? (
                  <>
                    {' · '}
                    <span className="muted">{t('track.gustsUpTo')}</span> {formatWindSpeed(track.trueWind.gust)}
                  </>
                ) : null}
              </p>
            ) : null}
            <EngineSplit engine={track.engine} />
          </section>
          <Places boatId={boat.id} track={track} />
          <TrackDescription track={track} boatId={boat.id} />
          <TrackTabs source={{ boatId: boat.id }} track={track} />
        </div>
        {/* outside what scrolls: always at the bottom */}
        <Actions boatId={boat.id} track={track} base={base} inSharedTrips={inSharedTrips} />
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

/** Start and end with place, time and position; each name can be corrected or reset to automatic. */
function Places({ boatId, track }: { boatId: string; track: TrackDetail }) {
  const update = useUpdateTrack(boatId, track.id)
  const [editing, setEditing] = useState<'start' | 'end' | null>(null)
  // after "back to automatic" the server looks the name up again: say so instead of showing the position
  const [lookingUp, setLookingUp] = useState<Partial<Record<'start' | 'end', number>>>({})
  const isLookingUp = (key: 'start' | 'end', end: TrackEnd) => !end.place && (lookingUp[key] ?? 0) > Date.now()
  useEffect(() => {
    const until = Math.max(0, ...Object.values(lookingUp).map((v) => v ?? 0))
    if (until <= Date.now()) return
    const timer = setTimeout(() => setLookingUp({}), until - Date.now())
    return () => clearTimeout(timer)
  }, [lookingUp])
  const ends: Array<{ key: 'start' | 'end'; end: TrackEnd; label: string }> = [
    { key: 'start', end: track.start, label: t('track.start') },
    ...(track.ended ? [{ key: 'end' as const, end: track.end, label: t('track.end') }] : []),
  ]
  const save = (key: 'start' | 'end', place: PlaceInput | null) =>
    update.mutate(key === 'start' ? { startPlace: place } : { endPlace: place }, {
      onSuccess: () => {
        setEditing(null)
        if (place === null) setLookingUp((l) => ({ ...l, [key]: Date.now() + 90_000 }))
      },
    })

  return (
    <section className="places" aria-label={t('track.places')}>
      <h2 className="section-label">{t('track.places')}</h2>
      <ol>
        {ends.map(({ key, end, label }) => (
          <li key={key} className="place">
            <PinIcon kind={key} size={18} home={end.home} />
            <div className="place-main">
              <p className="place-name">
                <span className="visually-hidden">{label}: </span>
                {end.place ? (
                  <>
                    {end.place.country ? <Flag code={end.place.country} /> : null}
                    {end.place.name}
                  </>
                ) : isLookingUp(key, end) ? (
                  <span className="muted" role="status">
                    {t('track.lookingUp')}
                  </span>
                ) : (
                  // no name (offshore, at anchor, not looked up): where it is instead
                  formatPosition(end.position.latitude, end.position.longitude)
                )}
                {end.placeEdited ? <span className="badge">{t('track.placeEdited')}</span> : null}
                {editing !== key ? (
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => setEditing(key)}
                    aria-label={`${t('track.editPlace')}: ${label}`}
                    title={t('track.editPlace')}
                  >
                    <Icon name="pencil" size={16} />
                  </button>
                ) : null}
              </p>
              <p className="muted place-meta">
                {end.home ? `${t('track.homeHarbourMeta')} · ` : ''}
                {end.place?.country ? `${countryName(end.place.country)} · ` : ''}
                {formatDateTime(end.ts)}
              </p>
              {editing === key ? (
                <PlaceForm
                  initial={end.place}
                  busy={update.isPending}
                  error={update.error?.message}
                  onCancel={() => {
                    setEditing(null)
                    update.reset()
                  }}
                  onSave={(place) => save(key, place)}
                  {...(end.placeEdited ? { onAutomatic: () => save(key, null) } : {})}
                />
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function PlaceForm({
  initial,
  busy,
  error,
  onSave,
  onCancel,
  onAutomatic,
}: {
  initial: TrackEnd['place']
  busy: boolean
  error: string | undefined
  onSave: (place: PlaceInput) => void
  onCancel: () => void
  /** Only for a corrected name: drop the correction, look the place up again. */
  onAutomatic?: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [state, setState] = useState(initial?.state ?? '')
  const [country, setCountry] = useState(initial?.country ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSave({ name: name.trim(), country: country.trim().toUpperCase(), ...(state.trim() ? { state: state.trim() } : {}) })
  }
  return (
    <form className="place-form" onSubmit={submit}>
      <label className="field">
        <span>{t('track.placeName')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoFocus />
      </label>
      <div className="place-form-row">
        <label className="field">
          <span>{t('track.placeState')}</span>
          <input value={state} onChange={(e) => setState(e.target.value)} maxLength={200} />
        </label>
        <label className="field field-short">
          <span>{t('track.placeCountry')}</span>
          <input
            value={country}
            onChange={(e) => setCountry(e.target.value.toUpperCase())}
            required
            pattern="[A-Za-z]{2}"
            maxLength={2}
            title={t('track.placeCountryHint')}
          />
        </label>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="button-primary" disabled={busy}>
          {t('track.savePlace')}
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        {onAutomatic ? (
          <button type="button" className="button-quiet form-actions-end" disabled={busy} onClick={onAutomatic}>
            <Icon name="undo" size={16} />
            {t('track.automaticPlace')}
          </button>
        ) : null}
      </div>
    </form>
  )
}

type TrackTab = 'history' | 'weather'
const TAB_KEY = 'tellwind.trackTab'

function storedTab(): TrackTab {
  try {
    return localStorage.getItem(TAB_KEY) === 'weather' ? 'weather' : 'history'
  } catch {
    return 'history'
  }
}

/**
 * Charts and weather as tabs, so a long passage's weather list doesn't push the actions far down.
 * The weather tab is always there (a short note without weather); the choice is remembered.
 */
export function TrackTabs({
  source,
  track,
}: {
  source: SeriesSource
  track: Pick<TrackDetail, 'id' | 'start' | 'end' | 'ended' | 'weather'>
}) {
  const [tab, setTab] = useState<TrackTab>(storedTab)
  const select = (key: TrackTab) => {
    setTab(key)
    try {
      localStorage.setItem(TAB_KEY, key)
    } catch {
      // storage disabled: the choice lasts until the page is left
    }
  }
  const tabs: Array<TabSpec<TrackTab>> = [
    {
      key: 'history',
      label: t('tabs.history'),
      content: () => (
        <section className="history" aria-label={t('history.title')}>
          <SpeedWindCharts source={source} from={new Date(track.start.ts)} to={new Date(Date.parse(track.end.ts) + 1000)} cacheKey={`track-${track.id}`}
            idleHint={track.ended ? t('history.atEnd') : t('history.latest')}
          />
        </section>
      ),
    },
    {
      key: 'weather',
      label: t('tabs.weather'),
      content: () =>
        track.weather.length ? <WeatherList weather={track.weather} /> : <p className="tab-empty muted">{t('weather.unavailable')}</p>,
    },
  ]
  return <Tabs tabs={tabs} selected={tab} onSelect={select} label={t('tabs.label')} className="track-tabs" />
}

function WeatherList({ weather }: { weather: WeatherObservation[] }) {
  return (
    <section className="weather-track" aria-label={t('track.weather')}>
      <ul>
        {weather.map((w) => (
          <li key={w.recordTs}>
            <span className="weather-track-time">{formatTime(w.recordTs)}</span>
            <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={26} label={w.description ?? w.condition ?? undefined} />
            <span className="weather-track-temp">{format('temperature', w.temperature)}</span>
            <span className="weather-track-wind">
              {format('windSpeed', w.windSpeed)}
              {w.windDirection !== null ? <span className="muted"> {format('bearing', w.windDirection)}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Actions({
  boatId,
  track,
  base,
  inSharedTrips,
}: {
  boatId: string
  track: TrackDetail
  base: string
  inSharedTrips: Trip[]
}) {
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteTrack(boatId)
  const navigate = useNavigate()
  return (
    <section className="track-actions" aria-label={t('track.actions')}>
      {track.ended ? (
        <Link className="button-secondary replay-link" to={`${base}/${encodeURIComponent(track.id)}/replay`} title={t('replay.button')}>
          <Icon name="play" size={18} />
          <span className="visually-hidden">{t('replay.button')}</span>
        </Link>
      ) : null}
      <ShareButton
        boatId={boatId}
        target={{ trackId: track.id }}
        shares={track.shares}
        alsoIn={inSharedTrips.map((trip) => ({ title: trip.title, to: `/boats/${encodeURIComponent(boatId)}/trips/${encodeURIComponent(trip.id)}` }))}
      />
      <ExportMenu boatId={boatId} trackIds={[track.id]} />
      {track.ended ? (
        <Link className="button-secondary button-icon edit-link" to={`${base}/${encodeURIComponent(track.id)}/edit`} title={t('edit.button')}>
          <Icon name="scissors" size={18} />
          <span className="visually-hidden">{t('edit.button')}</span>
        </Link>
      ) : null}
      <button type="button" className="button-danger button-icon" onClick={() => setConfirming(true)} aria-label={t('track.delete')} title={t('track.delete')}>
        <Icon name="trash" size={18} />
      </button>
      {confirming ? (
        <Dialog
          title={t('track.deleteTitle')}
          onClose={() => {
            setConfirming(false)
            remove.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(track.id, { onSuccess: () => void navigate(base, { replace: true }) })}
              >
                {t('track.deleteConfirm')}
              </button>
            </>
          }
        >
          <p>
            {t('track.deleteText', {
              route: `${shortEndName(track.start)} → ${track.ended ? shortEndName(track.end) : t('dash.underway')}`,
              date: formatDate(track.start.ts),
            })}
          </p>
          <p className="muted">{t('track.deleteDetails')}</p>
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
