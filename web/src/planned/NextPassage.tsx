import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Destination, RouteDeparture, RouteDepartures, UserBoat } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { arrivalText } from './closed.ts'
import type { BackState } from '../tracks/TrackPage.tsx'
import { alertBrief, mergeAlerts, SHOWN_ELSEWHERE } from '../weather/AlertsList.tsx'
import { LevelBadge, LevelButton, SailIndexBadge } from '../weather/WeatherOverview.tsx'
import { leaves, storedFilters, waterNote } from './BestDepartures.tsx'
import { useNowMinute } from './now.ts'
import { quarterOf } from './passageChoice.ts'
import { currentSays, startText } from './current.ts'
import { useRoute, useRouteCurrent, useRouteDepartures, useRouteWater, useRouteWeather } from './queries.ts'
import { waterSays } from './WaterCard.tsx'

/** Alerts the card shows at most: the rest is on the route page. */
const MAX_ALERTS = 2
/** Within this (m) of the route's start the passage is the whole route, as on the route page (a berth lies off its line). */
const AT_START = 1852

/** The passage from where the boat lies, at its planning speed; one that stopped on the way sets out from there. */
function passageOf(boat: UserBoat, d: Destination) {
  return { reverse: d.reverse, speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED, from: d.along !== null && d.along > AT_START ? d.along : 0 }
}

const useLeavingNow = (boat: UserBoat, d: Destination) => useRouteWeather(boat.id, d.routeId, { ...passageOf(boat, d), depart: null })

/** Whether there is too little or just enough water to leave now (0.36.0); null: enough, or not known. */
function useWaterNow(boat: UserBoat, d: Destination) {
  const passage = passageOf(boat, d)
  const departAt = quarterOf(useNowMinute())
  const route = useRoute(boat.id, d.routeId).data
  const ready = route?.onTheWay?.depths?.status === 'ready'
  const { data } = useRouteWater(boat.id, d.routeId, { ...passage, depart: departAt }, ready)
  const says = route && ready ? waterSays({ water: data, route, draft: boat.details.draft, reverse: d.reverse, from: passage.from, departAt }) : null
  return says && says.kind !== 'enough' ? says : null
}

/** The route's page with its best departures unfolded and the suggested one chosen (owner's decision 2026-12-23). */
function planTo(boatId: string, routeId: string, reverse: boolean, depart: string | undefined): string {
  const q = new URLSearchParams({ ...(reverse ? { reverse: '1' } : {}), plan: '1', ...(depart ? { depart } : {}) })
  return `/boats/${encodeURIComponent(boatId)}/routes/${encodeURIComponent(routeId)}?${q}`
}

function PlanLink({ to, back }: { to: string; back: BackState }) {
  return (
    <Link className="next-passage-plan" to={to} state={back}>
      {t('nextPassage.plan')}
      <Icon name="chevron" size={14} />
    </Link>
  )
}

/** The level of leaving now in the Next destination box, on every tab (0.28), and too little water (0.36.0); nothing until it is known. */
export function LeavingNowLevel({ boat, destination, onShow }: { boat: UserBoat; destination: Destination; onShow: () => void }) {
  const { data, isPlaceholderData } = useLeavingNow(boat, destination)
  const water = useWaterNow(boat, destination)
  return (
    <>
      {data && !isPlaceholderData ? <LevelButton level={data.rating.level} what={t('nextPassage.now')} onShow={onShow} /> : null}
      {water?.kind === 'shallow' ? (
        <button type="button" className="level-button next-destination-water" onClick={onShow} title={t('passage.show')}>
          <Icon name="depth" size={16} />
          <span className="visually-hidden">{t('nextPassage.now')}: </span>
          {water.title}
        </button>
      ) : null}
    </>
  )
}

/**
 * The next passage while moored (0.28, owner's decision 2026-12-19: a compact card, not the route's whole weather; first
 * in the Passage tab since 2026-12-23): how demanding leaving now is with its main alerts, the best window (with the
 * route's own filters) and the way to the route page to plan it. Since 0.36.0 also too little or just enough water to
 * leave now, and when there is enough. For planning, not for navigation.
 */
export function NextPassage({ boat, destination: d }: { boat: UserBoat; destination: Destination }) {
  const weather = useLeavingNow(boat, d)
  const { departures, window, best } = useBestWindow(boat, d.routeId, passageOf(boat, d))
  const now = weather.data
  const dashboard = `/boats/${encodeURIComponent(boat.id)}`
  const back = { back: { to: dashboard, label: t('nav.dashboard') } }
  const water = <WaterNow boat={boat} destination={d} back={back} />
  const alerts = now ? mergeAlerts(now.rating.warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind))).slice(0, MAX_ALERTS) : []
  return (
    <section className="next-passage" aria-label={t('nextPassage.title')}>
      <div className="next-passage-head">
        <h2 className="section-label">{t('nextPassage.title')}</h2>
        <PlanLink to={planTo(boat.id, d.routeId, d.reverse, best?.depart)} back={back} />
      </div>
      {now ? (
        <dl className="next-passage-facts">
          <dt>{t('nextPassage.now')}</dt>
          <dd>
            <span className="next-passage-rating">
              <LevelBadge level={now.rating.level} />
              {now.sailIndex ? <SailIndexBadge value={now.sailIndex} /> : null}
            </span>
            {water}
            <CurrentNow boat={boat} destination={d} back={back} />
            {alerts.length ? <span className="next-passage-note muted">{alerts.map(alertBrief).join(' · ')}</span> : null}
          </dd>
          {departures.data ? (
            <>
              <dt>{t('nextPassage.best')}</dt>
              <dd>
                <Window window={window} best={best} />
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <>
          <p className="muted" role="status">
            {t(weather.isError ? 'nextPassage.unavailable' : 'nextPassage.loading')}
          </p>
          {weather.isError ? water : null}
        </>
      )}
    </section>
  )
}

/** Too little or just enough water to leave now, in one line (owner 2026-12-29): when to leave for enough, there, on the route's page. */
function WaterNow({ boat, destination: d, back }: { boat: UserBoat; destination: Destination; back: BackState }) {
  const water = useWaterNow(boat, d)
  if (!water) return null
  // just enough is no reason to wait, but the line leads to where there is more
  const text = water.next && water.kind === 'shallow' ? water.next.text : water.title
  return (
    <span className="next-passage-line next-passage-note" data-kind={water.kind}>
      <Icon name="depth" size={16} />
      {water.next ? (
        <Link to={planTo(boat.id, d.routeId, d.reverse, water.next.depart)} state={back}>
          {text}
        </Link>
      ) : (
        <span>{text}</span>
      )}
    </span>
  )
}

/** Leaving now against the current (0.39), in one line: from when it is with the boat, how much it costs is on the route's page; nothing while it is. */
function CurrentNow({ boat, destination: d, back }: { boat: UserBoat; destination: Destination; back: BackState }) {
  const departAt = quarterOf(useNowMinute())
  const says = currentSays(useRouteCurrent(boat.id, d.routeId, passageOf(boat, d)).data, departAt)
  if (!says || says.fair) return null
  const from = says.next?.from
  return (
    <span className="next-passage-line next-passage-note">
      <Icon name="flow" size={16} />
      {from ? (
        <Link to={planTo(boat.id, d.routeId, d.reverse, from)} state={back}>
          {t('current.withFrom', { from: startText(from, departAt) })}
        </Link>
      ) : (
        says.title
      )}
    </span>
  )
}

/** The best window of a route's forecast, with the filters chosen on its page. */
function useBestWindow(boat: UserBoat, routeId: string, passage: { reverse: boolean; speed: number; from?: number }) {
  const [filters] = useState(() => storedFilters(boat.id, routeId))
  const departures = useRouteDepartures(boat.id, routeId, { ...passage, daylight: filters.arrive, departDaylight: filters.depart, enoughWater: filters.water, withCurrent: filters.current })
  const window = departures.data?.best[0]
  return { departures, window, best: window && departures.data?.departures.find((x) => x.depart === window.best) }
}

function Window({ window, best }: { window: RouteDepartures['best'][number] | undefined; best: RouteDeparture | undefined }) {
  if (!window || !best) return <span className="muted">{t('nextPassage.noBest')}</span>
  return (
    <>
      <span className="next-passage-rating">
        <strong>{windowText(window)}</strong>
        <LevelBadge level={best.level} />
        <SailIndexBadge value={best} />
      </span>
      <span className="next-passage-note muted">{[leaves(best), arrivalText(best), waterNote(best)].filter(Boolean).join(' · ')}</span>
    </>
  )
}

/**
 * A trip's next leg (owner's decision 2026-12-23): its best departure in the coming days, at the planning speed. Lines
 * like a sailed track's in the same list: when and until when, then level and Sail index.
 * One window only: to compare, "Plan departure" opens the route's page beside what `children` offers.
 */
export function BestWindow({ boat, routeId, reverse, back, children }: { boat: UserBoat; routeId: string; reverse: boolean; back: BackState; children?: ReactNode }) {
  const { departures, window, best } = useBestWindow(boat, routeId, { reverse, speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED })
  const actions = (
    <div className="leg-next-actions">
      {children}
      <PlanLink to={planTo(boat.id, routeId, reverse, best?.depart)} back={back} />
    </div>
  )
  if (!departures.data)
    return (
      <>
        {departures.isError ? <p className="muted">{t('nextPassage.unavailable')}</p> : <p className="muted" role="status">{t('nextPassage.loading')}</p>}
        {actions}
      </>
    )
  return (
    <>
    <div className="leg-window">
      <span>
        <span className="muted">{t('nextPassage.best')}</span> {window && best ? <strong>{windowText(window)}</strong> : <span className="muted">· {t('nextPassage.noBest')}</span>}
      </span>
      {window && best ? (
        <>
          <span className="muted leg-window-arrives">
            {leaves(best) ? `${leaves(best)} · ` : ''}
            {arrivalText(best, dayKey(best.arrive) === dayKey(window.to) ? formatTime(best.arrive) : formatWeekdayTime(best.arrive))}
            {waterNote(best) ? ` · ${waterNote(best)}` : ''}
          </span>
          <span className="trip-track-badges">
            <LevelBadge level={best.level} />
            <SailIndexBadge value={best} />
          </span>
        </>
      ) : null}
    </div>
    {actions}
    </>
  )
}

/** "Sat 06:00–09:00", the end with its weekday where it is another day. */
function windowText(w: { from: string; to: string }): string {
  if (w.from === w.to) return formatWeekdayTime(w.from)
  return t('departures.window', { from: formatWeekdayTime(w.from), to: dayKey(w.to) === dayKey(w.from) ? formatTime(w.to) : formatWeekdayTime(w.to) })
}
