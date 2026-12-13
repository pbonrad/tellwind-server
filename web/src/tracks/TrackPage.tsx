import { useCallback, useState, type ReactNode } from 'react'
import { TrackEnds, TrackOverview } from './TrackOverview.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { trackRoute } from '../dashboard/values.ts'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, Position, TrackDetail, Trip } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { Icon } from '../components/Icon.tsx'
import { SpeedWindCharts, type SeriesSource } from '../dashboard/HistoryCharts.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatDate, formatDateTime, formatDateTimeRange } from '../format/time.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { ShareButton, SharedBadge } from '../shares/ShareButton.tsx'
import { sharedTripsWith, useTrips } from '../trips/queries.ts'
import { SaveAsRoute } from '../planned/SaveAsRoute.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { TrackWeather, type ExpectedAt } from './TrackWeather.tsx'
import { TrackDescription } from './TrackDescription.tsx'
import { useDeleteTrack, useTrack } from './queries.ts'

/** Where the back link leads when the track was opened from elsewhere (a trip's page). */
export interface BackState {
  back: { to: string; label: string }
}

export const backFrom = (state: unknown): BackState['back'] | undefined => {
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
  const [expected, setExpected] = useState<ExpectedAt>(null)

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
          <div className="track-title-row">
            <h1>{trackRoute(track)}</h1>
            <Neighbours base={base} track={track} />
          </div>
          <p className="dash-status track-date">
            <span className="muted">{track.ended ? formatDateTimeRange(track.start.ts, track.end.ts) : formatDateTime(track.start.ts)}</span>
            {track.locked ? <span className="badge">{t('track.edited')}</span> : null}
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
          expected={expected}
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <TrackOverview track={track} />
          <TrackEnds track={track} boatId={boat.id} underway={!track.ended} />
          <TrackDescription track={track} boatId={boat.id} />
          <TrackTabs source={{ boatId: boat.id }} track={track} onExpected={setExpected} />
        </div>
        {/* outside what scrolls: always at the bottom */}
        <Actions boatId={boat.id} track={track} base={base} inSharedTrips={inSharedTrips} />
      </div>
    </div>
  )
}

/** Arrows to the boat's track before and after this one (by start); the back link stays as it was. */
function Neighbours({ base, track }: { base: string; track: TrackDetail }) {
  const state = useLocation().state as unknown
  const arrow = (which: 'previous' | 'next') => {
    const other = track[which]
    const name = t(which === 'previous' ? 'track.previous' : 'track.next')
    if (!other) {
      return (
        <span className="icon-button neighbour-link" aria-disabled="true" title={name}>
          <Icon name={which === 'previous' ? 'back' : 'chevron'} size={18} />
        </span>
      )
    }
    const route = `${other.startPlace?.name ?? '…'} → ${other.endPlace?.name ?? '…'}`
    const label = t('track.neighbour', { which: name, route, date: formatDate(other.start) })
    return (
      <Link className="icon-button neighbour-link" to={`${base}/${encodeURIComponent(other.id)}`} state={state} aria-label={label} title={label}>
        <Icon name={which === 'previous' ? 'back' : 'chevron'} size={18} />
      </Link>
    )
  }
  return (
    <nav className="neighbours" aria-label={t('nav.tracks')}>
      {arrow('previous')}
      {arrow('next')}
    </nav>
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
 * Share pages of a track under way add `instruments` as the first tab (where visitors start) and
 * `weatherNow` above the list; without `source` (charts not shared) there is no history tab.
 */
export function TrackTabs({
  source,
  track,
  instruments,
  weatherNow,
  onExpected,
}: {
  source: SeriesSource | null
  track: Pick<TrackDetail, 'id' | 'start' | 'end' | 'ended' | 'weather' | 'geometry' | 'distance'>
  instruments?: ReactNode
  weatherNow?: ReactNode
  /** Where the page's map shows the boat for the chart, weather or row the pointer is at (0.17). */
  onExpected?: (at: ExpectedAt) => void
}) {
  const [chosen, setTab] = useState<TrackTab | 'instruments' | null>(null)
  // the History charts' crosshair on the map, like the weather's
  const onPosition = useCallback((p: ExpectedAt) => onExpected?.(p), [onExpected])
  const select = (key: TrackTab | 'instruments') => {
    setTab(key)
    if (key === 'instruments') return
    try {
      localStorage.setItem(TAB_KEY, key)
    } catch {
      // storage disabled: the choice lasts until the page is left
    }
  }
  const tabs: Array<TabSpec<TrackTab | 'instruments'>> = []
  if (instruments) tabs.push({ key: 'instruments', label: t('tabs.instruments'), content: () => instruments })
  if (source) {
    tabs.push({
      key: 'history',
      label: t('tabs.history'),
      content: () => (
        <section className="history" aria-label={t('history.title')}>
          <SpeedWindCharts source={source} from={new Date(track.start.ts)} to={new Date(Date.parse(track.end.ts) + 1000)} cacheKey={`track-${track.id}`}
            idleHint={track.ended ? t('history.atEnd') : t('history.latest')}
            whole={track.ended}
            onPosition={onPosition}
          />
        </section>
      ),
    })
  }
  tabs.push({
    key: 'weather',
    label: t('tabs.weather'),
    content: () =>
      weatherNow || track.weather.length ? (
        <>
          {weatherNow}
          {track.weather.length ? (
            // tiles, charts and the table like a route's weather (0.17); under way the table's newest row first
            <TrackWeather weather={track.weather} line={track.geometry.coordinates} distance={track.distance} start={track.start.ts} end={track.end.ts} newestFirst={!!weatherNow} {...(onExpected ? { onExpected } : {})} />
          ) : null}
        </>
      ) : (
        <p className="tab-empty muted">{t('weather.unavailable')}</p>
      ),
  })
  const tab = chosen ?? (instruments ? 'instruments' : storedTab())
  return <Tabs tabs={tabs} selected={tabs.some((x) => x.key === tab) ? tab : tabs[0]!.key} onSelect={select} label={t('tabs.label')} className="track-tabs" />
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
      {track.ended ? <SaveAsRoute boatId={boatId} track={track} /> : null}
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
