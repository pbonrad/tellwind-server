import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { PlannedRoute, Position, RouteEnd, RouteRatingWarning, RouteWeather as RouteWeatherAnswer, UserBoat } from '../api/schema.gen.ts'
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
import { DeparturePicker } from './DeparturePicker.tsx'
import { BestDepartures } from './BestDepartures.tsx'
import { RouteWeatherCharts } from './RouteWeatherCharts.tsx'
import { RatingBadge, TopicTiles } from '../weather/WeatherOverview.tsx'
import { topicSummary, type Topic } from '../weather/topics.ts'
import { useTopicPanel, type TopicSource } from '../weather/useTopicPanel.ts'
import { TopicPanel } from '../weather/TopicPanel.tsx'
import { AlertsList, alertKey, mergeAlerts, SHOWN_ELSEWHERE } from '../weather/AlertsList.tsx'
import { TopicTable } from '../weather/TopicTable.tsx'
import { HarbourTides } from '../weather/HarbourTides.tsx'
import { PassageLoading } from '../weather/PassageLoading.tsx'
import { forecastStopsAt, type RouteWeatherChoice } from './routeWeather.ts'
import { alertLabel, alertsAt, alertStretch, levelStretches, sampleAlong, type PassageMap } from '../weather/passage.ts'
import { alongNearest, positionAlong } from '../map/geometry.ts'
import { markerSamples } from '../weather/timeline.ts'
import { topicBadge } from '../weather/badges.ts'

/** What the route's weather gives the page's map. */
export type RouteWeatherMap = PassageMap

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
  // the hours the charts are being dragged by (2026-12-19, see `onPan` below); null when they aren't. A drag back to
  // where it began (or to now) is still a drag: the scale stays held until it is let go (owner's report)
  const [drag, setDrag] = useState<number | null>(null)
  const dragging = drag !== null
  const dragHours = drag ?? 0
  const departAt = departText ? (fromLocalInput(departText) ?? now.toISOString()) : now.toISOString()
  // while dragging, the departure under the pointer (written as the stepper would set it, so letting go asks nothing new)
  const dragged = Date.parse(departAt) + dragHours * 3_600_000
  const dragDepart = dragged <= Date.now() ? null : (fromLocalInput(toLocalInput(new Date(dragged))) ?? null)
  const choice: RouteWeatherChoice = {
    reverse,
    depart: dragging ? dragDepart : (departText && fromLocalInput(departText)) || null,
    speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED,
  }
  // a string, so the same choice is the same value (an object would be new on every render); while dragging the
  // departure under the pointer is asked for once it rests for the same moment (owner's wish: the curves fill in)
  const asked = useDebounced(JSON.stringify(choice), 300)
  const query = useRouteWeather(boat.id, route.id, JSON.parse(asked) as RouteWeatherChoice)
  const data = query.data
  const controls = useRef<HTMLDivElement>(null)
  const source = useMemo<TopicSource | null>(
    () =>
      data ? { values: [...data.points.map((p) => p.weather), ...data.timeline.map((s) => s.weather)], warnings: data.rating.warnings, timeline: data.timeline } : null,
    [data],
  )
  const { topic, enabled, chooseTopic, hovered, setHovered, pickedKey, pickAlert, notes, panel } = useTopicPanel(source, controls)
  const levels = useMemo(() => (data ? levelStretches(data, route.geometry.coordinates, route.distance) : null), [data, route])
  // an alert's stretches on the map (2026-12-17, owner's wish): while hovered (or focused), else the tapped one's while
  // its moment shows; a merged alert marks each of its runs, never the gaps between them
  const [hoverRuns, setHoverRuns] = useState<RouteRatingWarning[] | null>(null)
  const [pickedRuns, setPickedRuns] = useState<RouteRatingWarning[] | null>(null)
  // a new answer (another departure or direction) has other alerts
  useEffect(() => {
    setHoverRuns(null)
    setPickedRuns(null)
  }, [data])
  // the alerts the list shows (merged), for the marks on the map's badges and the moment's
  const listed = useMemo(() => (data ? mergeAlerts(data.rating.warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind))) : []), [data])
  // the listed alerts the moment shown lies in (2026-12-18, owner's wish): their rows lit, the runs holding it marked
  // on the map when no alert is hovered or tapped, and a mark on the outlined boat's badge
  const moment = data && hovered !== null ? data.timeline[hovered] : undefined
  const inAlerts = useMemo(() => (data && moment ? alertsAt(data, listed, moment) : []), [data, listed, moment])
  const atKeys = useMemo(() => new Set(inAlerts.map((a) => alertKey(a.alert))), [inAlerts])
  const momentRuns = useMemo(() => (inAlerts.length ? inAlerts.flatMap((a) => a.runs) : null), [inAlerts])
  const markRuns = hoverRuns ?? (pickedKey ? pickedRuns : null) ?? momentRuns
  const marked = useMemo(
    () => (data && markRuns ? markRuns.flatMap((w) => alertStretch(data, w, route.geometry.coordinates, route.distance)) : null),
    [data, markRuns, route],
  )
  // the chosen topic at the marker places (the table's rows), on the route's own line
  const badges = useMemo((): MapBadge[] | null => {
    if (!data) return null
    return markerSamples(data).flatMap((i) => {
      const s = data.timeline[i]!
      const badge = topicBadge(topic, s.weather, s.phase === 'after' ? null : s.direction, data.timeline[i + 1]?.weather?.seaLevel)
      if (!badge) return []
      // the alert list's mark where the marker lies in an alert (2026-12-18, owner's wish), as on the outlined boat's
      const alert = alertLabel(alertsAt(data, listed, s).map((a) => a.alert))
      // the route's line there too: the badge goes beside it (2026-12-18)
      const { position, direction } = positionAlong(data.reverse, route.geometry.coordinates, route.distance, s.along)
      return [{ position, direction, ts: s.ts, along: s.along, badge, alert }]
    })
  }, [data, route, topic, listed])
  // the outlined boat on the route's own line, with the chosen topic's badge (0.18; the wind's before), its angle to
  // the sample's course before departure and under way, not after arrival
  const at = !data || hovered === null ? undefined : data.timeline[hovered]
  const boatAt = data && at ? positionAlong(data.reverse, route.geometry.coordinates, route.distance, at.along) : null
  const badge = data && at && hovered !== null ? topicBadge(topic, at.weather, at.phase === 'after' ? null : at.direction, data.timeline[hovered + 1]?.weather?.seaLevel) : null
  const alert = alertLabel(inAlerts.map((a) => a.alert))
  // the moment's time and distance under its badge, as on the markers (2026-12-19, owner's wish)
  const expected: ExpectedBoat | null = boatAt && at ? { ...boatAt, badge, alert, when: { ts: at.ts, along: at.along, firstTs: data!.depart } } : null
  // the mouse on the route's line (2026-12-18, owner's wish): the passage's sample nearest that point along the route
  const hoverFrom = useRef({ data, route, setHovered })
  hoverFrom.current = { data, route, setHovered }
  const onHover = useCallback((p: Position | null) => {
    const { data, route, setHovered } = hoverFrom.current
    if (!p || !data) return setHovered(null)
    setHovered(sampleAlong(data.timeline, alongNearest(data.reverse, route.geometry.coordinates, route.distance, p.longitude, p.latitude)))
  }, [])
  // the wind overlay's hour (0.21, owner's wish): the moment pointed at, else the departure
  const windAt = at?.ts ?? data?.depart ?? null
  useEffect(
    () => {
      onMap({ expected, levels, marked, badges, onHover, at: windAt })
    },
    [levels, marked, badges, expected?.position.latitude, expected?.position.longitude, badge?.label, alert?.label, at?.ts, windAt], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const [from, to] = reverse ? [route.end, route.start] : [route.start, route.end]
  // −1 h / +1 h (owner's wish: leaving earlier or later is the question; the date field is fiddly on phones):
  // never before now (back to "now" instead), never past the forecast's end
  const shift = (hours: number) => {
    const next = Date.parse(departAt) + hours * 3_600_000
    setDepartText(next <= Date.now() ? '' : toLocalInput(new Date(next)))
  }
  // past the forecast the server says how far it reaches (0.18.1, sailor review S1): the page says so, and the
  // stepper and the date field stop there
  const beyondEnd = beyondForecast(query.error)
  const forecastEnd = data?.forecastEnd ?? beyondEnd ?? undefined
  const laterOk = !forecastEnd || Date.parse(departAt) + 3_600_000 <= Date.parse(forecastEnd)
  // the charts dragged sideways (2026-12-19, owner's decision): they slide by whole hours and the departure reads
  // along; let go, it is set as the stepper would. Kept between now and the forecast's end, as the stepper. Until the
  // answer for the new departure is in, the charts stay where they were let go (owner's report: they jumped back to
  // the old departure first); the stepper's hours slide the same way. While dragging, the departure under the pointer
  // is asked for whenever the drag rests (owner's wish: the curves no longer stop at the loaded hours), and the charts
  // slide by however far the shown answer's departure lies from it.
  const onPan = (hours: number, done: boolean) => {
    const at = Date.parse(departAt)
    const earliest = -Math.ceil((at - Date.now()) / 3_600_000) // back to now
    const latest = forecastEnd ? Math.max(0, Math.floor((Date.parse(forecastEnd) - at) / 3_600_000)) : Infinity
    const h = Math.min(latest, Math.max(Math.min(0, earliest), hours))
    if (done) {
      setDrag(null)
      if (h !== 0) shift(h)
      return
    }
    if (!dragging) setHovered(null)
    setDrag(h)
  }
  const previewAt = !dragging ? departAt : new Date(Math.max(Date.now(), Date.parse(departAt) + dragHours * 3_600_000)).toISOString()
  const previewChosen = !dragging ? departText !== '' : Date.parse(departAt) + dragHours * 3_600_000 > Date.now()
  const pending = query.isPlaceholderData || asked !== JSON.stringify(choice)
  const shiftSeconds = !data || !(pending || dragging) ? 0 : (Math.max(Date.now(), dragged) - Date.parse(data.depart)) / 1000
  const directionLabel = (r: boolean) => (r ? `${shortEndName(route.end)} → ${shortEndName(route.start)}` : `${shortEndName(route.start)} → ${shortEndName(route.end)}`)

  // between the level and the tiles (owner's wish after the UX review): the level's reasons under it, the tiles
  // right above the charts they choose
  const alerts = data ? (
    <AlertsList
      warnings={data.rating.warnings}
      picked={pickedKey}
      at={atKeys}
      onPick={(w, key) => {
        pickAlert(w, key)
        setPickedRuns(w.runs)
      }}
      onMark={setHoverRuns}
    />
  ) : null

  return (
    <section className="route-weather" aria-label={t('routeWeather.title')}>
      {/* the departure pinned (0.17), on one row since 0.18.1 (UX review U1); the direction is swapped in the
          passage, where its ends are (owner's decision) */}
      <div className="route-weather-controls" ref={controls}>
        <Departure departAt={previewAt} chosen={previewChosen} laterOk={laterOk} max={forecastEnd} onText={setDepartText} onShift={shift} />
      </div>
      {data ? (
        <div
          // not dimmed while dragging: the answers come and go under the pointer
          className={query.isPlaceholderData && !dragging ? 'route-weather-body updating' : 'route-weather-body'}
          aria-busy={query.isFetching}
        >
          {/* every departure hour and the best windows (2026-12-19): a tap sets the departure, as the stepper would */}
          <BestDepartures
            boatId={boat.id}
            routeId={route.id}
            reverse={reverse}
            speed={choice.speed}
            departAt={previewAt}
            onChoose={(iso) => setDepartText(Date.parse(iso) <= Date.now() ? '' : toLocalInput(new Date(iso)))}
          />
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
          <TopicPanel topic={topic} panel={panel}>
            <RouteWeatherCharts answer={data} topic={topic} notes={notes} hovered={hovered} onHover={setHovered} shiftSeconds={shiftSeconds} onPan={onPan} holdScale={dragging || pending} />
            {topic === 'tide' ? <HarbourTides tides={data.harbourTides} from={shortEndName(from)} to={shortEndName(to)} /> : null}
            <RouteTopicTable answer={data} topic={topic} hovered={hovered} onHover={setHovered} />
          </TopicPanel>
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
        <PassageLoading text={t('routeWeather.loading')} />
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
 * the written time opens Tellwind's own picker (`DeparturePicker`, days and hours with "Done"; the browser's had no way
 * to close it, owner's report 2026-12-17), "Now" back to now (its own button after the stepper, greyed while the departure is now, so nothing moves); both the direction and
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
  const [open, setOpen] = useState(false)
  const pickerId = useId()
  const close = useCallback(() => setOpen(false), [])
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
          <button
            type="button"
            className="route-depart-when"
            aria-label={`${t('routeWeather.depart')}: ${chosen ? formatWeekdayDayTime(departAt) : t('routeWeather.departNow', { time: formatTime(departAt) })}`}
            aria-expanded={open}
            aria-controls={pickerId}
            onClick={() => setOpen((o) => !o)}
          >
            <span>{chosen ? formatWeekdayDayTime(departAt) : t('routeWeather.departNow', { time: formatTime(departAt) })}</span>
          </button>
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
      {open ? <DeparturePicker id={pickerId} departAt={departAt} max={max} onPick={onText} onClose={close} /> : null}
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
    () => topicSummary(answer.points.map((p) => p.weather), answer.harbourTides, answer.arrive),
    [answer],
  )
  return (
    <div className="route-passage-overview">
      <RatingBadge rating={answer.rating} sailIndex={answer.sailIndex} />
      {alerts}
      <TopicTiles summary={summary} topic={topic} onTopic={onTopic} enabled={enabled} label={t('routeWeather.extremes')} />
    </div>
  )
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
  hovered,
  onHover,
}: {
  answer: RouteWeatherAnswer
  topic: Topic
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const rows = useMemo(() => {
    const row = (i: number) => {
      const s = answer.timeline[i]
      return s && { ts: s.ts, along: s.along, course: s.phase === 'after' ? null : s.direction, weather: s.weather }
    }
    return markerSamples(answer).map((i) => ({ i, row: row(i)!, next: row(i + 1) }))
  }, [answer])
  return <TopicTable rows={rows} topic={topic} label={t('routeWeather.tableTitle')} hovered={hovered} onHover={onHover} />
}
