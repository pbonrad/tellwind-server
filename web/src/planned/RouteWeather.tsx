import { useEffect, useId, useMemo, useState } from 'react'
import type { MultiLineString, PlannedRoute, Position, RouteWeather as RouteWeatherAnswer, RouteWeatherPoint, UserBoat } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { shortEndName } from '../dashboard/values.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatTime, formatWeekdayTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatSpeed, measure, parseSpeed, speedInput, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Directed } from '../tracks/WeatherList.tsx'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { DEFAULT_PLANNING_SPEED } from '../settings/BoatDetailsCard.tsx'
import { useRouteWeather } from './queries.ts'
import { RouteWeatherCharts } from './RouteWeatherCharts.tsx'
import { expectedAt, forecastStopsAt, isMarked, markedStretches, tableRows, type RouteWeatherChoice } from './routeWeather.ts'

/** m/s, as the server takes them. */
const SPEED = { min: 0.5, max: 25 }

export interface RouteWeatherMap {
  marks: MultiLineString | null
  expected: { position: Position; direction: number | null } | null
}

/**
 * The weather along a planned route (release 0.16, owner's decisions): a direction, a departure (now, or within
 * the forecast) and a speed (the boat's planning speed, changeable here for one look; the boat's average under
 * way as a hint), then when the boat passes each point and the forecast there. Marked stretches and the
 * expected position go to the page's map through `onMap`. Owner and crew only; not for navigation.
 */
export function RouteWeather({ boat, route, onMap }: { boat: UserBoat; route: PlannedRoute; onMap: (m: RouteWeatherMap) => void }) {
  const [reverse, setReverse] = useState(false)
  const [departText, setDepartText] = useState('') // '' = now
  const now = useNowMinute()
  const [speedText, setSpeedText] = useState(() => speedInput(boat.planningSpeed ?? DEFAULT_PLANNING_SPEED))
  const typedSpeed = parseSpeed(speedText)
  const speedOk = typeof typedSpeed === 'number' && typedSpeed >= SPEED.min && typedSpeed <= SPEED.max
  const choice: RouteWeatherChoice = {
    reverse,
    depart: (departText && fromLocalInput(departText)) || null,
    speed: speedOk ? typedSpeed : (boat.planningSpeed ?? DEFAULT_PLANNING_SPEED),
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

  const ids = { title: useId(), speedHint: useId() }
  const [from, to] = reverse ? [route.end, route.start] : [route.start, route.end]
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
    <section className="route-weather" aria-labelledby={ids.title}>
      <h2 className="section-label" id={ids.title}>
        {t('routeWeather.title')}
      </h2>
      <div className="route-weather-controls">
        <div className="segmented" role="group" aria-label={t('routeWeather.direction')}>
          {directions.map((d) => (
            <button key={String(d.reverse)} type="button" aria-pressed={reverse === d.reverse} onClick={() => setReverse(d.reverse)}>
              {d.label}
            </button>
          ))}
        </div>
        <div className="route-weather-fields">
          <label className="field">
            <span>{t('routeWeather.depart')}</span>
            <span className="route-weather-depart">
              <input
                type="datetime-local"
                value={departText || toLocalInput(now)}
                min={toLocalInput(new Date())}
                max={data ? toLocalInput(data.forecastEnd) : undefined}
                onChange={(e) => setDepartText(e.target.value)}
              />
              <button type="button" className="button-small" onClick={() => setDepartText('')} disabled={!departText}>
                {t('routeWeather.now')}
              </button>
            </span>
          </label>
          <label className="field route-weather-speed">
            <span>{t('routeWeather.speed', { unit: unitOf('speed') })}</span>
            <input
              value={speedText}
              onChange={(e) => setSpeedText(e.target.value)}
              inputMode="decimal"
              maxLength={5}
              aria-invalid={!speedOk}
              aria-describedby={ids.speedHint}
            />
          </label>
        </div>
        <p className="field-hint" id={ids.speedHint}>
          {!speedOk
            ? t('routeWeather.badSpeed', {
                min: formatSpeed(SPEED.min),
                max: formatSpeed(SPEED.max, 0),
              })
            : boat.averageSpeed !== null
              ? t('routeWeather.average', {
                  speed: formatSpeed(boat.averageSpeed),
                })
              : null}
        </p>
      </div>
      {data ? (
        <div className={query.isPlaceholderData ? 'route-weather-body updating' : 'route-weather-body'} aria-busy={query.isFetching}>
          <p className="route-weather-summary">
            <strong>
              {t('routeWeather.arrives', {
                when: formatWeekdayTime(data.arrive),
              })}
            </strong>
            {' · '}
            {shortEndName(from)} → {shortEndName(to)}
            {' · '}
            {t('routeWeather.summary', {
              distance: formatDistance(data.distance),
              duration: formatDuration((Date.parse(data.arrive) - Date.parse(data.depart)) / 1000),
            })}
          </p>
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

/** The time now, to the minute, for the departure field while it says "now". */
function useNowMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/** One row per forecast hour (`tableRows`): when the boat passes, how far from departure, and the forecast there. */
export function RouteWeatherTable({ answer, hovered, onHover }: { answer: RouteWeatherAnswer; hovered: number | null; onHover: (i: number | null) => void }) {
  const points = answer.points
  const waves = points.some((p) => p.weather?.waveHeight != null)
  const current = points.some((p) => p.weather?.currentDrift != null)
  const departDay = new Date(answer.depart).toDateString()
  return (
    <div className="weather-track route-weather-table" onMouseLeave={() => onHover(null)}>
      <table aria-label={t('routeWeather.tableTitle')}>
        <thead>
          <tr>
            <th scope="col">{t('weather.time')}</th>
            <th scope="col">
              {t('routeWeather.along')}
              <small>{unitOf('distance')}</small>
            </th>
            <th scope="col">
              <span className="visually-hidden">{t('weather.sky')}</span>
            </th>
            <th scope="col">
              {t('weather.wind')}
              <small>{unitOf('windSpeed')}</small>
            </th>
            {waves ? (
              <th scope="col">
                {t('weather.waves')}
                <small>{measure('waveHeight', 1).unit}</small>
              </th>
            ) : null}
            <th scope="col">
              {t('routeWeather.rainChance')}
              <small>%</small>
            </th>
            {current ? (
              <th scope="col" title={t('weather.currentHint')}>
                {t('weather.current')}
                <small>{unitOf('speed')}</small>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {tableRows(points).map((i) => {
            const p = points[i]!
            return (
              <tr
                key={p.along}
                className={hovered === i ? 'hovered' : undefined}
                onMouseEnter={() => onHover(i)}
                onClick={() => onHover(hovered === i ? null : i)}
              >
                <td>{new Date(p.ts).toDateString() === departDay ? formatTime(p.ts) : formatWeekdayTime(p.ts)}</td>
                <td>{measure('distance', p.along, 1).value}</td>
                <PointCells point={p} waves={waves} current={current} />
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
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
  return (
    <>
      <td className={f.thunder ? 'route-weather-warn' : undefined} title={join(w.description, w.temperature !== null && format('temperature', w.temperature))}>
        <WeatherIcon
          icon={w.icon}
          conditionId={w.conditionId}
          size={24}
          label={join(w.description, w.temperature !== null && format('temperature', w.temperature))}
        />
        {f.thunder ? <span className="visually-hidden">{t('routeWeather.thunder')}</span> : null}
      </td>
      <td className={`weather-track-strong weather-track-wind${f.gusts ? ' route-weather-warn' : ''}`}>
        <Directed from={w.windDirection} words={w.windDirection !== null ? `${t('weather.from')} ${format('bearing', w.windDirection)}` : null}>
          {measure('windSpeed', w.windSpeed).value}
        </Directed>
        {w.windGust !== null ? (
          <span className="route-weather-gusts">
            {t('weather.gusts').toLowerCase()} {measure('windSpeed', w.windGust).value}
          </span>
        ) : null}
      </td>
      {waves ? (
        <td>
          {w.waveHeight !== null ? (
            <Directed from={w.waveDirection} words={w.waveDirection !== null ? `${t('weather.from')} ${format('bearing', w.waveDirection)}` : null}>
              {measure('waveHeight', w.waveHeight).value}
            </Directed>
          ) : null}
        </td>
      ) : null}
      <td>{w.precipitation !== null ? measure('percent', w.precipitation).value : null}</td>
      {current ? (
        <td className={f.againstCurrent ? 'route-weather-warn' : undefined} title={t('weather.currentHint')}>
          {w.currentDrift !== null ? (
            // the current's set is where it flows to; the arrow takes where it comes from
            <Directed
              from={w.currentSet === null ? null : w.currentSet + Math.PI}
              words={w.currentSet !== null ? `${t('weather.currentTo')} ${format('bearing', w.currentSet)}` : null}
            >
              {measure('speed', w.currentDrift).value}
            </Directed>
          ) : null}
          {f.againstCurrent ? <span className="visually-hidden">, {t('routeWeather.againstCurrent')}</span> : null}
        </td>
      ) : null}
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
