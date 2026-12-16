import type { ReactNode } from 'react'
import type { RouteWeatherFlags, RouteWeatherValues } from '../api/schema.gen.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDay, formatTime } from '../format/time.ts'
import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Directed } from '../tracks/WeatherList.tsx'
import { pointOfSail } from './pointOfSail.ts'
import type { Topic } from './topics.ts'

/** A row: where the boat is when (along the passage), the way it sails there and the forecast. */
export interface TopicRow {
  ts: string
  /** m from the departure */
  along: number
  /** rad: where the boat goes; null after arrival */
  course: number | null
  weather: RouteWeatherValues | null
  flags: RouteWeatherFlags
}

/** The current within this many degrees of the bow or the stern runs against or with the boat (0.18, owner's decision). */
export const CURRENT_AHEAD_DEG = 60

/**
 * The angle of something coming from `from` (rad) to the course, "52° STBD" (0.18: PT / STBD, owner's wish); null
 * where either is missing. Dead ahead or astern: no side.
 */
export function angleText(from: number | null, course: number | null): string | null {
  const p = pointOfSail(from, course)
  if (!p) return null
  return p.side ? t('topic.angle', { angle: Math.round(p.angle), side: t(p.side === 'port' ? 'topic.pt' : 'topic.stbd') }) : `${Math.round(p.angle)}°`
}

/**
 * Whether the current runs against the boat (comes from within CURRENT_AHEAD_DEG of the bow) or with it (of the
 * stern); null across or unknown. `set` is where it flows to.
 */
export function currentRuns(set: number | null, course: number | null): 'against' | 'with' | null {
  const p = pointOfSail(set === null ? null : set + Math.PI, course)
  if (!p) return null
  return p.angle <= CURRENT_AHEAD_DEG ? 'against' : p.angle >= 180 - CURRENT_AHEAD_DEG ? 'with' : null
}

interface Column {
  key: string
  head: ReactNode
  /** The header's unit, small under it. */
  unit?: string
  title?: string
  cell: (w: RouteWeatherValues, row: TopicRow, next: TopicRow | undefined) => ReactNode
  /** The sky icon column: narrow, no unit. */
  sky?: boolean
}

const sub = (text: string | null) => (text ? <small className="route-weather-sub">{text}</small> : null)
const fromWords = (dir: number | null) => (dir === null ? null : `${t('weather.from')} ${format('bearing', dir)}`)

const SKY: Column = {
  key: 'sky',
  head: <span className="visually-hidden">{t('weather.sky')}</span>,
  sky: true,
  cell: (w) => <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={w.description ?? ''} />,
}

function columnsOf(topic: Topic): Column[] {
  switch (topic) {
    case 'wind':
      return [
        SKY,
        {
          key: 'wind',
          head: t('weather.wind'),
          unit: unitOf('windSpeed'),
          cell: (w, r) => (
            <>
              <Directed from={w.windDirection} words={fromWords(w.windDirection)}>
                {measure('windSpeed', w.windSpeed, 0).value}
              </Directed>
              {sub(w.windGust === null ? null : t('routeWeather.gustsValue', { speed: measure('windSpeed', w.windGust, 0).value }))}
              {r.flags.gusts ? <span className="visually-hidden"> ({t('routeWeather.gustsWarn')})</span> : null}
            </>
          ),
        },
        { key: 'angle', head: t('topic.angleHead'), cell: (w, r) => angleText(w.windDirection, r.course) },
      ]
    case 'waves':
      return [
        {
          key: 'height',
          head: t('topic.height'),
          unit: measure('waveHeight', 1).unit,
          cell: (w) =>
            w.waveHeight === null ? null : (
              <Directed from={w.waveDirection} words={fromWords(w.waveDirection)}>
                {measure('waveHeight', w.waveHeight).value}
              </Directed>
            ),
        },
        { key: 'period', head: t('topic.period'), unit: 's', cell: (w) => measure('period', w.wavePeakPeriod ?? w.wavePeriod).value },
        { key: 'angle', head: t('topic.angleHead'), cell: (w, r) => angleText(w.waveDirection, r.course) },
      ]
    case 'current':
      return [
        {
          key: 'speed',
          head: t('weather.current'),
          unit: unitOf('speed'),
          title: t('weather.currentHint'),
          cell: (w) =>
            w.currentDrift === null ? null : (
              // the set is where it flows to; the arrow takes where it comes from
              <Directed
                from={w.currentSet === null ? null : w.currentSet + Math.PI}
                words={w.currentSet === null ? null : `${t('weather.currentTo')} ${format('bearing', w.currentSet)}`}
              >
                {measure('speed', w.currentDrift).value}
              </Directed>
            ),
        },
        {
          key: 'angle',
          head: t('topic.angleHead'),
          cell: (w, r) => {
            const runs = currentRuns(w.currentSet, r.course)
            return (
              <>
                {angleText(w.currentSet === null ? null : w.currentSet + Math.PI, r.course)}
                {sub(runs && t(`topic.current.${runs}`))}
                {r.flags.againstCurrent ? <span className="visually-hidden"> ({t('routeWeather.againstCurrent')})</span> : null}
              </>
            )
          },
        },
      ]
    case 'rain':
      return [
        SKY,
        { key: 'chance', head: t('topic.rainChance'), unit: '%', cell: (w) => measure('percent', w.precipitation).value },
        { key: 'amount', head: t('topic.rainAmount'), unit: 'mm', cell: (w) => (w.rain1h === null ? null : measure('precipitation', w.rain1h).value) },
      ]
    case 'temperature':
      return [
        SKY,
        { key: 'air', head: t('topic.air'), unit: unitOf('temperature'), cell: (w) => measure('temperature', w.temperature, 0).value },
        { key: 'feels', head: t('weather.feelsLike'), unit: unitOf('temperature'), cell: (w) => measure('temperature', w.feelsLike, 0).value },
      ]
    case 'tide':
      return [
        { key: 'level', head: t('topic.seaLevel'), unit: measure('waveHeight', 1).unit, title: t('weather.currentHint'), cell: (w) => measure('waveHeight', w.seaLevel, 2).value },
        {
          key: 'trend',
          head: t('weather.tide'),
          cell: (w, _r, next) => {
            const n = next?.weather?.seaLevel
            if (w.seaLevel === null || n == null || Math.abs(n - w.seaLevel) < 0.02) return null
            return t(n > w.seaLevel ? 'weather.tide.rising' : 'weather.tide.falling')
          },
        },
      ]
  }
}

/**
 * The passage at its marker places as a table (release 0.18, owner's decisions; before: a row per forecast hour, up to
 * 50): Time (the distance small under it), then the chosen topic's columns, in the user's units. A marked row (gusts,
 * thunder, wind against tide) is tinted; pointing at or tapping a row shows its moment on the charts and the map.
 * `next` (the sample after a row, for the tide's way) comes with the rows.
 */
export function TopicTable({
  rows,
  topic,
  label,
  hovered,
  onHover,
}: {
  /** The rows with their timeline index, and the sample after each. */
  rows: Array<{ i: number; row: TopicRow; next: TopicRow | undefined }>
  topic: Topic
  label: string
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const columns = columnsOf(topic)
  let day = ''
  let n = 0
  return (
    <div className="weather-track route-weather-table topic-table" onMouseLeave={() => onHover(null)}>
      <table aria-label={label}>
        <thead>
          <tr>
            <th scope="col" className="route-col-time">
              {t('weather.time')}
            </th>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.sky ? 'route-col-sky' : 'num'} title={c.title}>
                {c.head}
                {c.unit ? <small>{c.unit}</small> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.flatMap(({ i, row, next }) => {
            const out = []
            const thisDay = formatDay(row.ts)
            if (thisDay !== day) {
              day = thisDay
              out.push(
                <tr key={`day-${thisDay}`} className="route-weather-day">
                  <th scope="rowgroup" colSpan={columns.length + 1}>
                    {thisDay}
                  </th>
                </tr>,
              )
            }
            const marked = row.flags.gusts || row.flags.thunder || row.flags.againstCurrent
            out.push(
              <tr
                key={row.ts}
                className={[hovered === i && 'hovered', n++ % 2 === 1 && 'stripe', marked && 'warned'].filter(Boolean).join(' ') || undefined}
                onMouseEnter={() => onHover(i)}
                // a tap shows it (phones have no hover); no toggle, as the pointer's hover has already chosen it
                onClick={() => onHover(i)}
              >
                <td>
                  {formatTime(row.ts)}
                  <small className="route-weather-sub">{format('distance', row.along, 0)}</small>
                  {row.flags.thunder ? <span className="visually-hidden"> ({t('routeWeather.thunder')})</span> : null}
                </td>
                {row.weather ? (
                  columns.map((c) => (
                    <td key={c.key} className={c.sky ? 'route-weather-sky' : 'num'}>
                      {c.cell(row.weather!, row, next)}
                    </td>
                  ))
                ) : (
                  <td colSpan={columns.length} className="muted">
                    –
                  </td>
                )}
              </tr>,
            )
            return out
          })}
        </tbody>
      </table>
    </div>
  )
}
