import { holdScroll } from '../components/holdScroll.ts'
import { useRef, useCallback, useMemo, useState, type ReactNode } from 'react'
import { AheadWarning, OnTheWay, useHarbourPins, WayDetails, wayMarkers, wayStillAhead } from '../map/OnTheWay.tsx'
import { BoatInfo } from '../components/BoatInfo.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router'
import type { Dashboard, OnTheWay as OnTheWayData, PlannedRoute, Status, Track, UserBoat, WeatherNow, WeatherObservation } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatEtaAbout } from '../format/eta.ts'
import { dayKey, formatDateTime, formatLastSeen, formatRelative, formatTime, formatWeekdayTime } from '../format/time.ts'
import { format, formatDistance, formatDuration, measure, type Quantity } from '../format/units.ts'
import { passageMapProps, type BackState } from '../tracks/TrackPage.tsx'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { useLiveDashboard, useNow, type LiveState } from '../live/useLiveDashboard.ts'
import { useOnBoard, useServerGone, type OnBoard } from '../onboard/link.ts'
import { homeFor } from '../map/PointWeather.tsx'
import { BoatMap } from '../map/BoatMap.tsx'
import { useWayOpened, type WayMarkersOptions } from '../map/WayMarkers.tsx'
import { CourseOnBoard } from '../planned/Course.tsx'
import { DestinationPicker, DestinationSection, NextDestination, UnderwayDestination, sailHref } from '../planned/Destination.tsx'
import { PlacePicker } from '../planned/SailTo.tsx'
import { AheadLevel, DestinationWeather, lineAhead } from '../planned/DestinationWeather.tsx'
import { LeavingNowLevel, NextPassage } from '../planned/NextPassage.tsx'
import { useCorrectRouteWay, useRoute } from '../planned/queries.ts'
import { TrackBoat } from '../tracks/TrackBoat.tsx'
import { TrackWeather } from '../tracks/TrackWeather.tsx'
import { PassageLoading } from '../weather/PassageLoading.tsx'
import { NO_PASSAGE_MAP, type PassageMap } from '../weather/passage.ts'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { EngineSplit } from '../tracks/EngineSplit.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { FlaggedName } from '../stats/flags.tsx'
import { TideCredit, WeatherCredit } from '../components/WeatherCredit.tsx'
import { batteries, batteryName, depthOf, firstValue, isMoving, PATHS, value } from './values.ts'
import { WindDial } from './WindDial.tsx'
import { MarkMoored, MooringPanel, WeatherNowCard } from './MooringPanel.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { PressureTrend, type PressureTrendValue } from './PressureTrend.tsx'
import { WeatherWarnings } from './WeatherWarning.tsx'
import { WeatherTiles } from './WeatherTiles.tsx'

type Tide = NonNullable<WeatherNow['tide']>

/**
 * The boat at a glance, updated live: status, map with the current or last track, weather,
 * the track's summary, the wind instrument with speed and heading, and every other value the
 * boat sends as a tile (tiles without a value are left out).
 */
export function DashboardPage() {
  const boat = useOutletContext<UserBoat>()
  usePageTitle(boatName(boat))
  const dashboard = useLiveDashboard(boat.id)
  const now = useNow()
  const onBoard = useOnBoard(boat).live
  const serverGone = useServerGone(dashboard.live)
  const moored = !!dashboard.data?.mooring
  const [chosen, selectTab] = usePanelTab(moored)
  const [picking, setPicking] = usePicker()
  // what the open tab shows on the map (0.28, as on the track page)
  const [passageMap, setPassageMap] = useState<PassageMap>(NO_PASSAGE_MAP)
  const ahead = useWayAhead(boat.id, dashboard.data?.destination ?? null)
  const [side, setSide] = useState<PassageSide>('ahead')

  if (dashboard.isPending) return <Loading />
  if (showError(dashboard) || dashboard.data === undefined) return <ErrorMessage error={dashboard.error} onRetry={() => void dashboard.refetch()} />
  const d = dashboard.data
  // on board (2027-01-02): the instruments and the boat on the map from its own Signal K; all else from the server as before
  const shown = onBoard ? { ...d, latest: withOwnBatteries(onBoard.latest, d.latest) } : d
  const offline = d.status.state === 'offline' && !onBoard
  const empty = !d.latest && !d.track
  const pick = () => setPicking(true)
  const sides = passageSides(d, ahead)
  const shownSide = sides.includes(side) ? side : sides[0]
  // Passage is there only with one to show: the way ahead or the track; moored a next destination whose route passes here
  const tab = chosen === 'passage' && !shownSide ? (moored ? 'weather' : 'instruments') : chosen
  const showSide = (to: PassageSide) => {
    setSide(to)
    selectTab('passage')
  }
  const destination = (
    <UnderwayDestination
      boatId={boat.id}
      destination={d.destination}
      now={now}
      offline={d.status.state === 'offline'}
      onEdit={pick}
      level={sides.includes('ahead') ? <AheadLevel boatId={boat.id} destination={d.destination!} onShow={() => showSide('ahead')} /> : null}
    />
  )
  // a fixed bridge too low, still ahead: on every tab, as on the route page
  const warning = <AheadWarning way={ahead.way} airHeight={boat.details.airHeight} onShow={() => showSide('way')} />
  // choosing a side drops `?tab=` too, so a passage notification's link opens on Ahead again
  const passage = shownSide ? { sides, side: shownSide, setSide: showSide } : null

  const course = <CourseOnBoard boatId={boat.id} course={d.course} target={d.destination} noticed={!d.mooring} />

  return (
    <div className="dash">
      <DashHeader
        boat={boat}
        status={d.status}
        live={dashboard.live}
        now={now}
        onBoard={!!onBoard}
        serverGone={serverGone}
        // the boat counts as under way: detection may have missed its stop (next to the status it corrects)
        action={!d.mooring && d.latest?.position ? <MarkMoored boatId={boat.id} /> : null}
      />
      {empty ? (
        <section className="dash-empty card">
          <h2>{t('dash.noData.title')}</h2>
          <p className="muted">{t(boat.source === 'phone' ? 'dash.noData.phone' : 'dash.noData.text')}</p>
          {/* the way to the steps (sailor review H8): the plugin's key is the owner's, a phone anyone's on board */}
          {boat.role === 'owner' || boat.source === 'phone' ? (
            <p>
              <Link className="button-primary" to="/settings?tab=connections">
                {t(boat.source === 'phone' ? 'dash.noData.connectPhone' : 'dash.noData.connect')}
              </Link>
            </p>
          ) : boat.owner ? (
            <p>{t('dash.noData.crew', { owner: boat.owner })}</p>
          ) : null}
        </section>
      ) : (
        <>
          <DashMap d={d} onBoard={onBoard} passageMap={passageMap} ahead={ahead} tab={tab} quiet={tab !== 'passage' || (!moored && shownSide !== 'way')} />
          <div className="dash-panel">
            {d.mooring ? (
              // mooring mode: where the boat lies, no track; then Instruments, Passage (0.28) and Weather
              <>
                <div className="dash-fixed">
                  <WeatherWarnings boatId={boat.id} position={d.mooring.position} onOpen={tab === 'weather' ? undefined : () => selectTab('weather')} />
                  <MooringPanel
                    mooring={d.mooring}
                    boatId={boat.id}
                    trackHref={d.mooring.lastTrackId ? `/boats/${encodeURIComponent(boat.id)}/tracks/${encodeURIComponent(d.mooring.lastTrackId)}` : null}
                    back={{ to: `/boats/${encodeURIComponent(boat.id)}`, label: t('nav.dashboard') }}
                    now={now}
                    next={
                      <NextDestination
                        boatId={boat.id}
                        destination={d.destination}
                        onEdit={pick}
                        level={shownSide ? <LeavingNowLevel boat={boat} destination={d.destination!} onShow={() => selectTab('passage')} /> : null}
                      />
                    }
                  />
                  {warning}
                </div>
                <PanelTabs d={d} shown={shown} offline={offline} boat={boat} now={now} tab={tab} onSelect={selectTab} onMap={setPassageMap} course={course} ahead={ahead} passage={passage} />
              </>
            ) : (
              <>
                {/* always visible, and small, so the tabs keep the room (owner's report 2026-12-23): the track in a line, where to */}
                <div className="dash-fixed">
                  {d.latest?.position ? <WeatherWarnings boatId={boat.id} position={d.latest.position} onOpen={tab === 'weather' ? undefined : () => selectTab('weather')} /> : null}
                  {offline && d.latest ? <ValuesFrom ts={d.latest.ts} /> : null}
                  {d.track ? (
                    <TrackLine boatId={boat.id} track={d.track} state={d.status.state}>
                      {d.latest?.position ? destination : null}
                    </TrackLine>
                  ) : d.latest?.position ? (
                    <DestinationSection>{destination}</DestinationSection>
                  ) : null}
                  <CourseOnBoard boatId={boat.id} course={d.course} target={d.destination} notice />
                  {warning}
                </div>
                <PanelTabs d={d} shown={shown} offline={offline} boat={boat} now={now} tab={tab} onSelect={selectTab} onMap={setPassageMap} course={course} ahead={ahead} passage={passage} />
              </>
            )}
          </div>
        </>
      )}
      {/* under way anywhere the boat knows (2027-01-01), moored one of the planned routes from here; both or a spot on the map */}
      {!picking ? null : d.mooring ? (
        <DestinationPicker boatId={boat.id} hasDestination={!!d.destination} onClose={() => setPicking(false)} />
      ) : (
        <PlacePicker boatId={boat.id} hasDestination={!!d.destination} onClose={() => setPicking(false)} />
      )}
    </div>
  )
}

/** Live values with the batteries of the newest record, where Signal K sends none itself and that is recent. */
function withOwnBatteries(live: NonNullable<Dashboard['latest']>, uploaded: Dashboard['latest']): NonNullable<Dashboard['latest']> {
  if (!uploaded || Date.parse(live.ts) - Date.parse(uploaded.ts) > BATTERIES_OLD_MS) return live
  return { ...live, values: { ...Object.fromEntries(Object.entries(uploaded.values).filter(([path]) => path.startsWith('electrical.'))), ...live.values } }
}
const BATTERIES_OLD_MS = 15 * 60_000

/** The destination dialog; `?destination=1` opens it (the reminder's notification). */
function usePicker(): [boolean, (open: boolean) => void] {
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const asked = params.has('destination')
  return [
    open || asked,
    (on) => {
      setOpen(on)
      if (!on && asked) {
        setParams(
          (p) => {
            p.delete('destination')
            return p
          },
          { replace: true },
        )
      }
    },
  ]
}

/** "The boat is offline. Values from …": shown wherever old instrument values are (dashboard, share pages). */
export function ValuesFrom({ ts }: { ts: string }) {
  return (
    <p className="dash-note">
      <Icon name="clock" size={16} />
      {t('dash.valuesFrom', { time: formatDateTime(ts) })}
    </p>
  )
}

/** What the instruments read: also fed by the public share page and the replay. */
export type LiveValues = Pick<Dashboard, 'latest' | 'weather' | 'track'>

type PanelTab = 'instruments' | 'boat' | 'passage' | 'weather'
/** What the Passage tab shows under way: the weather to the destination, what lies on the way there, the track's weather. */
type PassageSide = 'ahead' | 'way' | 'soFar'

/** What there is to show, in the order sailed (owner's wish 2026-12-23); `ahead` opens first. Moored only the next passage (one page, no switch): `ahead`. */
function passageSides(d: Dashboard, ahead: WayAhead): PassageSide[] {
  // off its route (more than 5 nm), or offline under way, the passage from here is not known
  const known = !!d.destination && d.destination.along !== null
  if (d.mooring) return known ? ['ahead'] : []
  return [...(d.track ? ['soFar' as const] : []), ...(ahead.listed ? ['way' as const] : []), ...(known && d.destination!.line ? ['ahead' as const] : [])]
}

const TAB_KEY = 'tellwind.dashboardTab'
/** Moored, the choice is kept apart (0.17): Weather first there, Instruments first under way. */
const MOORED_TAB_KEY = 'tellwind.mooredTab'

/** A stored or linked tab; History was the Boat tab's place until 0.28 (moored there is no Boat). */
function asPanelTab(v: string | null, moored: boolean): PanelTab | null {
  if (v === 'instruments' || v === 'passage' || v === 'weather') return v
  return !moored && (v === 'boat' || v === 'history') ? 'boat' : null
}

function storedTab(moored: boolean): PanelTab {
  const first = moored ? 'weather' : 'instruments'
  try {
    return asPanelTab(localStorage.getItem(moored ? MOORED_TAB_KEY : TAB_KEY), moored) ?? first
  } catch {
    return first
  }
}

/**
 * The panel's tab: `?tab=` first (a weather warning's notification opens `?tab=weather`), else the one
 * chosen last in this mode (moored: Weather first; under way: Instruments first). Choosing
 * one remembers it for the mode and drops `?tab=`.
 */
function usePanelTab(moored: boolean): [PanelTab, (tab: PanelTab) => void] {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab')
  const [tabs, setTabs] = useState(() => ({ under: asPanelTab(asked, false) ?? storedTab(false), moored: asPanelTab(asked, true) ?? storedTab(true) }))
  const [seen, setSeen] = useState(asked)
  if (asked !== seen) {
    // a link to the dashboard with another ?tab= while it is open
    setSeen(asked)
    setTabs((prev) => ({ under: asPanelTab(asked, false) ?? prev.under, moored: asPanelTab(asked, true) ?? prev.moored }))
  }
  const tab = moored ? tabs.moored : tabs.under
  const select = (key: PanelTab) => {
    setTabs((prev) => (moored ? { ...prev, moored: key } : { ...prev, under: key }))
    try {
      localStorage.setItem(moored ? MOORED_TAB_KEY : TAB_KEY, key)
    } catch {
      // storage disabled: the choice lasts until the page is left
    }
    if (params.has('tab')) {
      setParams(
        (p) => {
          p.delete('tab')
          return p
        },
        { replace: true },
      )
    }
  }
  return [tab, select]
}

/** The destination's route and what of it is still ahead (0.28), and the bridge or lock pointed at or opened. */
interface WayAhead {
  /** Null while it loads, and without a destination. */
  route: PlannedRoute | null
  /** The bridges, locks and borders ahead with the distance to go; null while the boat's place on the route is unknown (offline, off it). */
  way: OnTheWayData | null
  /** Something to list. */
  listed: boolean
  highlighted: string | null
  setHighlighted: (id: string | null) => void
  opened: string | null
  setOpened: (id: string | null) => void
  /** Rows of the list clicked: the map zooms in on the opened one. */
  look: number
  show: (id: string) => void
}

function useWayAhead(boatId: string, d: Dashboard['destination']): WayAhead {
  const route = useRoute(boatId, d?.routeId ?? null).data ?? null
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const { opened, look, setOpened, show } = useWayOpened()
  const along = d?.along ?? null
  const reverse = d?.reverse ?? false
  const way = useMemo(
    () => (route?.onTheWay?.status === 'ready' && along !== null ? wayStillAhead(route.onTheWay, { length: route.distance, along, reverse }) : null),
    [route, along, reverse],
  )
  const listed = !!way && way.bridges.length + way.locks.length + way.borders.length + way.removed.length > 0
  return { route, way, listed, highlighted, setHighlighted, opened, setOpened, look, show }
}

/**
 * The tabs below what is always visible; the choice is remembered. Under way (0.28, owner's decisions 2026-12-23):
 * Instruments, Boat (the track so far like on its page, in place of History), Passage (`UnderwayPassage`) and Weather
 * (at the boat: now and the forecast; the passage below it was too far down on a phone). Moored in the same order
 * without Boat (the tabs keep their place): Passage is the next one, only with a destination, and the instruments
 * say their age while offline (under way that note is above the tabs).
 */
function PanelTabs({
  d,
  shown,
  offline,
  boat,
  now,
  tab,
  onSelect: select,
  onMap,
  course,
  ahead,
  passage,
}: {
  d: Dashboard
  /** `d` with what the instruments read: on board straight from Signal K. */
  shown: Dashboard
  /** The values are old: the boat is offline and not live. */
  offline: boolean
  boat: UserBoat
  now: Date
  tab: PanelTab
  onSelect: (tab: PanelTab) => void
  /** What the open tab shows on the map: the outlined boat, the topic's markers, the line by level. */
  onMap: (m: PassageMap) => void
  /** First in Instruments: what they follow (owner's wish 2026-12-23). */
  course: ReactNode
  ahead: WayAhead
  /** Null: no passage to show, no tab. */
  passage: { sides: PassageSide[]; side: PassageSide; setSide: (side: PassageSide) => void } | null
}) {
  const boatId = boat.id
  const correctWay = useCorrectRouteWay(boatId, d.destination?.routeId ?? '')
  const instruments = (note: ReactNode): TabSpec<PanelTab> => ({
    key: 'instruments',
    label: t('tabs.instruments'),
    content: () => (
      <>
        {course}
        {note}
        <Instruments d={shown} />
        <Batteries d={shown} engine={boat.engine} />
      </>
    ),
  })
  const way = () => (
    <OnTheWay
      way={ahead.way!}
      airHeight={boat.details.airHeight}
      owner={boat.role === 'owner'}
      highlighted={ahead.highlighted}
      onHighlight={ahead.setHighlighted}
      onOpen={ahead.show}
      onCorrect={(featureId, change) => correctWay.mutateAsync({ featureId, change })}
      subject="ahead"
      timeAt={timeAhead(d.destination, now)}
      stops={d.destination?.stops}
    />
  )
  if (d.mooring) {
    const tabs: Array<TabSpec<PanelTab>> = [
      shown.latest
        ? instruments(offline ? <ValuesFrom ts={shown.latest.ts} /> : null)
        : {
            key: 'instruments',
            label: t('tabs.instruments'),
            content: () => (
              <>
                {course}
                <p className="tab-empty muted">{t('dash.noInstruments')}</p>
              </>
            ),
          },
      ...(passage
        ? [
            {
              key: 'passage' as const,
              label: t('tabs.passage'),
              content: () => (
                <>
                  <NextPassage key={`${d.destination!.routeId}-${d.destination!.reverse}`} boat={boat} destination={d.destination!} />
                  {ahead.listed ? (
                    <div>
                      <h2 className="section-label">{t('tabs.way')}</h2>
                      {way()}
                    </div>
                  ) : null}
                </>
              ),
            },
          ]
        : []),
      { key: 'weather', label: t('tabs.weather'), content: () => <WeatherNowCard source={{ boatId }} position={d.mooring!.position} now={now} /> },
    ]
    return <Tabs tabs={tabs} selected={tab} onSelect={select} label={t('tabs.label')} className="dash-tabs" />
  }
  const tabs: Array<TabSpec<PanelTab>> = [
    instruments(null),
    {
      key: 'boat',
      label: t('tabs.boat'),
      content: () => (d.track ? <BoatTab boatId={boatId} track={d.track} onMap={onMap} /> : <p className="tab-empty muted">{t('dash.noTrack')}</p>),
    },
    ...(passage
      ? [{ key: 'passage' as const, label: t('tabs.passage'), content: () => <UnderwayPassage d={d} boatId={boatId} route={ahead.route} {...passage} way={way} onMap={onMap} /> }]
      : []),
    {
      key: 'weather',
      label: t('tabs.weather'),
      content: () =>
        d.latest?.position ? (
          <WeatherNowCard source={{ boatId }} position={d.latest.position} now={now} fallback={d.weather} />
        ) : d.weather ? (
          <WeatherCard weather={d.weather} now={now} />
        ) : (
          <p className="tab-empty muted">{t('weather.unavailable')}</p>
        ),
    },
  ]
  return <Tabs tabs={tabs} selected={tab} onSelect={select} label={t('tabs.label')} className="dash-tabs" />
}

/**
 * The Passage tab under way (0.28, owner's decision 2026-12-23: a tab of its own, On the way inside it, so a phone keeps
 * four tabs), in the order sailed: *So far*, the track's start and weather; *On the way*, the bridges, locks and borders
 * still ahead; *Ahead*, the weather to the destination, open first. Without a destination, offline or off its route the track's alone.
 */
function UnderwayPassage({
  d,
  boatId,
  route,
  sides,
  side,
  setSide,
  way,
  onMap,
}: {
  d: Dashboard
  boatId: string
  route: PlannedRoute | null
  sides: PassageSide[]
  side: PassageSide
  setSide: (side: PassageSide) => void
  way: () => ReactNode
  onMap: (m: PassageMap) => void
}) {
  const { destination, track } = d
  const names: Record<PassageSide, string> = { ahead: t('dash.ahead'), way: t('tabs.way'), soFar: t(track?.ended ? 'dash.lastTrack' : 'dash.soFar') }
  const content = useRef<HTMLDivElement>(null)
  return (
    <div className="passage-tab">
      {sides.length > 1 ? (
        <div className="segmented passage-sides" role="group" aria-label={t('tabs.passage')}>
          {sides.map((k) => (
            <button key={k} type="button" aria-pressed={side === k} onClick={() => (holdScroll(content.current), setSide(k))}>
              {names[k]}
            </button>
          ))}
        </div>
      ) : (
        <h2 className="section-label">{names[side]}</h2>
      )}
      <div className="passage-side" ref={content}>
        {side === 'soFar' ? (
          <>
            <TrackPlaces track={track!} />
            <TrackWeather key={track!.id} source={{ boatId }} track={track!} onMap={onMap} compact />
          </>
        ) : side === 'way' ? (
          way()
        ) : route ? (
          <DestinationWeather key={`${route.id}-${destination!.reverse}`} boatId={boatId} route={route} destination={destination!} onMap={onMap} />
        ) : (
          <PassageLoading text={t('aheadWeather.loading')} />
        )}
      </div>
    </div>
  )
}

const ACTIVITY_LABEL: Record<NonNullable<Status['activity']>, MessageKey> = {
  sailing: 'status.sailing',
  motoring: 'status.motoring',
  waiting: 'status.waiting',
  moored: 'status.moored',
  underway: 'status.underway',
}

function ActivityPill({ activity }: { activity: Status['activity'] }) {
  if (!activity) return null
  return (
    <span className={`status-pill status-${activity}`}>
      <span className="status-dot" aria-hidden="true" />
      {t(ACTIVITY_LABEL[activity])}
    </span>
  )
}

/**
 * The status line's labels (release 0.17, owner's decision: two labels): a pill with what the boat does (also
 * while offline: "Moored", or "Under way" when it went silent moving), then Online / Offline on its own, then
 * when the last upload came (`lastSeen`: always on the dashboard; share pages only while offline).
 */
export function BoatStatusLabels({ status, now, lastSeen = 'always' }: { status: Status; now: Date; lastSeen?: 'always' | 'offline' }) {
  const showSeen = lastSeen === 'always' || !status.online
  return (
    <>
      <ActivityPill activity={status.activity} />
      <span className={status.online ? 'connection connection-online' : 'connection'}>
        <span className="connection-dot" aria-hidden="true" />
        {t(status.online ? 'status.online' : 'status.offline')}
      </span>
      {showSeen ? <span className="muted">{lastSeenText(status, now)}</span> : null}
    </>
  )
}

/** "last seen 5 minutes ago", offline with the time ("last seen yesterday 21:00"), or "no data received yet". */
export function lastSeenText(status: Status, now: Date): string {
  if (!status.lastSeenAt) return t('status.neverSeen')
  const format = status.online ? formatRelative : formatLastSeen
  return t('status.lastSeen', { when: format(status.lastSeenAt, i18n.language, now) })
}

/** Instead of Online / Offline while the values come straight from the boat's Signal K (owner's OK 2027-01-02); leads to its setting. */
function OnBoardMark({ serverGone }: { serverGone: boolean }) {
  return (
    <>
      <Link className="on-board-mark" to="/settings?tab=connections" title={t('onboard.hint')}>
        <span className="on-board-dot" aria-hidden="true" />
        {t('onboard.live')}
      </Link>
      {serverGone ? <span className="muted">{t('onboard.noInternet')}</span> : null}
    </>
  )
}

function DashHeader({
  boat,
  status,
  live,
  now,
  onBoard,
  serverGone,
  action,
}: {
  boat: UserBoat
  status: Status
  live: LiveState
  now: Date
  /** The values come straight from the boat's Signal K. */
  onBoard: boolean
  /** The server has been out of reach for a while: the browser then keeps trying without calling its stream lost. */
  serverGone: boolean
  /** At the end of the status line: "Mark as moored" while under way. */
  action?: ReactNode
}) {
  return (
    <header className="dash-header dash-header-boat">
      <div className="dash-title">
        <div className="dash-boat">
          <h1>{boatName(boat)}</h1>
          <BoatInfo name={boatName(boat)} details={boat.details} />
        </div>
        <div className="dash-status-line">
          <p className="dash-status">
            {onBoard ? (
              <>
                <ActivityPill activity={status.activity} />
                <OnBoardMark serverGone={serverGone} />
              </>
            ) : (
              <BoatStatusLabels status={status} now={now} />
            )}
          </p>
          {action}
        </div>
      </div>
      {/* the live connection only shows when it's lost: then the values may be out of date */}
      <span role="status">
        {(live === 'offline' || serverGone) && !onBoard ? (
          <span className="live-badge live-offline" title={t('live.offline.hint')}>
            <span className="live-dot" aria-hidden="true" />
            {t('live.offline')}
          </span>
        ) : null}
      </span>
    </header>
  )
}

/** Mooring mode's map: about 0.2 nm around the boat on a phone, more on a wide screen (16: the harbour around it, owner's wish). */
export const MOORING_ZOOM = 16

/** The wind overlay reaches as far as a route's forecast while the way ahead shows (7 days, the server's WIND_MAX_HOURS). */
const AHEAD_WIND_HOURS = 168

/** Markers of what is ahead beside the track's own pins: ids of their own. */
const AHEAD_ID = 'ahead-'

/**
 * What a click on the map opens: the harbours at the track's pins (0.23), and what lies ahead on the way to the
 * destination with the harbour there (0.28).
 */
function useDashWay(d: Dashboard, track: Track | null, ahead: WayAhead, quiet: boolean, planning: boolean): WayMarkersOptions | null {
  const pins = useHarbourPins(track?.start ?? null, track?.ended ? track.end : null)
  const { way, highlighted, opened, setOpened, look } = ahead
  const goal = d.destination?.position
  // while moored the map shows the boat alone, close up, but for the Passage tab
  const shown = d.mooring && !planning ? null : way
  const items = useMemo(() => {
    const markers = shown && goal ? wayMarkers(shown, { start: goal, end: goal }).map((m) => ({ ...m, id: AHEAD_ID + m.id, ...(m.pin ? { pin: 'destination' as const } : {}) })) : []
    return [...(pins?.items ?? []), ...markers]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pins?.items, shown, goal?.latitude, goal?.longitude])
  const openPin = pins?.onOpen
  const onOpen = useCallback(
    (id: string | null) => {
      const own = id?.startsWith(AHEAD_ID)
      setOpened(own ? id!.slice(AHEAD_ID.length) : null)
      openPin?.(own ? null : id)
    },
    [openPin, setOpened],
  )
  if (!items.length) return null
  return {
    items,
    quiet,
    highlighted: highlighted && AHEAD_ID + highlighted,
    opened: opened ? AHEAD_ID + opened : (pins?.opened ?? null),
    look,
    onOpen,
    details: (id) => (id.startsWith(AHEAD_ID) ? shown && <WayDetails way={shown} id={id.slice(AHEAD_ID.length)} subject="ahead" /> : pins?.details(id)),
  }
}

/** Moored: the next passage's line from where the boat is on its route, for the map; the server sends one only under way. */
function useNextWay(d: Dashboard, route: PlannedRoute | null) {
  const to = d.mooring ? d.destination : null
  const { along = null, reverse = false, home = false } = to ?? {}
  const position = to?.position
  return useMemo(
    () => (route && position && along !== null ? { position, home, line: { type: 'LineString' as const, coordinates: lineAhead(route, along, reverse).line } } : null),
    [route, position?.latitude, position?.longitude, along, reverse, home], // eslint-disable-line react-hooks/exhaustive-deps
  )
}

/** The track up to the boat, which is ahead of its newest record; not over a longer gap, where nobody knows the way. */
function upTo(line: Track['geometry'], newest: Dashboard['latest'], boat: { latitude: number; longitude: number }): Track['geometry'] {
  if (!newest || Date.now() - Date.parse(newest.ts) > 3 * 60_000) return line
  return { ...line, coordinates: [...line.coordinates, [boat.longitude, boat.latitude]] }
}

function DashMap({ d, onBoard, passageMap, ahead, tab, quiet }: { d: Dashboard; onBoard: OnBoard['live']; passageMap: PassageMap; ahead: WayAhead; tab: PanelTab; quiet: boolean }) {
  const boat = useOutletContext<UserBoat>()
  const navigate = useNavigate()
  // mooring mode: the boat alone, close up; under way: the track and the boat
  const track = d.mooring ? null : d.track
  // on board the boat where it is now; moored it stays at its berth, or the position's noise would move the map
  const latest = onBoard?.latest ?? d.latest ?? undefined
  const position = d.mooring?.position ?? latest?.position ?? d.latest?.position ?? null
  const direction = firstValue(latest, PATHS.headingTrue, PATHS.cog, PATHS.headingMagnetic)
  // moored with the Passage tab open: the whole way there, not the boat close up (0.28)
  const next = useNextWay(d, tab === 'passage' ? ahead.route : null)
  const way = useDashWay(d, track, ahead, quiet, !!next)
  // the track by level (So far) goes without its engine stretches, as on the track page; with the way ahead by level it keeps them
  const levels = passageMap.levels
  const aheadShown = !!levels?.[0]?.properties.ahead
  return (
    <div className="dash-map dash-map-main">
      <BoatMap
        key={d.boat.id} // another boat: a fresh map (shows all again)
        track={track ? (onBoard?.latest.position && !track.ended ? upTo(track.geometry, d.latest, onBoard.latest.position) : track.geometry) : null}
        start={track?.start.position ?? null}
        end={track?.ended ? track.end.position : null}
        startHome={track?.start.home ?? false}
        endHome={track?.end.home ?? false}
        boat={position ? { position, direction } : null}
        motoring={d.mooring || (levels?.length && !aheadShown) ? null : d.motoring}
        ahead={d.mooring ? next : d.destination}
        waypoint={d.course?.following?.position ?? null}
        fitKey={next ? `next-${ahead.route!.id}` : d.mooring ? 'mooring' : (track?.id ?? 'none')}
        {...(d.mooring && !next ? { maxZoom: MOORING_ZOOM } : {})}
        // the way ahead: the overlay shows the moment pointed at, as on a route
        wind={{ boatId: d.boat.id, ...(aheadShown ? { hours: AHEAD_WIND_HOURS, at: passageMap.at ?? null } : {}) }}
        pick={{ boatId: d.boat.id, from: position, ...homeFor(boat), ...(!position ? {} : { onSail: (to) => void navigate(sailHref(d.boat.id, to)) }) }}
        gauges={{ boatId: d.boat.id }}
        ships={onBoard?.ships}
        {...(d.mooring ? {} : passageMapProps(passageMap))}
        seamarks
        way={way}
      />
    </div>
  )
}

/** When the boat gets to what is that far ahead (m), at the ETA's own speed and after the locks and bridges before it; undefined without one (moored, too slow); null past one that is closed. */
function timeAhead(d: Dashboard['destination'], now: Date): ((distance: number) => string | null) | undefined {
  if (!d?.speed || !d.asOf || !d.distance) return undefined
  const from = Date.parse(d.asOf)
  const { stops, speed } = d
  const closed = stops.find((s) => s.closed)
  const waiting = (before: number) => stops.reduce((ms, s) => (s.along < before ? ms + (s.wait + s.seconds) * 1000 : ms), 0)
  return (distance) => (closed && distance > closed.along ? null : formatEtaAbout(new Date(from + (distance / speed) * 1000 + waiting(distance)), now))
}

const isUnderway = (track: Track, state: Status['state']) => !track.ended && isMoving(state)

/** The current (or last) track in a line: the label links to its page, how long and how far; below it the destination. */
function TrackLine({ boatId, track, state, children }: { boatId: string; track: Track; state: Status['state']; children: ReactNode }) {
  const label = t(isUnderway(track, state) ? 'dash.currentTrack' : 'dash.lastTrack')
  return (
    <section className="track-line" aria-label={label}>
      <div className="track-line-head">
        <h2 className="section-label">
          <Link
            className="section-label-link"
            to={`/boats/${encodeURIComponent(boatId)}/tracks/${encodeURIComponent(track.id)}`}
            // the track page's back link then leads back here
            state={{ back: { to: `/boats/${encodeURIComponent(boatId)}`, label: t('nav.dashboard') } } satisfies BackState}
          >
            {label}
            <Icon name="chevron" size={14} />
          </Link>
        </h2>
        <span className="track-line-facts">
          {formatDuration(track.durationSeconds)} · {formatDistance(track.distance)}
        </span>
      </div>
      {children ? <ol className="track-ends">{children}</ol> : null}
    </section>
  )
}

/**
 * The Boat tab: how the boat sails on this track, nothing said elsewhere on the dashboard (owner's decision 2026-12-23):
 * speed and heel, sailed and motored. Start and end are in Passage, the description on the track's page only.
 */
function BoatTab({ boatId, track, onMap }: { boatId: string; track: Track; onMap: (m: PassageMap) => void }) {
  return (
    <>
      <TrackBoat key={track.id} source={{ boatId }} track={track} onMap={onMap} />
      <EngineSplit engine={track.engine} brief />
    </>
  )
}

/** "From Kiel, 12:55", first under So far; once the track has ended "To …" too. Names are corrected on the track's page. */
function TrackPlaces({ track }: { track: Track }) {
  const time = (ts: string) => (dayKey(ts) === dayKey(new Date()) ? formatTime(ts) : formatDateTime(ts))
  const ends = track.ended ? (['start', 'end'] as const) : (['start'] as const)
  return (
    <ul className="track-ends" aria-label={t('track.places')}>
      {ends.map((k) => (
        <li key={k}>
          <PinIcon kind={k} home={track[k].home} />
          <span className="end-name">
            <span className="end-word muted">{t(k === 'start' ? 'dash.from' : 'dash.to')}</span>
            <FlaggedName end={track[k]} />
          </span>
          <span className="end-time muted">{time(track[k].ts)}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * A label as its usual short name (SOG, HDG, …); the full name as tooltip and for screen readers.
 * With `plain` (share pages) an everyday word first and the short name small after it ("Speed · SOG"),
 * for visitors who sail and those who don't; a short name that is only the word again is left out.
 */
function Short({ text, full, plain }: { text: string; full: string; plain?: string | undefined }) {
  return (
    <span title={full}>
      <span aria-hidden="true">
        {plain === undefined ? (
          text
        ) : (
          <>
            {plain}
            {text.toLowerCase() === plain.toLowerCase() ? null : <small className="instrument-abbr"> · {text}</small>}
          </>
        )}
      </span>
      <span className="visually-hidden">{full}</span>
    </span>
  )
}

/** A value in a corner of the instruments: short name above the number and unit, like an instrument display. */
function Side({
  corner,
  quantity,
  si,
  short,
  full,
  plain,
}: {
  corner: string
  quantity: Quantity
  si: number | null
  short: string
  full: string
  plain?: string | undefined
}) {
  const m = measure(quantity, si)
  return (
    <div className={`instrument-value instrument-${corner}`}>
      <span className="instrument-label">
        <Short text={short} full={full} plain={plain} />
      </span>
      <span className="instrument-reading">
        {m.value}
        {m.value === '—' ? null : m.unit === '°' ? '°' : <small> {m.unit}</small>}
      </span>
    </div>
  )
}

/**
 * The wind dial almost as wide as the panel with a value in each corner, where the round dial leaves room,
 * like an instrument display on board (owner's decision 2026-12-20: labels above the numbers, no boxes):
 * speed (STW, else SOG) and depth above, true wind speed and heading below. `plain` (share pages): everyday words (Speed, Wind …) next to
 * the abbreviations, since visitors may or may not sail.
 */
export function Instruments({ d, plain = false }: { d: LiveValues; plain?: boolean }) {
  const latest = d.latest ?? undefined
  const headingTrue = value(latest, PATHS.headingTrue)
  const heading = headingTrue ?? value(latest, PATHS.headingMagnetic)
  const hdgFull = heading !== null ? (headingTrue !== null ? t('dash.heading') : t('dash.headingMagnetic')) : t('dash.cog')
  const hdgShort = heading !== null ? t('dash.heading.short') : t('dash.cog.short')
  const word = (key: MessageKey) => (plain ? t(key) : undefined)
  const depth = depthOf(latest)
  // speed through the water when the boat has a log, else over ground (owner's wish 2026-12-20)
  const stw = value(latest, PATHS.stw)
  // true wind from the boat's instruments, else the weather model's, labelled as such: never passed off as measured
  const measuredTws = value(latest, PATHS.tws)
  const forecastWind = measuredTws === null ? (d.weather?.windSpeed ?? null) : null
  const tws = measuredTws ?? forecastWind
  return (
    <section className="instruments" aria-label={t('dash.instruments')}>
      <Side
        corner="tl"
        quantity="speed"
        si={stw ?? value(latest, PATHS.sog)}
        short={stw !== null ? t('dash.stw.short') : t('dash.sog.short')}
        full={stw !== null ? t('dash.stw') : t('dash.sog')}
        plain={word('dash.sog')}
      />
      <WindDial angle={value(latest, PATHS.awa)} speed={value(latest, PATHS.aws)} trueAngle={value(latest, PATHS.twa)} />
      <Side
        corner="tr"
        quantity="depth"
        si={depth?.value ?? null}
        short={t('dash.depth.short')}
        full={depth ? t(`dash.depth.${depth.kind}`) : t('dash.depth')}
        plain={word('dash.depth')}
      />
      <Side
        corner="bl"
        quantity="windSpeed"
        si={tws}
        short={forecastWind !== null ? t('dash.windForecast.short') : t('dash.tws.short')}
        full={forecastWind !== null ? t('dash.windForecast') : t('dash.tws')}
        plain={word('dash.wind.plain')}
      />
      <Side corner="br" quantity="bearing" si={heading ?? value(latest, PATHS.cog)} short={hdgShort} full={hdgFull} plain={word(heading !== null ? 'dash.heading' : 'dash.cog')} />
    </section>
  )
}

/** On the engine detection's battery: "Engine on" (above the threshold) or "Engine off". */
function EngineTag({ on, threshold }: { on: boolean; threshold: number }) {
  return (
    <span className={on ? 'battery-engine battery-engine-on' : 'battery-engine'} title={t('battery.engineHint', { voltage: format('voltage', threshold) })}>
      {t(on ? 'battery.engineOn' : 'battery.engineOff')}
    </span>
  )
}

/** Below 30 % the bar warns, below 15 % it is critical; both say "low" in words too. */
export const socLevel = (soc: number): 'ok' | 'low' | 'critical' => (soc < 0.15 ? 'critical' : soc < 0.3 ? 'low' : 'ok')

/**
 * One row per battery: state of charge (number and bar), voltage, current with its direction. The
 * battery used for engine detection says whether it shows the engine running (above the threshold).
 */
export function Batteries({ d, engine = null, asOf = null }: { d: LiveValues; engine?: UserBoat['engine']; asOf?: string | null }) {
  const list = batteries(d.latest ?? undefined)
  if (!list.length) return null
  return (
    <section className="batteries" aria-label={t('battery.title')}>
      <h2 className="section-label">{t('battery.title')}</h2>
      {/* an offline boat's values are old: say how old (mooring mode) */}
      {asOf ? <p className="batteries-as-of muted">{t('battery.asOf', { time: formatDateTime(asOf) })}</p> : null}
      <ul>
        {list.map((b) => {
          const name = batteryName(b.id)
          const level = b.soc === null ? null : socLevel(b.soc)
          const flow =
            b.current === null || Math.abs(b.current) < 0.1
              ? null
              : b.current > 0
                ? t('battery.charging')
                : t('battery.discharging')
          return (
            <li key={b.id} className="battery">
              <div className="battery-head">
                <span className="battery-icon">
                  <Icon name="battery" size={20} />
                </span>
                <span className="battery-name">{name}</span>
                {engine && engine.battery === b.id && b.voltage !== null ? <EngineTag on={b.voltage > engine.threshold} threshold={engine.threshold} /> : null}
                {b.soc !== null ? (
                  <span className={`battery-soc battery-${level}`}>
                    {format('percent', b.soc)}
                    {level !== 'ok' ? <span className="battery-flag">{t(level === 'critical' ? 'battery.critical' : 'battery.low')}</span> : null}
                  </span>
                ) : null}
              </div>
              {b.soc !== null ? (
                <div
                  className={`battery-bar battery-${level}`}
                  role="meter"
                  aria-label={t('battery.soc', { name })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(b.soc * 100)}
                >
                  <span style={{ inlineSize: `${Math.max(0, Math.min(1, b.soc)) * 100}%` }} />
                </div>
              ) : null}
              <p className="battery-values">
                {b.voltage !== null ? <span>{format('voltage', b.voltage)}</span> : null}
                {b.current !== null ? (
                  <span className="battery-current">
                    {format('current', Math.abs(b.current))}
                    {flow ? <span className="muted"> {flow}</span> : null}
                  </span>
                ) : null}
              </p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function WeatherCard({
  weather,
  heading,
  restBelow = false,
  now,
  sun,
  rainChance,
}: {
  weather: WeatherObservation
  /** A section label above it ("Weather now"), where it stands between other sections. */
  heading?: string
  /** `WeatherMore` and the source line are shown by the caller (below the forecast). */
  restBelow?: boolean
  now: Date
  sun?: { rise: string | null; set: string | null }
  /** Weather now: the chance of rain in the next 3 hours (0..1) from the forecast; replaces the cloud cover. */
  rainChance?: number | null
}) {
  const feelsLike = format('temperature', weather.feelsLike)
  return (
    <section className="weather card-flat" aria-label={t('weather.title')}>
      {heading ? <h3 className="section-label">{heading}</h3> : null}
      {/* a band of two lines (owner's choice): the temperature big at the left, then the description over feels like,
          each line level with today's sunrise / sunset at the right */}
      <div className="weather-headline">
        <WeatherIcon icon={weather.icon} conditionId={weather.conditionId} size={44} />
        <span className="weather-temp">{format('temperature', weather.temperature)}</span>
        {weather.description ? <span className="weather-desc">{weather.description}</span> : null}
        {feelsLike !== '—' ? <span className="weather-feels">{t('weather.feelsLikeValue', { value: feelsLike })}</span> : null}
        {/* weather now: today's sun at the position (times in the browser's time zone, like everywhere) */}
        {sun && (sun.rise || sun.set) ? <SunTimes rise={sun.rise} set={sun.set} /> : null}
      </div>
      <WeatherTiles weather={weather} rainChance={rainChance} />
      {restBelow ? null : (
        <>
          <WeatherMore weather={weather} now={now} />
          <WeatherSourceLine weather={weather} now={now} />
        </>
      )}
    </section>
  )
}

/**
 * Air, Sea and Tide behind a plain disclosure: closed at first, always (owner's decision in 0.17: the tiles say what
 * matters; a plain summary, no hints). Below the forecast where one follows (owner's wish, 0.27).
 */
export function WeatherMore({
  weather,
  now,
  pressureTrend,
  rainChance,
  tide,
}: {
  weather: WeatherObservation
  now: Date
  /** Weather now: the sea level's way and the next high and low water (0.13.1). */
  tide?: Tide | null
  /** Mooring mode: the barometric tendency, shown as an arrow after the pressure. */
  pressureTrend?: PressureTrendValue | null
  /** Weather now: known from the forecast; without it the cloud cover is shown. */
  rainChance?: number | null
}) {
  // owner's wish (0.15.1): less dense. Wind, waves and rain as readings at the top (like the map's popup), the rest in
  // three columns side by side (Air, Sea, Tide), each value under its label, so everything lines up. Tide, waves and
  // current are missing in many places (inland, no tidal range): the columns keep their place, a group without
  // values is left out and its column stays empty
  // [label, value, a muted addition after it]
  type Item = [MessageKey, ReactNode, ReactNode?]
  // feels like goes with the temperature in the headline, so each column has three values at most
  const air: Item[] = [
    [
      'weather.pressure',
      weather.pressure === null ? null : (
        <span className="weather-pressure">
          {/* the trend arrow before the value, like the wind's and the waves' arrows */}
          {pressureTrend ? <PressureTrend trend={pressureTrend} /> : null}
          {format('pressure', weather.pressure)}
        </span>
      ),
    ],
    ['weather.humidity', format('percent', weather.humidity)],
    ['weather.visibility', weather.visibility === null ? null : format('distance', weather.visibility)],
    // a stored observation has no chance of rain: its cloud cover instead
    ['weather.clouds', rainChance === undefined ? format('percent', weather.clouds) : null],
  ]
  const sea: Item[] = [
    ['weather.seaTemperature', format('temperature', weather.seaTemperature)],
    [
      'weather.swell',
      waveRow(weather.waves?.swellHeight ?? null, null, weather.waves?.swellDirection ?? null),
      weather.waves?.swellPeriod != null ? t('pick.period', { period: format('period', weather.waves.swellPeriod) }) : null,
    ],
    ['weather.current', currentRow(weather.waterCurrent)],
  ]
  const tides: Item[] = [
    [tide?.trend ? `weather.tideNow.${tide.trend}` : 'weather.seaLevel', tideRow(weather.seaLevel, tide?.trend ?? null)],
    ['weather.high', tide?.high ? tideTime(tide.high.ts, now) : null],
    ['weather.low', tide?.low ? tideTime(tide.low.ts, now) : null],
  ]
  const shown = (items: Item[]) => items.filter(([, v]) => v !== null && v !== '—')
  // [heading, column, items]
  const groups = (
    [
      ['weather.group.air', 1, shown(air)],
      ['weather.group.sea', 2, shown(sea)],
      ['weather.tide', 3, shown(tides)],
    ] as Array<[MessageKey, number, Item[]]>
  ).filter(([, , items]) => items.length > 0)
  if (!groups.length) return null
  return (
    <details className="weather-more">
      <summary>
        <Icon name="chevron" size={14} />
        {groups.map(([group]) => t(group)).join(' · ')}
      </summary>
      <dl className="weather-groups">
        {groups.map(([group, column, items]) => (
          <div key={group} className="weather-group" style={{ gridColumn: column }}>
            <dt>{t(group)}</dt>
            <dd>
              <dl className="weather-items">
                {items.map(([k, v, sub]) => (
                  <div key={k}>
                    <dt>{t(k)}</dt>
                    <dd>
                      {v}
                      {/* muted on the same line, so the rows of the three columns stay level */}
                      {sub ? <span className="weather-item-sub">{sub}</span> : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </dd>
          </div>
        ))}
      </dl>
      {(tide?.high || tide?.low) && weather.source !== 'simulated' ? (
        <p className="weather-source muted">
          {t('weather.tideHint')} <TideCredit />
        </p>
      ) : null}
    </details>
  )
}

/** Where and when the weather is from, and its credit. Below the forecast where one follows (owner's wish: at the very bottom). */
export function WeatherSourceLine({
  weather,
  now,
  atPoint = false,
}: {
  weather: Pick<WeatherObservation, 'simulated' | 'kind' | 'observedAt' | 'source'>
  now: Date
  /** The weather of a point picked on the map, not the boat's. */
  atPoint?: boolean
}) {
  return (
    <p className="weather-source muted">
      {weather.simulated
        ? t('weather.sourceSimulated', { when: formatRelative(weather.observedAt, i18n.language, now) })
        : weather.kind === 'history'
          ? t('weather.sourceHistory')
          : // short ("15 min. ago"): with the credit it fits one line in the panel (owner's wish)
            t(atPoint ? 'weather.sourcePoint' : 'weather.source', { when: formatRelative(weather.observedAt, i18n.language, now, 'short') })}
      {weather.source === 'simulated' ? null : (
        <>
          {' · '}
          <WeatherCredit source={weather.source} />
        </>
      )}
    </p>
  )
}

/** Waves or swell: height, period and an arrow for where they come from (words for screen readers). */
function waveRow(height: number | null, period: number | null, from: number | null): ReactNode {
  if (height === null) return null
  return (
    <span className="weather-wind">
      {from !== null ? <WindArrow from={from} /> : null}
      {period !== null ? t('weather.wavesFrom', { height: format('waveHeight', height), period: format('period', period) }) : format('waveHeight', height)}
      {from !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', from)}</span> : null}
    </span>
  )
}

/** The water current: an arrow where it flows to (its set; WindArrow takes where something comes from) and its drift. */
function currentRow(c: WeatherObservation['waterCurrent']): ReactNode {
  if (!c || c.drift === null) return null
  return (
    <span className="weather-wind" title={t('weather.currentHint')}>
      {c.set !== null ? <WindArrow from={c.set + Math.PI} /> : null}
      {format('speed', c.drift)}
      {c.set !== null ? <span className="visually-hidden"> {t('weather.currentTo')} {format('bearing', c.set)}</span> : null}
    </span>
  )
}

/** Sea level above mean sea level, signed, with an arrow up or down while it rises or falls (its label says which). */
function tideRow(level: number | null, trend: Tide['trend'] | null): ReactNode {
  if (level === null) return null
  // WindArrow points away from `from`: from the south = up
  const from = trend === 'rising' ? Math.PI : trend === 'falling' ? 0 : null
  return (
    <span className="weather-wind">
      {from !== null ? <WindArrow from={from} /> : null}
      {level > 0 ? '+' : ''}
      {format('waveHeight', level)}
    </span>
  )
}

/** A high or low water time: the time today, else with the weekday. */
function tideTime(ts: string, now: Date): string {
  return dayKey(ts) === dayKey(now) ? formatTime(ts) : formatWeekdayTime(ts)
}

/** Sunrise and sunset in one row: a small sun over the horizon with an arrow up / down, the words for screen readers. */
function SunTimes({ rise, set }: { rise: string | null; set: string | null }) {
  return (
    <span className="sun-times">
      <span>
        <SunIcon up />
        <span className="visually-hidden">{t('weather.sunrise')} </span>
        {formatTime(rise)}
      </span>
      <span>
        <SunIcon up={false} />
        <span className="visually-hidden">{t('weather.sunset')} </span>
        {formatTime(set)}
      </span>
    </span>
  )
}

function SunIcon({ up }: { up: boolean }) {
  return (
    <svg className="sun-icon" width="20" height="16" viewBox="0 0 20 16" aria-hidden="true">
      <path d="M5 13a5 5 0 0 1 10 0z" fill="var(--wi-sun)" />
      <path d="M1.5 14.5h17M2.5 9.5l1.6.9M17.5 9.5l-1.6.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d={up ? 'M10 6.5V1M7.5 3.5 10 1l2.5 2.5' : 'M10 1v5.5M7.5 4 10 6.5 12.5 4'} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
