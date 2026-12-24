import type { ReactNode } from 'react'
import type { TopicWeather } from './rows.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDay, formatTime } from '../format/time.ts'
import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Directed } from './Directed.tsx'
import { angleText, currentFrom } from './pointOfSail.ts'
import { TIDE_STILL } from './badges.ts'
import type { Topic } from './topics.ts'

/** A row: where the boat is when (along the passage), the way it sails there and the forecast. */
export interface TopicRow {
  ts: string
  /** m from the departure */
  along: number
  /** rad: where the boat goes; null after arrival */
  course: number | null
  weather: TopicWeather | null
}

interface Column {
  key: string
  head: ReactNode
  /** The header's unit. */
  unit?: string
  cell: (w: TopicWeather, row: TopicRow, next: TopicRow | undefined) => ReactNode
}

const fromWords = (dir: number | null) => (dir === null ? null : `${t('weather.from')} ${format('bearing', dir)}`)

const SKY: Column = {
  key: 'sky',
  head: t('weather.sky'),
  cell: (w) => <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={w.description ?? ''} />,
}

/** `chance`: whether the rows have a chance of rain (a forecast's; a recording has only the amount, 0.20). */
function columnsOf(topic: Topic, chance = true): Column[] {
  switch (topic) {
    case 'wind':
      return [
        SKY,
        {
          key: 'wind',
          head: t('weather.wind'),
          unit: unitOf('windSpeed'),
          cell: (w) => (
            <>
              <Directed from={w.windDirection} words={fromWords(w.windDirection)}>
                {measure('windSpeed', w.windSpeed, 0).value}
              </Directed>
              {w.windGust === null ? null : ` ${t('routeWeather.gustsValue', { speed: measure('windSpeed', w.windGust, 0).value })}`}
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
          cell: (w) =>
            w.currentDrift === null ? null : (
              // the set is where it flows to; the arrow takes where it comes from
              <Directed
                from={currentFrom(w.currentSet)}
                words={w.currentSet === null ? null : `${t('weather.currentTo')} ${format('bearing', w.currentSet)}`}
              >
                {measure('speed', w.currentDrift).value}
              </Directed>
            ),
        },
        {
          key: 'angle',
          head: t('topic.angleHead'),
          // the angle alone, no "against" / "with" (owner's wish after trying it, 0.18)
          cell: (w, r) => angleText(currentFrom(w.currentSet), r.course),
        },
      ]
    case 'rain':
      return [
        SKY,
        ...(chance ? [{ key: 'chance', head: t('topic.rainChance'), unit: '%', cell: (w: TopicWeather) => measure('percent', w.precipitation).value }] : []),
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
        { key: 'level', head: t('topic.seaLevel'), unit: measure('waveHeight', 1).unit, cell: (w) => measure('waveHeight', w.seaLevel, 2).value },
        {
          key: 'trend',
          head: t('weather.tide'),
          cell: (w, _r, next) => {
            const n = next?.weather?.seaLevel
            if (w.seaLevel === null || n == null || Math.abs(n - w.seaLevel) < TIDE_STILL) return null
            return t(n > w.seaLevel ? 'weather.tide.rising' : 'weather.tide.falling')
          },
        },
      ]
  }
}

/**
 * The passage at its marker places as a table, for screen readers only (owner's decision 2026-12-23: seen, it repeated the
 * chart and the map; the charts on a canvas say no more than their range): the time and distance, then the chosen topic's
 * columns, in the user's units. Activating a row shows its moment on the charts and the map. `next`: the sample after a
 * row, for the tide's way.
 */
export function TopicTable({
  rows,
  topic,
  label,
  onPick,
}: {
  /** The rows with their timeline index, and the sample after each. */
  rows: Array<{ i: number; row: TopicRow; next: TopicRow | undefined }>
  topic: Topic
  label: string
  onPick: (i: number) => void
}) {
  const columns = columnsOf(topic, rows.some((r) => r.row.weather?.precipitation != null))
  let day = ''
  return (
    <div className="visually-hidden topic-table">
      <table aria-label={label}>
        <thead>
          <tr>
            <th scope="col">{t('weather.time')}</th>
            {columns.map((c) => (
              <th key={c.key} scope="col">
                {c.head}
                {c.unit ? ` ${c.unit}` : null}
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
                <tr key={`day-${thisDay}`} className="topic-table-day">
                  <th scope="rowgroup" colSpan={columns.length + 1}>
                    {thisDay}
                  </th>
                </tr>,
              )
            }
            out.push(
              <tr key={row.ts} onClick={() => onPick(i)}>
                <td>
                  {formatTime(row.ts)} {format('distance', row.along, 0)}
                </td>
                {row.weather ? columns.map((c) => <td key={c.key}>{c.cell(row.weather!, row, next)}</td>) : <td colSpan={columns.length}>–</td>}
              </tr>,
            )
            return out
          })}
        </tbody>
      </table>
    </div>
  )
}
