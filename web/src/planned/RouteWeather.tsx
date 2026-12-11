import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { MultiLineString, PlannedRoute, Position, RouteEnd, RouteWeather as RouteWeatherAnswer, RouteWeatherPoint, UserBoat } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { shortEndName } from '../dashboard/values.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { formatDay, formatTime, formatWeekdayTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatSpeed, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { isOwner } from '../app/boats.ts'
import { Directed } from '../tracks/WeatherList.tsx'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useRouteWeather } from './queries.ts'
import { RouteWeatherCharts } from './RouteWeatherCharts.tsx'
import { expectedAt, forecastStopsAt, isMarked, markedStretches, passageExtremes, tableRows, type RouteWeatherChoice } from './routeWeather.ts'

export interface RouteWeatherMap {
  marks: MultiLineString | null
  expected: { position: Position; direction: number | null } | null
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
  // a table row (points) or a moment on the charts (timeline): the outlined boat on the map
  const [hovered, setHovered] = useState<{
    on: 'point' | 'sample'
    i: number
  } | null>(null)

  const marks = useMemo(() => (data ? markedStretches(data, route.geometry.coordinates, route.distance) : null), [data, route])
  const sample = data && hovered?.on === 'sample' ? data.timeline[hovered.i] : undefined
  const expected =
    !data || !hovered
      ? null
      : sample
        ? { position: sample.position, direction: sample.direction }
        : hovered.on === 'point'
          ? expectedAt(data.points, hovered.i)
          : null
  useEffect(() => onMap({ marks, expected }), [marks, expected?.position.latitude, expected?.position.longitude]) // eslint-disable-line react-hooks/exhaustive-deps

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
          <Passage answer={data} from={from} to={to} reverse={reverse} boat={boat} />
          {forecastStopsAt(data.points) ? (
            <p className="route-weather-beyond muted">
              {t('routeWeather.beyond', {
                when: formatWeekdayTime(forecastStopsAt(data.points)!),
              })}
            </p>
          ) : null}
          <RouteWeatherCharts
            answer={data}
            hovered={hovered?.on === 'sample' ? hovered.i : null}
            onHover={(i) => setHovered(i === null ? null : { on: 'sample', i })}
          />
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
        <p className="muted">{query.error instanceof ApiError && query.error.status === 429 ? t('pick.tooMany') : t('weather.unavailable')}</p>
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
function Passage({ answer, from, to, reverse, boat }: { answer: RouteWeatherAnswer; from: RouteEnd; to: RouteEnd; reverse: boolean; boat: UserBoat }) {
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
      <Extremes answer={answer} />
    </div>
  )
}

/**
 * The passage at a glance (owner's wish), as tiles like the weather card's: wind lowest to highest (the lowest says
 * whether it is a motor), the strongest gust (amber from the boat's gust threshold, like the marked hours) and the
 * highest waves, as the boat passes each point. Whole kn like the table.
 */
function Extremes({ answer }: { answer: RouteWeatherAnswer }) {
  const x = passageExtremes(answer.points)
  if (!x || (x.windMax === null && x.gustMax === null && x.waveMax === null)) return null
  const wind = (v: number) => measure('windSpeed', v, 0).value
  const strong = x.gustMax !== null && x.gustMax >= answer.settings.gustKn * (1852 / 3600)
  return (
    <dl className="weather-tiles route-passage-extremes" aria-label={t('routeWeather.extremes')}>
      {x.windMin !== null && x.windMax !== null ? (
        <div className="weather-tile">
          <dt>{t('weather.wind')}</dt>
          <dd className="weather-tile-value">
            {wind(x.windMin) === wind(x.windMax)
              ? format('windSpeed', x.windMax, 0)
              : t('routeWeather.windRange', { min: wind(x.windMin), max: wind(x.windMax), unit: unitOf('windSpeed') })}
          </dd>
        </div>
      ) : null}
      {x.gustMax !== null ? (
        <div className={strong ? 'weather-tile weather-tile-warned' : 'weather-tile'}>
          <dt>{t('routeWeather.maxGusts')}</dt>
          <dd className="weather-tile-value">
            {format('windSpeed', x.gustMax, 0)}
            {strong ? <span className="visually-hidden">, {t('routeWeather.gustsWarn')}</span> : null}
          </dd>
        </div>
      ) : null}
      {x.waveMax !== null ? (
        <div className="weather-tile">
          <dt>{t('routeWeather.maxWaves')}</dt>
          <dd className="weather-tile-value">{format('waveHeight', x.waveMax)}</dd>
        </div>
      ) : null}
    </dl>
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
 * One row per forecast hour (`tableRows`) under a heading per day: when the boat passes (how far from departure
 * small under it), the sky, wind (gusts small under it), waves next to the current, the chance of rain last (owner's
 * choices: airy, five value columns, so a phone needs no sideways scrolling). Whole knots and miles (a model's
 * forecast, no false precision); a marked hour's row is tinted with a bar like a warned step of the dashboard's forecast (owner's wish), the
 * reason for screen readers.
 */
export function RouteWeatherTable({ answer, hovered, onHover }: { answer: RouteWeatherAnswer; hovered: number | null; onHover: (i: number | null) => void }) {
  const points = answer.points
  const waves = points.some((p) => p.weather?.waveHeight != null)
  const current = points.some((p) => p.weather?.currentDrift != null)
  const columns = 4 + (waves ? 1 : 0) + (current ? 1 : 0)
  let day = ''
  let n = 0 // hour rows so far: every second one striped, whatever day headings come between
  return (
    <div className="weather-track route-weather-table" onMouseLeave={() => onHover(null)}>
      <table aria-label={t('routeWeather.tableTitle')}>
        <thead>
          <tr>
            <th scope="col" className="route-col-time">
              {t('weather.time')}
            </th>
            <th scope="col" className="route-col-sky">
              <span className="visually-hidden">{t('weather.sky')}</span>
            </th>
            <th scope="col" className="num route-col-wind">
              {t('weather.wind')}
              <small>{unitOf('windSpeed')}</small>
            </th>
            {waves ? (
              <th scope="col" className="num">
                {t('weather.waves')}
                <small>{measure('waveHeight', 1).unit}</small>
              </th>
            ) : null}
            {current ? (
              <th scope="col" className="num" title={t('weather.currentHint')}>
                {t('weather.current')}
                <small>{unitOf('speed')}</small>
              </th>
            ) : null}
            <th scope="col" className="num">
              {t('routeWeather.rainChance')}
              <small>%</small>
            </th>
          </tr>
        </thead>
        <tbody>
          {tableRows(points).flatMap((i) => {
            const p = points[i]!
            const rows = []
            const thisDay = formatDay(p.ts)
            if (thisDay !== day) {
              day = thisDay
              rows.push(
                <tr key={`day-${thisDay}`} className="route-weather-day">
                  <th scope="rowgroup" colSpan={columns}>
                    {thisDay}
                  </th>
                </tr>,
              )
            }
            rows.push(
              <tr
                key={p.along}
                className={[hovered === i && 'hovered', n++ % 2 === 1 && 'stripe', isMarked(p.flags) && 'warned'].filter(Boolean).join(' ') || undefined}
                onMouseEnter={() => onHover(i)}
                onClick={() => onHover(hovered === i ? null : i)}
              >
                <td>
                  {formatTime(p.ts)}
                  <small className="route-weather-sub">{format('distance', p.along, 0)}</small>
                </td>
                <PointCells point={p} waves={waves} current={current} />
              </tr>,
            )
            return rows
          })}
        </tbody>
      </table>
    </div>
  )
}

/** A marked value: in its row tinted like a warned step of the forecast, plain text (not bold, owner's wish); the reason for screen readers. */
function Warn({ on, why, children }: { on: boolean; why: string; children: ReactNode }) {
  if (!on) return <>{children}</>
  return (
    <span className="route-weather-warn">
      {children}
      <span className="visually-hidden"> ({why})</span>
    </span>
  )
}

function PointCells({ point, waves, current }: { point: RouteWeatherPoint; waves: boolean; current: boolean }) {
  const w = point.weather
  const f = point.flags
  if (!w)
    return (
      <td colSpan={3 + (waves ? 1 : 0) + (current ? 1 : 0)} className="muted">
        –
      </td>
    )
  const sky = join(w.description, w.temperature !== null && format('temperature', w.temperature))
  return (
    <>
      <td className="route-weather-sky" title={sky}>
        <Warn on={f.thunder} why={t('routeWeather.thunder')}>
          <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={sky} />
        </Warn>
      </td>
      <td className="num">
        <Directed from={w.windDirection} words={w.windDirection !== null ? `${t('weather.from')} ${format('bearing', w.windDirection)}` : null}>
          {measure('windSpeed', w.windSpeed, 0).value}
        </Directed>
        {w.windGust !== null ? (
          <small className="route-weather-sub">
            <Warn on={f.gusts} why={t('routeWeather.gustsWarn')}>
              {t('routeWeather.gustsValue', { speed: measure('windSpeed', w.windGust, 0).value })}
            </Warn>
          </small>
        ) : null}
      </td>
      {waves ? (
        <td className="num">
          {w.waveHeight !== null ? (
            <Directed from={w.waveDirection} words={w.waveDirection !== null ? `${t('weather.from')} ${format('bearing', w.waveDirection)}` : null}>
              {measure('waveHeight', w.waveHeight).value}
            </Directed>
          ) : null}
        </td>
      ) : null}
      {current ? (
        <td className="num" title={t('weather.currentHint')}>
          {w.currentDrift !== null ? (
            <Warn on={f.againstCurrent} why={t('routeWeather.againstCurrent')}>
              {/* the current's set is where it flows to; the arrow takes where it comes from */}
              <Directed
                from={w.currentSet === null ? null : w.currentSet + Math.PI}
                words={w.currentSet !== null ? `${t('weather.currentTo')} ${format('bearing', w.currentSet)}` : null}
              >
                {measure('speed', w.currentDrift).value}
              </Directed>
            </Warn>
          ) : null}
        </td>
      ) : null}
      <td className="num">{w.precipitation !== null ? measure('percent', w.precipitation).value : null}</td>
    </>
  )
}

const join = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(', ') || undefined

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
