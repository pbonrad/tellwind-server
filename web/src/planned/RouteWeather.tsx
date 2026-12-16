import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { MultiLineString, PlannedRoute, RouteEnd, RouteWeather as RouteWeatherAnswer, UserBoat } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { shortEndName } from '../dashboard/values.ts'
import type { ExpectedBoat } from '../map/BoatMap.tsx'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { formatDay, formatTime, formatWeekdayTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { isOwner } from '../app/boats.ts'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useRouteWeather } from './queries.ts'
import { RouteWeatherCharts } from './RouteWeatherCharts.tsx'
import { routeRows } from '../weather/rows.ts'
import { pointOfSail } from '../weather/pointOfSail.ts'
import { RatingBadge, TopicTiles } from '../weather/WeatherOverview.tsx'
import { TopicTabs } from '../weather/TopicTabs.tsx'
import { TOPICS, topicHasData, topicOfWarning, topicSummary, type Topic } from '../weather/topics.ts'
import { AlertsList } from '../weather/AlertsList.tsx'
import { WeatherTable } from '../weather/WeatherTable.tsx'
import { forecastStopsAt, positionAlong, isMarked, markedStretches, nearestSample, tableRows, type RouteWeatherChoice } from './routeWeather.ts'

export interface RouteWeatherMap {
  marks: MultiLineString | null
  expected: ExpectedBoat | null
}

/**
 * The weather along a planned route (release 0.16, owner's decisions): a direction, a departure (now, or within
 * the forecast) and the boat's planning speed (owner's decision: set by the owner in Settings only; shown here as
 * text, the owner gets a link to change it), then when the boat passes each point and the forecast there. Marked stretches and the
 * expected position go to the page's map through `onMap`. Owner and crew only; not for navigation.
 */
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
  // a table row (points) or a moment on the charts (timeline): the outlined boat on the map
  const [hovered, setHovered] = useState<{
    on: 'point' | 'sample'
    i: number
  } | null>(null)

  const marks = useMemo(() => (data ? markedStretches(data, route.geometry.coordinates, route.distance) : null), [data, route])
  // on the route's own line, with the wind there (Windy-like: an arrow and its speed)
  const at = !data || !hovered ? undefined : hovered.on === 'sample' ? data.timeline[hovered.i] : data.points[hovered.i]
  const boatAt = data && at ? positionAlong(data.reverse, route.geometry.coordinates, route.distance, at.along) : null
  // the wind angle like the chart's: to the sample's course, before departure and under way, not after arrival
  const after = hovered?.on === 'sample' && data?.timeline[hovered.i]?.phase === 'after'
  const expected: ExpectedBoat | null =
    boatAt && at
      ? {
          ...boatAt,
          wind:
            at.weather?.windDirection != null && at.weather.windSpeed != null
              ? { from: at.weather.windDirection, speed: at.weather.windSpeed, angle: after ? null : pointOfSail(at.weather.windDirection, at.direction) }
              : null,
        }
      : null
  useEffect(() => onMap({ marks, expected }), [marks, expected?.position.latitude, expected?.position.longitude, expected?.wind?.from, expected?.wind?.speed]) // eslint-disable-line react-hooks/exhaustive-deps

  const [from, to] = reverse ? [route.end, route.start] : [route.start, route.end]
  // −1 h / +1 h (owner's wish: leaving earlier or later is the question; the date field is fiddly on phones):
  // never before now (back to "now" instead), never past the forecast's end
  const departAt = departText ? (fromLocalInput(departText) ?? now.toISOString()) : now.toISOString()
  const shift = (hours: number) => {
    const next = Date.parse(departAt) + hours * 3_600_000
    setDepartText(next <= Date.now() ? '' : toLocalInput(new Date(next)))
  }
  const laterOk = !data || Date.parse(departAt) + 3_600_000 <= Date.parse(data.forecastEnd)
  const directions = [
    {
      reverse: false,
      label: `${shortEndName(route.start)} → ${shortEndName(route.end)}`,
    },
    {
      reverse: true,
      label: `${shortEndName(route.end)} → ${shortEndName(route.start)}`,
    },
  ]

  return (
    <section className="route-weather" aria-label={t('routeWeather.title')}>
      <div className="route-weather-controls">
        <div className="segmented" role="group" aria-label={t('routeWeather.direction')}>
          {directions.map((d) => (
            <button key={String(d.reverse)} type="button" aria-pressed={reverse === d.reverse} onClick={() => setReverse(d.reverse)}>
              {d.label}
            </button>
          ))}
        </div>
        <Departure departAt={departAt} chosen={departText !== ''} laterOk={laterOk} max={data?.forecastEnd} onText={setDepartText} onShift={shift} />
      </div>
      {data ? (
        <div className={query.isPlaceholderData ? 'route-weather-body updating' : 'route-weather-body'} aria-busy={query.isFetching}>
          <Passage answer={data} from={from} to={to} reverse={reverse} boat={boat} topic={topic} onTopic={setTopic} />
          {forecastStopsAt(data.points) ? (
            <p className="route-weather-beyond muted">
              {t('routeWeather.beyond', {
                when: formatWeekdayTime(forecastStopsAt(data.points)!),
              })}
            </p>
          ) : null}
          <AlertsList
            warnings={data.rating.warnings}
            onPick={(w) => {
              // its topic, and its moment on the charts and the map (the arrival for darkness, else the peak)
              const k = topicOfWarning(w.kind)
              if (k && enabled(k)) setTopic(k)
              const i = nearestSample(data.timeline, w.kind === 'darkArrival' ? w.to : (w.peakAt ?? w.from))
              setHovered(i === null ? null : { on: 'sample', i })
            }}
          />
          <TopicTabs topic={topic} onTopic={setTopic} enabled={enabled}>
            <RouteWeatherCharts
              answer={data}
              topic={topic}
              hovered={hovered?.on === 'sample' ? hovered.i : null}
              onHover={(i) => setHovered(i === null ? null : { on: 'sample', i })}
            />
            {topic === 'tide' ? <HarbourTides answer={data} from={from} to={to} /> : null}
          </TopicTabs>
          <RouteWeatherTable
            answer={data}
            hovered={hovered?.on === 'point' ? hovered.i : null}
            onHover={(i) => setHovered(i === null ? null : { on: 'point', i })}
          />
          <MarkedLegend answer={data} />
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
      ) : query.isError ? (
        <WeatherUnavailable error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <p className="muted">{t('routeWeather.loading')}</p>
      )}
    </section>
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
      <span className="route-depart-label">{t('routeWeather.depart')}</span>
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
              {chosen ? `${formatDay(departAt)}, ${formatTime(departAt)}` : t('routeWeather.departNow', { time: formatTime(departAt) })}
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
  boat,
  topic,
  onTopic,
}: {
  answer: RouteWeatherAnswer
  from: RouteEnd
  to: RouteEnd
  reverse: boolean
  boat: UserBoat
  topic: Topic
  onTopic: (t: Topic) => void
}) {
  return (
    <div className="route-passage">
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
      <p className="route-passage-facts muted">
        {t('routeWeather.summary', {
          distance: formatDistance(answer.distance),
          duration: formatDuration((Date.parse(answer.arrive) - Date.parse(answer.depart)) / 1000),
        })}
        {' · '}
        <PlanningSpeed boat={boat} />
      </p>
      <Overview answer={answer} topic={topic} onTopic={onTopic} />
    </div>
  )
}

/**
 * The passage at a glance under a hairline (0.18, owner's decisions): how demanding it is, then a tile per topic
 * over the passing times (alerts mark theirs); a tile chooses its topic like the tabs below.
 */
function Overview({ answer, topic, onTopic }: { answer: RouteWeatherAnswer; topic: Topic; onTopic: (t: Topic) => void }) {
  const summary = useMemo(
    () => topicSummary(answer.points.map((p) => p.weather), answer.harbourTides, answer.arrive, answer.rating.warnings),
    [answer],
  )
  return (
    <div className="route-passage-overview">
      <RatingBadge rating={answer.rating} />
      <TopicTiles summary={summary} topic={topic} onTopic={onTopic} label={t('routeWeather.extremes')} />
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
 * One row per forecast hour (`tableRows`) under a heading per day: see `WeatherTable`; the chance of rain, whole
 * miles under the time.
 */
export function RouteWeatherTable({ answer, hovered, onHover }: { answer: RouteWeatherAnswer; hovered: number | null; onHover: (i: number | null) => void }) {
  const rows = useMemo(() => routeRows(answer.points), [answer.points])
  return (
    <WeatherTable
      rows={rows}
      shown={tableRows(answer.points)}
      rain="chance"
      distanceDigits={0}
      label={t('routeWeather.tableTitle')}
      hovered={hovered}
      onHover={onHover}
    />
  )
}

/** What the amber marks mean, only when something is marked. */
function MarkedLegend({ answer }: { answer: RouteWeatherAnswer }) {
  const all = [...answer.points.map((p) => p.flags), ...answer.timeline.filter((s) => s.phase === 'passage').map((s) => s.flags)]
  if (!all.some(isMarked)) return null
  const what = [
    all.some((f) => f.gusts) &&
      t('routeWeather.gustsMarked', {
        speed: format('windSpeed', answer.settings.gustKn * (1852 / 3600), 0),
      }),
    all.some((f) => f.thunder) && t('routeWeather.thunder'),
    all.some((f) => f.againstCurrent) && t('routeWeather.againstCurrent'),
  ].filter(Boolean)
  return (
    <p className="route-weather-legend">
      <span className="route-weather-swatch" aria-hidden="true" />
      {t('routeWeather.marked', { what: what.join(', ') })}
    </p>
  )
}
