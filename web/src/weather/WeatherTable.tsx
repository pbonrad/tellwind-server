import type { ReactNode } from 'react'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDay, formatTime } from '../format/time.ts'
import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Directed } from '../tracks/WeatherList.tsx'
import type { WeatherRow } from './rows.ts'

const marked = (r: WeatherRow) => !!r.flags && (r.flags.gusts || r.flags.thunder || r.flags.againstCurrent)

/**
 * Weather along a way as a table (route weather in 0.16, a track's recorded weather since 0.17; owner's wishes: airy,
 * no sideways scrolling at 360 px): one row per `shown` row under a heading row per day; Time (the distance from the
 * start small under it) / sky (a recording's temperature small under it) / Wind (gusts small under it) / Waves / Current / Rain (a forecast's
 * chance in %, a recording's mm), waves and current only when a row has them. Whole knots; a marked row (routes) is
 * tinted with a bar like a warned forecast step, the reason for screen readers. Rows in the order given.
 */
export function WeatherTable({
  rows,
  shown,
  rain,
  temperature = false,
  distanceDigits,
  label,
  hovered,
  onHover,
}: {
  rows: WeatherRow[]
  /** Indexes into `rows` to show (a route leaves out points within the same forecast hour); default all. */
  shown?: number[]
  rain: 'chance' | 'amount'
  temperature?: boolean
  /** Digits of the distance under the time: whole miles on a route, tracks the usual (0.35 nm, 12.3 nm). */
  distanceDigits?: number
  label: string
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const waves = rows.some((r) => r.weather?.waveHeight != null)
  const current = rows.some((r) => r.weather?.currentDrift != null)
  // older recordings have no rain: no empty column then
  const rained = rows.some((r) => r.weather?.rain != null)
  const columns = 3 + (rained ? 1 : 0) + (waves ? 1 : 0) + (current ? 1 : 0)
  let day = ''
  let n = 0 // rows so far: every second one striped, whatever day headings come between
  return (
    <div className="weather-track route-weather-table" onMouseLeave={() => onHover(null)}>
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
              <th scope="col" className="num" title={rain === 'chance' ? t('forecast.rainChance') : t('weather.rainAmount')}>
                {t('weather.rain')}
                <small>{rain === 'chance' ? '%' : 'mm'}</small>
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
                className={[hovered === i && 'hovered', n++ % 2 === 1 && 'stripe', marked(r) && 'warned'].filter(Boolean).join(' ') || undefined}
                onMouseEnter={() => onHover(i)}
                onClick={() => onHover(hovered === i ? null : i)}
              >
                <td>
                  {formatTime(r.ts)}
                  {r.along !== null ? <small className="route-weather-sub">{format('distance', r.along, distanceDigits)}</small> : null}
                </td>
                <RowCells row={r} rain={rained ? rain : null} temperature={temperature} waves={waves} current={current} />
              </tr>,
            )
            return out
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

function RowCells({
  row,
  rain,
  temperature,
  waves,
  current,
}: {
  row: WeatherRow
  /** null: no rain column */
  rain: 'chance' | 'amount' | null
  temperature: boolean
  waves: boolean
  current: boolean
}) {
  const w = row.weather
  const f = row.flags ?? { gusts: false, thunder: false, againstCurrent: false }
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
        <Warn on={f.thunder} why={t('routeWeather.thunder')}>
          <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={24} label={sky} />
        </Warn>
        {/* a recording's temperature small under the sky like gusts under the wind: no column of its own, so the table keeps
            six columns at 360 px; the icon's label says it in full */}
        {temperature && w.temperature !== null ? (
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
      {rain ? <td className="num">{w.rain === null ? null : rain === 'chance' ? measure('percent', w.rain).value : measure('precipitation', w.rain).value}</td> : null}
    </>
  )
}

const join = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(', ') || undefined
