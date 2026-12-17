import { useState } from 'react'
import { realPointer } from '../charts/pointer.ts'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDay, formatTime } from '../format/time.ts'
import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Directed } from './Directed.tsx'
import { currentFrom } from './pointOfSail.ts'
import type { WeatherRow } from './rows.ts'

/**
 * A track's recorded weather as a table (route weather in 0.16, tracks since 0.17, tracks only since routes got their
 * `TopicTable` in 0.18; owner's wishes: airy, no sideways scrolling at 360 px): one row per `shown` row under a
 * heading row per day; Time (the distance from the start small under it) / sky (the temperature small under it) /
 * Wind (gusts small under it) / Waves / Current / Rain (mm), waves and current only when a row has them. Whole knots.
 */
export function WeatherTable({
  rows,
  shown,
  label,
  hovered,
  onHover,
}: {
  rows: WeatherRow[]
  /** Indexes into `rows` to show, in this order (newest first); default all. */
  shown?: number[]
  label: string
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const waves = rows.some((r) => r.weather?.waveHeight != null)
  const current = rows.some((r) => r.weather?.currentDrift != null)
  // older recordings have no rain: no empty column then
  const rained = rows.some((r) => r.weather?.rain != null)
  const columns = 3 + (rained ? 1 : 0) + (waves ? 1 : 0) + (current ? 1 : 0)
  const [real] = useState(realPointer)
  let day = ''
  let n = 0 // rows so far: every second one striped, whatever day headings come between
  return (
    <div
      className="weather-track route-weather-table"
      // only a real pointer's moves count, not the page scrolling under a resting one (`realPointer`); a finger lifting
      // is no leaving
      onPointerMove={(e) => (e.pointerType === 'touch' ? undefined : real.saw())}
      onPointerLeave={(e) => (e.pointerType !== 'touch' && real.left() ? onHover(null) : undefined)}
    >
      <table aria-label={label}>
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
            {rained ? (
              <th scope="col" className="num" title={t('weather.rainAmount')}>
                {t('weather.rain')}
                <small>mm</small>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {(shown ?? rows.map((_, i) => i)).flatMap((i) => {
            const r = rows[i]!
            const out = []
            const thisDay = formatDay(r.ts)
            if (thisDay !== day) {
              day = thisDay
              out.push(
                <tr key={`day-${thisDay}`} className="route-weather-day">
                  <th scope="rowgroup" colSpan={columns}>
                    {thisDay}
                  </th>
                </tr>,
              )
            }
            out.push(
              <tr
                key={r.key}
                className={[hovered === i && 'hovered', n++ % 2 === 1 && 'stripe'].filter(Boolean).join(' ') || undefined}
                onPointerMove={(e) => (e.pointerType !== 'touch' && hovered !== i ? onHover(i) : undefined)}
                onClick={() => onHover(hovered === i ? null : i)}
              >
                <td>
                  {formatTime(r.ts)}
                  {r.along !== null ? <small className="route-weather-sub">{format('distance', r.along)}</small> : null}
                </td>
                <RowCells row={r} rain={rained} waves={waves} current={current} />
              </tr>,
            )
            return out
          })}
        </tbody>
      </table>
    </div>
  )
}

function RowCells({ row, rain, waves, current }: { row: WeatherRow; rain: boolean; waves: boolean; current: boolean }) {
  const w = row.weather
  if (!w)
    return (
      <td colSpan={2 + (rain ? 1 : 0) + (waves ? 1 : 0) + (current ? 1 : 0)} className="muted">
        –
      </td>
    )
  const sky = join(w.description, w.temperature !== null && format('temperature', w.temperature))
  return (
    <>
      <td className="route-weather-sky" title={sky}>
        <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={sky} />
        {/* the temperature small under the sky like gusts under the wind: no column of its own, so the table keeps
            six columns at 360 px; the icon's label says it in full */}
        {w.temperature !== null ? (
          <small className="route-weather-sub" aria-hidden="true">
            {measure('temperature', w.temperature, 0).value}°
          </small>
        ) : null}
      </td>
      <td className="num">
        <Directed from={w.windDirection} words={w.windDirection !== null ? `${t('weather.from')} ${format('bearing', w.windDirection)}` : null}>
          {measure('windSpeed', w.windSpeed, 0).value}
        </Directed>
        {w.windGust !== null ? (
          <small className="route-weather-sub">
            {t('routeWeather.gustsValue', { speed: measure('windSpeed', w.windGust, 0).value })}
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
            // the current's set is where it flows to; the arrow takes where it comes from
            <Directed
              from={currentFrom(w.currentSet)}
              words={w.currentSet !== null ? `${t('weather.currentTo')} ${format('bearing', w.currentSet)}` : null}
            >
              {measure('speed', w.currentDrift).value}
            </Directed>
          ) : null}
        </td>
      ) : null}
      {rain ? <td className="num">{w.rain === null ? null : measure('precipitation', w.rain).value}</td> : null}
    </>
  )
}

const join = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(', ') || undefined
