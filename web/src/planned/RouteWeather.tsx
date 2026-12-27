import { useCallback, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { PlannedRoute, RouteEnd, RouteWeather as RouteWeatherAnswer, RouteWater, UserBoat } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { isOwner } from '../app/boats.ts'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatDay, formatTime, formatWeekdayDayTime, formatWeekdayTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useDebounced } from '../tracks/TracksPage.tsx'
import type { PassageMap } from '../weather/passage.ts'
import { PassageLoading } from '../weather/PassageLoading.tsx'
import { PassageDetails, PassageOverview, usePassageView, type PassageLine } from '../weather/PassageView.tsx'
import { closedOnTheWay } from './closed.ts'
import { PaceFacts } from './PaceFacts.tsx'
import { BestDepartures } from './BestDepartures.tsx'
import { DeparturePicker } from './DeparturePicker.tsx'
import { useNowMinute } from './now.ts'
import { passageQuery, type PassageChoice } from './passageChoice.ts'
import { useRouteWeather } from './queries.ts'
import type { RouteWeatherChoice } from './routeWeather.ts'
import { WaterCard } from './WaterCard.tsx'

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
export function RouteWeather({
  boat,
  route,
  onMap,
  passage,
  water,
  onShowWay,
  startOpen = false,
}: {
  boat: UserBoat
  route: PlannedRoute
  onMap: (m: RouteWeatherMap) => void
  /** Direction and departure, kept by the page (`usePassageChoice`). */
  passage: PassageChoice
  /** The water along the way for them (0.36.0); undefined: not known (yet). */
  water: RouteWater | undefined
  /** Opens a place in "On the way" and on the map. */
  onShowWay: (id: string) => void
  /** Opened with "Plan departure": the best departures unfolded. */
  startOpen?: boolean
}) {
  const { reverse, setReverse, departText, setDepartText } = passage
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
  const set = passageQuery(boat, passage)
  const choice: RouteWeatherChoice = dragging ? { ...set, depart: dragDepart } : set
  // a string, so the same choice is the same value (an object would be new on every render); while dragging the
  // departure under the pointer is asked for once it rests for the same moment (owner's wish: the curves fill in)
  const asked = useDebounced(JSON.stringify(choice), 300)
  const query = useRouteWeather(boat.id, route.id, JSON.parse(asked) as RouteWeatherChoice)
  const data = query.data
  const controls = useRef<HTMLDivElement>(null)
  const path = useMemo<PassageLine>(
    () => ({ line: route.geometry.coordinates, length: route.distance, reverse: data?.reverse ?? false }),
    [route, data?.reverse],
  )
  const view = usePassageView({ data, path, onMap, pinned: controls })
  const { setHovered } = view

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

  const depart = (iso: string) => setDepartText(Date.parse(iso) <= Date.now() ? '' : toLocalInput(new Date(iso)))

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
          <WaterCard water={water} route={route} draft={boat.details.draft} reverse={reverse} departAt={previewAt} onChoose={depart} onShow={onShowWay} />
          {/* every departure hour and the best windows (2026-12-19): a tap sets the departure, as the stepper would */}
          <BestDepartures
            boatId={boat.id}
            routeId={route.id}
            reverse={reverse}
            speed={choice.speed}
            departAt={previewAt}
            startOpen={startOpen}
            water={water}
            onChoose={depart}
          />
          <Passage
            answer={data}
            from={from}
            to={to}
            reverse={reverse}
            onSwap={() => setReverse((r) => !r)}
            swapLabel={t('routeWeather.directionSwap', { direction: directionLabel(reverse), other: directionLabel(!reverse) })}
            boat={boat}
            view={view}
            opening={route.onTheWay?.bridges.some((b) => b.opens) ?? false}
          />
          <PassageDetails
            answer={data}
            view={view}
            from={shortEndName(from)}
            to={shortEndName(to)}
            pan={{ shiftSeconds, onPan, holdScale: dragging || pending }}
          />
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
  view,
  opening,
}: {
  answer: RouteWeatherAnswer
  from: RouteEnd
  to: RouteEnd
  reverse: boolean
  onSwap: () => void
  swapLabel: string
  boat: UserBoat
  view: ReturnType<typeof usePassageView>
  /** There are bridges that open on the way. */
  opening: boolean
}) {
  const closed = answer.pace.stops.find((s) => s.closed)?.closed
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
            <strong className="route-passage-when">{closed ? null : t('routeWeather.arrives', { when: formatWeekdayTime(answer.arrive) })}</strong>
          </li>
        </ol>
        <button type="button" className="route-swap" onClick={onSwap} aria-label={swapLabel} title={swapLabel}>
          <Icon name="swap" size={18} />
        </button>
      </div>
      <p className="route-passage-facts muted">
        {closed
          ? formatDistance(answer.distance)
          : t('routeWeather.summary', {
              distance: formatDistance(answer.distance),
              duration: formatDuration((Date.parse(answer.arrive) - Date.parse(answer.depart)) / 1000),
            })}
        {' · '}
        <PlanningSpeed boat={boat} />
      </p>
      {closed ? <p className="route-closed">{closedOnTheWay(closed, new Date(answer.depart))}</p> : null}
      <PaceFacts pace={answer.pace} opening={opening} />
      {/* under a hairline: the level, the alerts, the tiles */}
      <PassageOverview answer={answer} view={view} />
    </div>
  )
}
