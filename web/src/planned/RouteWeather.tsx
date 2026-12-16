import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { PlannedRoute, RouteEnd, RouteWeather as RouteWeatherAnswer, UserBoat } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { shortEndName } from '../dashboard/values.ts'
import type { ExpectedBoat, MapBadge } from '../map/BoatMap.tsx'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { formatDay, formatTime, formatWeekdayDayTime, formatWeekdayTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { isOwner } from '../app/boats.ts'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useRouteWeather } from './queries.ts'
import { RouteWeatherCharts } from './RouteWeatherCharts.tsx'
import { RatingBadge, TopicTiles } from '../weather/WeatherOverview.tsx'
import { TOPICS, topicHasData, topicOfWarning, topicSummary, type Topic } from '../weather/topics.ts'
import { AlertsList } from '../weather/AlertsList.tsx'
import { TopicTable } from '../weather/TopicTable.tsx'
import { alertWindows, forecastStopsAt, inWindows, levelStretches, positionAlong, markerSamples, nearestSample, type LevelStretch, type RouteWeatherChoice } from './routeWeather.ts'
import { topicBadge } from '../weather/badges.ts'

export interface RouteWeatherMap {
  expected: ExpectedBoat | null
  /** The route by how demanding each stretch is (0.18). */
  levels: LevelStretch[] | null
  /** The chosen topic's markers along the route (0.18). */
  badges: MapBadge[] | null
}

/**
 * The speed the passage is worked out with, in the arrival line (owner's decision: set in Settings only, never
 * here): the boat's planning speed or the default; for the owner a link to Settings, where it is changed.
 */
function PlanningSpeed({ boat }: { boat: UserBoat }) {
  const speed = formatSpeed(boat.planningSpeed ?? DEFAULT_PLANNING_SPEED)
  const what = t(boat.planningSpeed === null ? 'routeWeather.speedDefault' : 'routeWeather.speedSet', { speed })
  return isOwner(boat) ? (
    <Link
      className="route-speed-link"
      to="/settings"
      title={`${what} ${t('routeWeather.speedChange')}`}
      aria-label={`${what} ${t('routeWeather.speedChange')}`}
    >
      {speed}
    </Link>
  ) : (
    <span title={what}>
      {speed}
      <span className="visually-hidden"> ({what})</span>
    </span>
  )
}

/**
 * The weather along a planned route (release 0.16, owner's decisions): a departure (now, or within the forecast), the
 * direction (⇅ in the passage) and the boat's planning speed (owner's decision: set by the owner in Settings only;
 * shown here as text, the owner gets a link to change it), then the passage, its level, alerts and topics. The level
 * colours, the topic's markers and the expected position go to the page's map through `onMap`. Owner and crew only;
 * not for navigation.
 */
export function RouteWeather({ boat, route, onMap }: { boat: UserBoat; route: PlannedRoute; onMap: (m: RouteWeatherMap) => void }) {
  const [reverse, setReverse] = useState(false)
  const [departText, setDepartText] = useState('') // '' = now
  const now = useNowMinute()
  const choice: RouteWeatherChoice = {
    reverse,
    depart: (departText && fromLocalInput(departText)) || null,
    speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED,
  }
  // a string, so the same choice is the same value (an object would be new on every render)
  const asked = useDebounced(JSON.stringify(choice), 300)
  const query = useRouteWeather(boat.id, route.id, JSON.parse(asked) as RouteWeatherChoice)
  const data = query.data
  // the topic the charts show (0.18, owner's decision: one at a time); not remembered
  const [chosenTopic, setTopic] = useState<Topic>('wind')
  const values = useMemo(() => (data ? [...data.points.map((p) => p.weather), ...data.timeline.map((s) => s.weather)] : []), [data])
  const enabled = (k: Topic) => topicHasData(values, k)
  // a topic that has no data on this answer (another route, the forecast's end): the first that has
  const topic = !data || enabled(chosenTopic) ? chosenTopic : (TOPICS.find(enabled) ?? 'wind')
  // a moment of the timeline (the charts, a table row, an alert, 0.18): the outlined boat on the map
  const [hovered, setHovered] = useState<number | null>(null)
  // the tapped alert, marked while its moment shows
  const [picked, setPicked] = useState<{ key: string; i: number | null } | null>(null)
  const charts = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  // another topic never makes the panel shorter (owner's report: scrolled to the end, a topic with fewer charts or rows
  // shortened the page under the view and it jumped up): it keeps at least the height it had; a new answer (direction,
  // departure) starts afresh
  const chooseTopic = (k: Topic) => {
    const el = charts.current
    if (el) el.style.minHeight = `${Math.max(el.offsetHeight, parseFloat(el.style.minHeight) || 0)}px`
    setTopic(k)
  }
  useEffect(() => {
    if (charts.current) charts.current.style.minHeight = ''
  }, [data])
  // the hours an alert of the chosen topic covers: marked on the charts, in the table and on the map (0.18)
  const windows = useMemo(() => (data ? alertWindows(data.rating.warnings, topic) : []), [data, topic])
  const levels = useMemo(() => (data ? levelStretches(data, route.geometry.coordinates, route.distance) : null), [data, route])
  // the chosen topic at the marker places (the table's rows), on the route's own line; the alert colour where an
  // alert of that topic covers the hour
  const badges = useMemo((): MapBadge[] | null => {
    if (!data) return null
    return markerSamples(data).flatMap((i) => {
      const s = data.timeline[i]!
      const badge = topicBadge(topic, s.weather, s.phase === 'after' ? null : s.direction, data.timeline[i + 1]?.weather?.seaLevel)
      if (!badge) return []
      return [{ position: positionAlong(data.reverse, route.geometry.coordinates, route.distance, s.along).position, ts: s.ts, badge, alert: inWindows(windows, s.ts) }]
    })
  }, [data, route, topic, windows])
  // the outlined boat on the route's own line, with the chosen topic's badge (0.18; the wind's before), its angle to
  // the sample's course before departure and under way, not after arrival
  const at = !data || hovered === null ? undefined : data.timeline[hovered]
  const boatAt = data && at ? positionAlong(data.reverse, route.geometry.coordinates, route.distance, at.along) : null
  const badge = data && at && hovered !== null ? topicBadge(topic, at.weather, at.phase === 'after' ? null : at.direction, data.timeline[hovered + 1]?.weather?.seaLevel) : null
  const expected: ExpectedBoat | null = boatAt ? { ...boatAt, badge } : null
  useEffect(
    () => {
      onMap({ expected, levels, badges })
    },
    [levels, badges, expected?.position.latitude, expected?.position.longitude, badge?.label], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const [from, to] = reverse ? [route.end, route.start] : [route.start, route.end]
  // −1 h / +1 h (owner's wish: leaving earlier or later is the question; the date field is fiddly on phones):
  // never before now (back to "now" instead), never past the forecast's end
  const departAt = departText ? (fromLocalInput(departText) ?? now.toISOString()) : now.toISOString()
  const shift = (hours: number) => {
    const next = Date.parse(departAt) + hours * 3_600_000
    setDepartText(next <= Date.now() ? '' : toLocalInput(new Date(next)))
  }
  // past the forecast the server says how far it reaches (0.18.1, sailor review S1): the page says so, and the
  // stepper and the date field stop there
  const beyondEnd = beyondForecast(query.error)
  const forecastEnd = data?.forecastEnd ?? beyondEnd ?? undefined
  const laterOk = !forecastEnd || Date.parse(departAt) + 3_600_000 <= Date.parse(forecastEnd)
  const directionLabel = (r: boolean) => (r ? `${shortEndName(route.end)} → ${shortEndName(route.start)}` : `${shortEndName(route.start)} → ${shortEndName(route.end)}`)

  // between the level and the tiles (owner's wish after the UX review): the level's reasons under it, the tiles
  // right above the charts they choose
  const alerts = data ? (
    <AlertsList
      warnings={data.rating.warnings}
      picked={picked && picked.i === hovered ? picked.key : null}
      onPick={(w, key) => {
        // its topic, and its worst moment on the charts and the map (the arrival for darkness); the charts
        // brought into view where they are below the screen (phones)
        const k = topicOfWarning(w.kind)
        if (k && enabled(k)) chooseTopic(k)
        const i = nearestSample(data.timeline, w.kind === 'darkArrival' ? w.to : (w.peakAt ?? w.from))
        setHovered(i)
        setPicked({ key, i })
        if (charts.current) bringIntoView(charts.current, controls.current)
      }}
    />
  ) : null

  return (
    <section className="route-weather" aria-label={t('routeWeather.title')}>
      {/* the departure pinned (0.17), on one row since 0.18.1 (UX review U1); the direction is swapped in the
          passage, where its ends are (owner's decision) */}
      <div className="route-weather-controls" ref={controls}>
        <Departure departAt={departAt} chosen={departText !== ''} laterOk={laterOk} max={forecastEnd} onText={setDepartText} onShift={shift} />
      </div>
      {data ? (
        <div className={query.isPlaceholderData ? 'route-weather-body updating' : 'route-weather-body'} aria-busy={query.isFetching}>
          <Passage
            answer={data}
            from={from}
            to={to}
            reverse={reverse}
            onSwap={() => setReverse((r) => !r)}
            swapLabel={t('routeWeather.directionSwap', { direction: directionLabel(reverse), other: directionLabel(!reverse) })}
            boat={boat}
            topic={topic}
            onTopic={chooseTopic}
            enabled={enabled}
            alerts={alerts}
          />
          {forecastStopsAt(data.points) ? (
            <p className="route-weather-beyond muted">
              {t('routeWeather.beyond', {
                when: formatWeekdayTime(forecastStopsAt(data.points)!),
              })}
            </p>
          ) : null}
          <div className="topic-panel" ref={charts} role="region" aria-label={t('topic.panel', { topic: t(`topic.${topic}`) })}>
            <RouteWeatherCharts answer={data} topic={topic} windows={windows} hovered={hovered} onHover={setHovered} />
            {topic === 'tide' ? <HarbourTides answer={data} from={from} to={to} /> : null}
            <RouteTopicTable answer={data} topic={topic} windows={windows} hovered={hovered} onHover={setHovered} />
          </div>
          <p className="weather-source muted">
            {t('routeWeather.notForNavigation')}
            {data.simulated ? null : (
              <>
                {' '}
                <WeatherCredit source="open-meteo" />
              </>
            )}
          </p>
        </div>
      ) : beyondEnd ? (
        <BeyondForecast end={beyondEnd} onNow={() => setDepartText('')} />
      ) : query.isError ? (
        <WeatherUnavailable error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <p className="muted">{t('routeWeather.loading')}</p>
      )}
    </section>
  )
}

/** The forecast's end where the departure lies past it (`beyond_forecast`); else null. */
export function beyondForecast(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'beyond_forecast') return null
  const end = error.details.forecastEnd
  return typeof end === 'string' ? end : null
}

/** A departure past the forecast (0.18.1): how far it reaches and "Now", not "the weather service isn't answering". */
function BeyondForecast({ end, onNow }: { end: string; onNow: () => void }) {
  return (
    <div className="weather-unavailable" role="status">
      <Icon name="info" size={20} />
      <div>
        <p className="weather-unavailable-title">{t('routeWeather.beyondForecast', { when: `${formatDay(end)}, ${formatTime(end)}` })}</p>
        <p className="muted">{t('routeWeather.beyondForecastHint')}</p>
      </div>
      <button type="button" className="button-small" onClick={onNow}>
        {t('routeWeather.now')}
      </button>
    </div>
  )
}

/**
 * The departure (owner's wishes: easy to shift by an hour, calmer than a form): ‹ the day and time written out ›,
 * the written time opens the browser's date picker (an invisible `datetime-local` over it), "Now" back to now (its own button after the stepper, greyed while the departure is now, so nothing moves); both the direction and
 * the departure span the panel.
 */
function Departure({
  departAt,
  chosen,
  laterOk,
  max,
  onText,
  onShift,
}: {
  departAt: string
  chosen: boolean
  laterOk: boolean
  max: string | undefined
  onText: (text: string) => void
  onShift: (hours: number) => void
}) {
  return (
    <div className="route-depart" role="group" aria-label={t('routeWeather.depart')}>
      <span className="visually-hidden">{t('routeWeather.depart')}</span>
      <div className="route-depart-row">
        <div className="route-depart-stepper">
          <button
            type="button"
            className="icon-button"
            onClick={() => onShift(-1)}
            disabled={!chosen}
            aria-label={t('routeWeather.earlier')}
            title={t('routeWeather.earlier')}
          >
            <Icon name="back" size={18} />
          </button>
          <label className="route-depart-when">
            <span aria-hidden="true">
              {chosen ? formatWeekdayDayTime(departAt) : t('routeWeather.departNow', { time: formatTime(departAt) })}
            </span>
            <input
              type="datetime-local"
              aria-label={t('routeWeather.depart')}
              value={toLocalInput(departAt)}
              min={toLocalInput(new Date())}
              max={max ? toLocalInput(max) : undefined}
              onChange={(e) => onText(e.target.value)}
              onClick={(e) => (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.()}
            />
          </label>
          <button
            type="button"
            className="icon-button"
            onClick={() => onShift(1)}
            disabled={!laterOk}
            aria-label={t('routeWeather.later')}
            title={t('routeWeather.later')}
          >
            <Icon name="chevron" size={18} />
          </button>
        </div>
        <button type="button" className="route-depart-now" onClick={() => onText('')} disabled={!chosen}>
          {t('routeWeather.now')}
        </button>
      </div>
    </div>
  )
}

/** Where from and when, where to and when (pins as on the map), then distance, time under way and the speed. */
function Passage({
  answer,
  from,
  to,
  reverse,
  onSwap,
  swapLabel,
  boat,
  topic,
  onTopic,
  enabled,
  alerts,
}: {
  answer: RouteWeatherAnswer
  from: RouteEnd
  to: RouteEnd
  reverse: boolean
  onSwap: () => void
  swapLabel: string
  boat: UserBoat
  topic: Topic
  onTopic: (t: Topic) => void
  enabled: (t: Topic) => boolean
  alerts: ReactNode
}) {
  return (
    <div className="route-passage">
      {/* ⇅ beside the two ends sails the other way, as in map apps (0.18.1, owner's decision) */}
      <div className="route-passage-trip">
        <ol className="route-passage-ends">
          <li>
            <PinIcon kind={reverse ? 'end' : 'start'} home={from.home} />
            <span className="route-passage-place">{shortEndName(from)}</span>
            <span className="route-passage-when">{t('routeWeather.departs', { when: formatWeekdayTime(answer.depart) })}</span>
          </li>
          <li>
            <PinIcon kind={reverse ? 'start' : 'end'} home={to.home} />
            <span className="route-passage-place">{shortEndName(to)}</span>
            <strong className="route-passage-when">{t('routeWeather.arrives', { when: formatWeekdayTime(answer.arrive) })}</strong>
          </li>
        </ol>
        <button type="button" className="route-swap" onClick={onSwap} aria-label={swapLabel} title={swapLabel}>
          <Icon name="swap" size={18} />
        </button>
      </div>
      <p className="route-passage-facts muted">
        {t('routeWeather.summary', {
          distance: formatDistance(answer.distance),
          duration: formatDuration((Date.parse(answer.arrive) - Date.parse(answer.depart)) / 1000),
        })}
        {' · '}
        <PlanningSpeed boat={boat} />
      </p>
      <Overview answer={answer} topic={topic} onTopic={onTopic} enabled={enabled} alerts={alerts} />
    </div>
  )
}

/**
 * The passage at a glance under a hairline (0.18, owner's decisions): how demanding it is, the alerts that make it so
 * (owner's wish after the UX review), then a tile per topic over the passing times (alerts mark theirs), right above
 * the charts a tile chooses.
 */
function Overview({
  answer,
  topic,
  onTopic,
  enabled,
  alerts,
}: {
  answer: RouteWeatherAnswer
  topic: Topic
  onTopic: (t: Topic) => void
  enabled: (t: Topic) => boolean
  alerts: ReactNode
}) {
  const summary = useMemo(
    () => topicSummary(answer.points.map((p) => p.weather), answer.harbourTides, answer.arrive, answer.rating.warnings),
    [answer],
  )
  return (
    <div className="route-passage-overview">
      <RatingBadge rating={answer.rating} />
      {alerts}
      <TopicTiles summary={summary} topic={topic} onTopic={onTopic} enabled={enabled} label={t('routeWeather.extremes')} />
    </div>
  )
}

/**
 * High and low water around the departure and the arrival (0.18, owner's decision), under the tide's chart: the one
 * before and the one after at each harbour. Said so where the sea level there hardly moves.
 */
function HarbourTides({ answer, from, to }: { answer: RouteWeatherAnswer; from: RouteEnd; to: RouteEnd }) {
  const harbour = (end: RouteEnd, h: RouteWeatherAnswer['harbourTides']['departure'], label: 'departure' | 'arrival') => (
    <div>
      <dt>{t(`topic.tide.${label}Harbour`, { place: shortEndName(end) })}</dt>
      <dd>
        {h && (h.before || h.after)
          ? [h.before, h.after]
              .filter((x) => x !== null)
              .map((x) => `${t(`topic.tide.${x.kind}`, { time: formatWeekdayTime(x.ts) })} ${format('waveHeight', x.height, 1)}`)
              .join(' · ')
          : t('topic.tide.none')}
      </dd>
    </div>
  )
  return (
    <div className="harbour-tides">
      <dl>
        {harbour(from, answer.harbourTides.departure, 'departure')}
        {harbour(to, answer.harbourTides.arrival, 'arrival')}
      </dl>
      <p className="muted">{t('weather.currentHint')}</p>
    </div>
  )
}

/**
 * The charts brought up after a tapped alert (UX review: on phones they sat far below, the tap showed nothing):
 * where their top lies in the lower part of the view, scrolled to just under the pinned direction and departure.
 * The scrolling box is the page on phones, the side panel on wide screens.
 */
function bringIntoView(el: HTMLElement, pinned: HTMLElement | null) {
  let box: HTMLElement | null = el.parentElement
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
  const top = box ? box.getBoundingClientRect().top : 0
  const height = box ? box.clientHeight : window.innerHeight
  const at = el.getBoundingClientRect().top - top
  if (at < height * 0.4) return
  // where the pinned controls end once stuck: their sticky offset and their height
  const style = pinned ? getComputedStyle(pinned) : null
  const under = pinned && style!.position === 'sticky' ? (parseFloat(style!.top) || 0) + pinned.offsetHeight : 0
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ;(box ?? window).scrollBy({ top: at - under - 8, behavior: smooth ? 'smooth' : 'auto' })
}

/** The time now, to the minute, for the departure field while it says "now". */
function useNowMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/**
 * The table at the marker places (0.18, owner's decisions: at most 12 rows, the chosen topic's columns); its rows
 * are timeline samples, so a row's moment is the charts' too.
 */
function RouteTopicTable({
  answer,
  topic,
  windows,
  hovered,
  onHover,
}: {
  answer: RouteWeatherAnswer
  topic: Topic
  windows: Array<[number, number]>
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const rows = useMemo(() => {
    const row = (i: number) => {
      const s = answer.timeline[i]
      return s && { ts: s.ts, along: s.along, course: s.phase === 'after' ? null : s.direction, weather: s.weather, alert: inWindows(windows, s.ts) }
    }
    return markerSamples(answer).map((i) => ({ i, row: row(i)!, next: row(i + 1) }))
  }, [answer, windows])
  return <TopicTable rows={rows} topic={topic} label={t('routeWeather.tableTitle')} hovered={hovered} onHover={onHover} />
}
