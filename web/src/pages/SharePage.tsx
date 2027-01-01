import { useHarbourPins } from '../map/OnTheWay.tsx'
import { useMemo, useState, type ReactNode } from 'react'
import { BoatInfo } from '../components/BoatInfo.tsx'
import { EngineSplit, SailedShare } from '../tracks/EngineSplit.tsx'
import { useParams } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { MultiLineString, SharedLeg, SharedView, Track } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { ConnectionBanner } from '../components/ConnectionBanner.tsx'
import { UpdateBanner } from '../components/UpdateBanner.tsx'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { BoatStatusLabels, Instruments, MOORING_ZOOM, ValuesFrom, WeatherCard } from '../dashboard/DashboardPage.tsx'
import { MooringPanel, WeatherNowCard } from '../dashboard/MooringPanel.tsx'
import { firstValue, PATHS, shortEndName, trackRoute } from '../dashboard/values.ts'
import { formatDate, formatDateRange, formatDateTime } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { useNow } from '../live/useLiveDashboard.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { DestinationRow, DestinationSection } from '../planned/Destination.tsx'
import { ShareNotify } from '../shares/ShareNotify.tsx'
import { ShareUnitsMenu } from '../shares/ShareUnitsMenu.tsx'
import { useSharedView } from '../shares/useSharedView.ts'
import { passageMapProps, TrackTabs } from '../tracks/TrackPage.tsx'
import { NO_PASSAGE_MAP, type PassageMap } from '../weather/passage.ts'
import { TrackDescription } from '../tracks/TrackDescription.tsx'
import { TrackEnds, TrackOverview } from '../tracks/TrackOverview.tsx'
import { Loading, showError } from './misc.tsx'
import { usePageTitle } from '../app/title.ts'
import { TrackRow } from '../tracks/TrackRow.tsx'
import { LegList } from '../trips/LegList.tsx'
import { legsBehind, tracksBehind, wayPlanned } from '../trips/legs.ts'

/**
 * Public page behind a share link (no login): a trip or a single track on a map with its numbers;
 * while it is live also where the boat is now, its instruments and the weather. The server only
 * sends what the link may show (the shared time window, never battery values).
 */
export function SharePage() {
  const { token = '' } = useParams()
  const view = useSharedView(token)
  return (
    <ShareShell
      notify={view.data?.live ? { token, boatName: view.data.boat.name ?? t('app.name'), track: view.data.kind === 'track' } : undefined}
      units={view.data !== undefined}
    >
      {view.isPending ? (
        <Loading />
      ) : showError(view) || view.data === undefined ? (
        <ShareError error={view.error} onRetry={() => void view.refetch()} />
      ) : (
        <Shared token={token} v={view.data} offline={view.live === 'offline'} />
      )}
    </ShareShell>
  )
}

/** Frame of the public pages: brand and the light/dark switch, no navigation, no account. */
/** `notify`: a live share's bell (visitors' notifications, release 0.14); `units`: the units menu, not on a dead link's page. */
export function ShareShell({
  children,
  notify,
  units = true,
}: {
  children: ReactNode
  notify?: { token: string; boatName: string; track: boolean } | undefined
  units?: boolean
}) {
  return (
    <div className="shell share-shell">
      <header className="topbar">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={28} height={28} />
          <span>{t('app.name')}</span>
        </div>
        <div className="topbar-end">
          {notify ? <ShareNotify {...notify} /> : null}
          {units ? <ShareUnitsMenu /> : null}
          <ThemeToggle />
        </div>
      </header>
      <ConnectionBanner />
      <UpdateBanner />
      <main id="main" className="content" tabIndex={-1}>
        {children}
      </main>
    </div>
  )
}

export function ShareError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const gone = isApiError(error, 404)
  return (
    <section className="page">
      <div className="card empty" role="alert">
        <h1>{gone ? t('shared.gone') : t('error.title')}</h1>
        <p className="muted">{gone ? t('shared.goneText') : isApiError(error) ? error.message : t('error.offline')}</p>
        {gone ? null : (
          <p className="actions">
            <button type="button" className="button-primary" onClick={onRetry}>
              {t('error.retry')}
            </button>
          </p>
        )}
      </div>
    </section>
  )
}

/** One list for every render without a plan. */
const NO_LEGS: SharedLeg[] = []

/** "Kiel → Laboe"; while under way "Kiel → under way". */
export { trackRoute }

function Shared({ token, v, offline }: { token: string; v: SharedView; offline: boolean }) {
  const now = useNow()
  // a shared track's weather: the boat where the pointer is on its charts or table (0.17)
  const [passageMap, setPassageMap] = useState<PassageMap>(NO_PASSAGE_MAP)
  // finished tracks and the one under way, oldest first
  const all = useMemo(() => (v.track ? [...v.tracks, v.track] : v.tracks), [v.tracks, v.track])
  const first = all[0]
  const last = all[all.length - 1]
  const single = v.kind === 'track' ? (last ?? null) : null
  const title = v.trip ? v.trip.title : single ? trackRoute(single) : t('share.title')
  const boatName = v.boat.name ?? t('shared.aBoat')

  usePageTitle(title, boatName)

  const lines = useMemo<MultiLineString | null>(
    () => (all.length ? { type: 'MultiLineString', coordinates: all.map((tr) => tr.geometry.coordinates) } : null),
    [all],
  )
  // mooring mode (a current trip while the boat lies still): where it lies, close up, no tracks on the map
  const mooring = v.live ? v.mooring : null
  const position = mooring ? mooring.position : v.live ? (v.latest?.position ?? null) : null
  const mapTracks = mooring ? null : lines
  // the track pointed at in a trip's list (0.21): marked on the map, the others faded
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [hoverLeg, setHoverLeg] = useState<number | null>(null)
  const legs = v.plan ?? NO_LEGS
  const focus = useMemo(
    () => (mooring ? null : (all.find((tr) => tr.id === hoverId)?.geometry ?? (hoverLeg === null ? null : (legs[hoverLeg]?.geometry ?? null)))),
    [all, hoverId, mooring, legs, hoverLeg],
  )
  // the way to the destination, and the legs planned after it where the link shows them
  const ahead = useMemo(() => (mooring ? null : wayPlanned(legs, v.live ? v.destination : null)), [legs, v.live, v.destination, mooring])
  // before the first track of a planned trip: where the plan starts and ends, and no numbers yet
  const plannedEnds = !all.length && !v.live && legs.length ? { from: legs[0]!.from, to: legs[legs.length - 1]!.to } : null
  const direction = firstValue(v.latest ?? undefined, PATHS.headingTrue, PATHS.cog, PATHS.headingMagnetic)
  // the pins open the harbour there (0.23): only the shared tracks' own ends, as the pins are
  const pins = useHarbourPins(mooring ? null : (first?.start ?? null), !v.live && last?.ended ? last.end : null)
  const weather = v.weather.length ? v.weather[v.weather.length - 1]! : null
  const values = { latest: v.latest, weather: v.live ? weather : null, track: v.track }
  // while live: the weather where the boat is now with the forecast (as on the dashboard), else the newest stored
  const boatAt = v.live ? v.latest?.position : null
  const liveWeather = boatAt ? (
    <WeatherNowCard source={{ token }} position={boatAt} now={now} fallback={weather} />
  ) : v.live && weather ? (
    <WeatherCard weather={weather} now={now} />
  ) : null
  // under way only: the server never sends the next destination of a boat that lies still
  const destination = v.live && !mooring && v.destination ? <DestinationRow destination={v.destination} now={now} offline={v.status?.state === 'offline'} /> : null

  return (
    <div className="dash track-page share-page">
      <header className="dash-header">
        <div className="dash-title">
          <p className="share-boat muted">
            <Icon name="boat" size={16} /> <span className="share-boat-name">{boatName}</span>
            <BoatInfo name={boatName} details={v.boat} />
          </p>
          <h1>{title}</h1>
          <p className="dash-status">
            {v.live && v.status ? <BoatStatusLabels status={v.status} now={now} lastSeen="offline" /> : null}
            <span className="muted">
              {v.trip ? formatDateRange(v.trip.start, v.trip.end) : single ? formatDate(single.start.ts) : null}
            </span>
            {v.trip?.state === 'planned' ? <span className="badge">{t('trips.plannedBadge')}</span> : null}
          </p>
          {v.trip?.state === 'past' && last?.ended ? (
            // a plain ending for visitors: the trip is over and where the boat ended up
            <p className="share-ended">
              <Icon name="anchor" size={16} />
              {t(last.end.home ? 'shared.tripOverHome' : 'shared.tripOver', { place: shortEndName(last.end) })}
            </p>
          ) : null}
        </div>
        <span role="status">
          {v.live ? (
            offline ? (
              <span className="live-badge live-offline" title={t('live.offline.hint')}>
                <span className="live-dot" aria-hidden="true" />
                {t('live.offline')}
              </span>
            ) : v.status?.state === 'offline' ? null : (
              // "LIVE" only while the boat sends: an offline boat says so in its status (sailor review S11)
              <span className="badge-live">{t('shared.live')}</span>
            )
          ) : null}
        </span>
      </header>

      {all.length || position || legs.length ? (
        <div className="dash-map">
          <BoatMap
            track={mapTracks}
            start={mooring ? null : ((first?.start ?? plannedEnds?.from)?.position ?? null)}
            end={!v.live && last?.ended ? last.end.position : (plannedEnds?.to.position ?? null)}
            startHome={(first?.start ?? plannedEnds?.from)?.home ?? false}
            endHome={(last?.end ?? plannedEnds?.to)?.home ?? false}
            boat={position ? { position, direction } : null}
            motoring={mooring || passageMap.levels?.length ? null : v.motoring}
            ahead={ahead}
            fitKey={mooring ? 'mooring' : `${all.length}-${legs.length}`}
            {...(mooring ? { maxZoom: MOORING_ZOOM } : {})}
            defaultStyle="standard"
            {...passageMapProps(passageMap)}
            focus={focus}
            seamarks
            way={pins}
          />
        </div>
      ) : null}

      <div className="dash-panel">
        <div className="tab-panel track-panel">
          {mooring ? (
            <MooringPanel
              mooring={mooring}
              trackHref={v.trackDetails && mooring.lastTrackId ? `/share/${encodeURIComponent(token)}/tracks/${encodeURIComponent(mooring.lastTrackId)}` : null}
              now={now}
            />
          ) : null}
          {!mooring && v.live && v.latest && v.status?.state === 'offline' ? <ValuesFrom ts={v.latest.ts} /> : null}
          {single ? (
            <>
              <TrackOverview track={single} />
              <TrackEnds track={single} underway={v.live} destination={destination} />
              <TrackDescription track={single} />
            </>
          ) : !all.length ? null : (
            // no totals before the first track: "0.00 nm" looked broken to visitors (sailor review)
            <section className="track-summary" aria-label={t('track.summary')}>
              <div className="track-stats share-trip-stats">
                <Stat label={t('dash.distance')} text={formatDistance(v.summary.distance)} />
                <Stat label={t('trip.tracks')} text={String(v.summary.trackCount)} />
                <Stat label={t('trips.underwayTime')} text={formatDuration(v.summary.underwaySeconds)} />
              </div>
              <EngineSplit engine={v.summary.engine} />
            </section>
          )}
          {!single && destination ? <DestinationSection>{destination}</DestinationSection> : null}

          {mooring ? (
            // mooring mode (0.17, owner's decision: as under way): the same tabs in the same order, Weather first
            <LiveTripTabs
              key="moored"
              first="weather"
              instruments={
                v.latest ? (
                  <>
                    {v.status?.state === 'offline' ? <ValuesFrom ts={v.latest.ts} /> : null}
                    <Instruments d={values} plain />
                  </>
                ) : (
                  <p className="tab-empty muted">{t('dash.noInstruments')}</p>
                )
              }
              weather={<WeatherNowCard source={{ token }} position={mooring.position} now={now} />}
              tracks={<TripTracks v={v} all={all} token={token} onHover={setHoverId} onHoverLeg={setHoverLeg} />}
            />
          ) : v.trip && v.live && v.latest ? (
            // a trip under way: what the boat does now, its weather and the tracks, one tap apart
            <LiveTripTabs
              key="underway"
              instruments={<Instruments d={values} plain />}
              weather={liveWeather ?? <p className="tab-empty muted">{t('weather.unavailable')}</p>}
              tracks={<TripTracks v={v} all={all} token={token} onHover={setHoverId} onHoverLeg={setHoverLeg} />}
            />
          ) : (
            <>
              {v.trip && v.live && v.latest ? <Instruments d={values} plain /> : null}
              {v.trip ? <TripTracks v={v} all={all} token={token} onHover={setHoverId} onHoverLeg={setHoverLeg} /> : null}
              {v.trip ? liveWeather : null}
              {single ? (
                // like the track page; under way also the instruments (first) and the weather now
                <TrackTabs
                  source={v.trackDetails ? { token, trackId: single.id } : null}
                  track={single}
                  {...(v.live && v.latest ? { instruments: <Instruments d={values} plain /> } : {})}
                  {...(liveWeather ? { weatherNow: liveWeather } : {})}
                  onMap={setPassageMap}
                />
              ) : null}
            </>
          )}

          <p className="share-foot muted">
            {v.expiresAt ? t('shared.until', { when: formatDateTime(v.expiresAt) }) : t('shared.byTellwind')}
          </p>
        </div>
      </div>
    </div>
  )
}

type LiveTab = 'instruments' | 'weather' | 'tracks'

/**
 * Tabs of a shared trip while it is live; visitors start on the instruments under way, on the weather while the boat
 * lies moored (`first`); nothing remembered.
 */
function LiveTripTabs({ instruments, weather, tracks, first = 'instruments' }: { instruments: ReactNode; weather: ReactNode; tracks: ReactNode; first?: LiveTab }) {
  const [tab, setTab] = useState<LiveTab>(first)
  const tabs: Array<TabSpec<LiveTab>> = [
    { key: 'instruments', label: t('tabs.instruments'), content: () => instruments },
    { key: 'weather', label: t('tabs.weather'), content: () => weather },
    { key: 'tracks', label: t('tabs.tracks'), content: () => tracks },
  ]
  return <Tabs tabs={tabs} selected={tab} onSelect={setTab} label={t('tabs.label')} className="track-tabs share-tabs" />
}

/** The trip's description and its tracks, newest first; finished ones open when the link allows it; the one pointed at is marked on the map (0.21). */
function TripTracks({ v, all, token, onHover, onHoverLeg }: { v: SharedView; all: Track[]; token: string; onHover: (id: string | null) => void; onHoverLeg: (index: number | null) => void }) {
  if (!v.trip) return null
  const plan = v.plan ?? NO_LEGS
  const ahead = plan.slice(legsBehind(plan))
  const sailed = ahead.length ? tracksBehind(all, plan) : []
  const items = (tracks: Track[], done = false) => (
    <ol>
      {tracks.map((track) => {
        const details = v.trackDetails && track.ended
        return (
          <li key={track.id}>
            <TrackRow
              track={track}
              done={done}
              visitor
              to={details ? `/share/${encodeURIComponent(token)}/tracks/${encodeURIComponent(track.id)}` : undefined}
              onHover={onHover}
              numbers={
                <>
                  {formatDistance(track.distance)} · {formatDuration(track.durationSeconds)}
                  {track.engine ? <SailedShare engine={track.engine} separator /> : null}
                </>
              }
            />
          </li>
        )
      })}
    </ol>
  )
  return (
    <>
      {v.trip.description ? (
        <section className="trip-description" aria-label={t('trip.description')}>
          <p>{v.trip.description}</p>
        </section>
      ) : null}
      {ahead.length ? (
        <section className="trip-legs" aria-labelledby="share-legs-title">
          <h2 className="section-label" id="share-legs-title">
            {t('legs.sharedTitle')}
          </h2>
          {/* one list: the tracks in the place of the legs sailed */}
          {sailed.length ? <div className="trip-tracks">{items(sailed, true)}</div> : null}
          <LegList legs={ahead} behind={plan.slice(0, plan.length - ahead.length)} visitor onHover={onHoverLeg} />
          <p className="muted legs-note">{t('legs.sharedNote')}</p>
        </section>
      ) : null}
      {ahead.length ? null : (
      <section className="trip-tracks" aria-labelledby="share-tracks-title">
        <h2 className="section-label" id="share-tracks-title">
          {all.length ? tn('count.tracks', all.length) : t('trip.tracks')}
        </h2>
        {all.length ? (
          items([...all].reverse())
        ) : (
          <p className="muted">
            {v.trip.state === 'planned' ? t('trip.noTracksYet') : v.trip.state === 'current' ? t('trip.noTracksSoFar') : t('trip.noTracks')}
          </p>
        )}
      </section>
      )}
    </>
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

