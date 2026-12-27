import { OnTheWay, WayDetails, wayMarkers } from '../map/OnTheWay.tsx'
import { useWayOpened } from '../map/WayMarkers.tsx'
import { useMemo, useState, type ReactNode } from 'react'
import { TrackEnds, TrackOverview } from './TrackOverview.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { trackRoute } from '../dashboard/values.ts'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, TrackDetail, Trip } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { Icon } from '../components/Icon.tsx'
import type { SeriesSource } from './BoatCharts.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatDate, formatDateTime, formatDateTimeRange } from '../format/time.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { ShareButton, SharedBadge } from '../shares/ShareButton.tsx'
import { sharedTripsWith, useTrips } from '../trips/queries.ts'
import { SaveAsRoute } from '../planned/SaveAsRoute.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { TrackWeather } from './TrackWeather.tsx'
import { TrackBoat } from './TrackBoat.tsx'
import { NO_PASSAGE_MAP, type PassageMap } from '../weather/passage.ts'
import { TrackDescription } from './TrackDescription.tsx'
import { useCorrectTrackWay, useDeleteTrack, useTrack } from './queries.ts'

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
  const correctWay = useCorrectTrackWay(boat.id, trackId)
  const track = query.data
  // what the open tab shows on the map (0.20): the Boat tab's markers and boat, the Weather tab's level line too
  const [passageMap, setPassageMap] = useState<PassageMap>(NO_PASSAGE_MAP)
  // what it passed (0.23): the row pointed at, and the item whose pop-up is open
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const { opened, look, setOpened, show } = useWayOpened()
  const way = track?.onTheWay
  const markers = useMemo(
    () => (way && track ? wayMarkers(way, { start: track.start.position, end: track.end.position }) : null),
    [way, track],
  )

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
          // the Weather tab colours the line by level instead (owner's decision 2026-12-18)
          motoring={passageMap.levels?.length ? null : track.motoring}
          fitKey={track.id}
          {...passageMapProps(passageMap)}
          seamarks
          way={
            way && markers?.length
              ? { items: markers, quiet: !!passageMap.levels?.length, highlighted, opened, look, onOpen: setOpened, details: (id) => <WayDetails way={way} id={id} /> }
              : null
          }
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          {/* the wind is in the Weather tab's tiles (0.20, owner's decision) */}
          <TrackOverview track={track} wind={false} />
          <TrackEnds track={track} boatId={boat.id} underway={!track.ended} />
          <TrackDescription track={track} boatId={boat.id} />
          <TrackTabs
            source={{ boatId: boat.id }}
            track={track}
            onMap={setPassageMap}
            way={
              way ? (
                <OnTheWay
                  way={way}
                  airHeight={null}
                  owner={false}
                  highlighted={highlighted}
                  onHighlight={setHighlighted}
                  onOpen={show}
                  onCorrect={(featureId, change) => correctWay.mutateAsync({ featureId, change })}
                  subject="track"
                />
              ) : undefined
            }
          />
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

/** What a tab's `PassageMap` gives `BoatMap` (the track page and share pages). */
export function passageMapProps(m: PassageMap) {
  return { expected: m.expected, levels: m.levels, marked: m.marked, look: m.look ?? null, badges: m.badges, onLineAt: m.onHover ?? undefined }
}

type TrackTab = 'boat' | 'weather' | 'way'
const TAB_KEY = 'tellwind.trackTab'

/** The tab used last: Boat (History before 0.20), Weather or (0.23) On the way. */
function storedTab(): TrackTab {
  try {
    const stored = localStorage.getItem(TAB_KEY)
    return stored === 'weather' || stored === 'way' ? stored : 'boat'
  } catch {
    return 'boat'
  }
}

/**
 * The Boat and Weather tabs (release 0.20, owner's decisions 2026-12-18: Boat first, the one used last opens), each
 * like a route's weather: tiles choosing a chart, linked to the map (`onMap`). Share pages of a track under way add
 * `instruments` as the first tab (where visitors start) and `weatherNow` above the weather; without `source` (the
 * link does not let visitors open tracks) there is no Boat tab and the weather is the weather now only.
 */
export function TrackTabs({
  source,
  track,
  instruments,
  weatherNow,
  way,
  onMap,
}: {
  source: SeriesSource | null
  /** The "On the way" tab (0.23, the owner's track page; not on share pages). */
  way?: ReactNode
  track: Pick<TrackDetail, 'id' | 'start' | 'end' | 'ended' | 'geometry' | 'distance' | 'avgSpeed' | 'maxSpeed'>
  instruments?: ReactNode
  weatherNow?: ReactNode
  /** What the open tab shows on the page's map. */
  onMap: (m: PassageMap) => void
}) {
  const [chosen, setTab] = useState<TrackTab | 'instruments' | null>(null)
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
  if (source) tabs.push({ key: 'boat', label: t('tabs.boat'), content: () => <TrackBoat source={source} track={track} onMap={onMap} /> })
  tabs.push({
    key: 'weather',
    label: t('tabs.weather'),
    content: () =>
      source || weatherNow ? (
        <>
          {weatherNow}
          {source ? <TrackWeather source={'boatId' in source ? { boatId: source.boatId } : { token: source.token }} track={track} onMap={onMap} /> : null}
        </>
      ) : (
        <p className="tab-empty muted">{t('weather.unavailable')}</p>
      ),
  })
  if (way) tabs.push({ key: 'way', label: t('tabs.way'), content: () => way })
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
