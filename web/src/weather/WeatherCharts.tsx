import { smallStep, TimeChart, type ChartDecoration, type ChartSeries } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { boatLengthUnit, convert, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { bandOf, pointOfSail } from './pointOfSail.ts'

const WIND: ChartSeries[] = [
  { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
  { key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' },
]
const WAVES: ChartSeries[] = [{ key: 'waves', label: t('weather.waves'), colorVar: '--series-1', area: true }]
const ANGLE: ChartSeries[] = [{ key: 'angle', label: t('pointOfSail.title'), colorVar: '--series-1', wrap: true }]
/** The angle's side per point (+1 starboard, −1 port, 0 neither): no series, read by the legend. */
const SIDE = 'angle:side'

/**
 * The wind angle's axis (owner's wish: 0 in the middle, so the side shows): starboard above, port below, −180…180,
 * labelled every 90° (abeam) by size and side ("90 S", "90 P"; dead ahead and astern without one).
 */
export const ANGLE_AXIS = {
  yRange: (): [number, number] => [-180, 180],
  step: () => 90,
  formatY: (v: number) =>
    v === 0 || Math.abs(v) === 180 ? String(Math.abs(v)) : `${Math.abs(v)} ${v > 0 ? t('pointOfSail.starboardShort') : t('pointOfSail.portShort')}`,
}

/** Wave heights as the table shows them: feet when depth is in feet, else metres. */
const waveDisplay = (m: number) => (boatLengthUnit() === 'ft' ? convert.feet(m) : m)

/**
 * Rows of a time (s) and the wind, gusts and waves (SI, null = none) → chart columns in display units; with the wind's
 * direction and the course (rad; null where the boat isn't sailing) also the wind's angle to the course (0.17).
 */
export function weatherChartData(
  rows: Array<{
    ts: string
    windSpeed: number | null
    windGust: number | null
    waveHeight: number | null
    windDirection?: number | null
    course?: number | null
  }>,
): ChartData {
  const sail = rows.map((r) => pointOfSail(r.windDirection, r.course))
  const col = (pick: (r: (typeof rows)[number]) => number | null, conv: (x: number) => number) =>
    rows.map((r) => {
      const v = pick(r)
      return v === null ? null : conv(v)
    })
  return {
    x: rows.map((r) => Date.parse(r.ts) / 1000),
    y: {
      wind: col((r) => r.windSpeed, (x) => toDisplay('windSpeed', x)),
      gusts: col((r) => r.windGust, (x) => toDisplay('windSpeed', x)),
      waves: col((r) => r.waveHeight, waveDisplay),
      angle: sail.map((p) => (p ? (p.side === 'port' ? -p.angle : p.angle) : null)),
      [SIDE]: sail.map((p) => (p ? (p.side === 'starboard' ? 1 : p.side === 'port' ? -1 : 0) : null)),
    },
  }
}

/** Axis times for a window: with the weekday once it spans more than about a day. */
export function weatherFormatX(range: [number, number]) {
  return (s: number) =>
    new Intl.DateTimeFormat(
      formatLocale(),
      range[1] - range[0] > 30 * 3600 ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' },
    ).format(new Date(s * 1000))
}

/**
 * Wind with gusts and, where the sea has them, waves over a way (route weather in 0.16, a track's weather since 0.17):
 * two charts, one axis each, sharing the crosshair; `onHover` gives the index into the data, which the page turns into
 * a boat on the map. `caption` is the line above them (what the pointer is at, or a hint).
 */
export function WeatherCharts({
  data,
  range,
  decorate,
  hovered,
  onHover,
  caption,
  syncKey,
}: {
  data: ChartData
  range: [number, number]
  decorate?: ChartDecoration
  hovered: number | null
  onHover: (i: number | null) => void
  caption: string
  syncKey: string
}) {
  if (data.x.length < 2) return null
  const waves = data.y.waves!.some((v) => v !== null)
  const gusts = data.y.gusts!.some((v) => v !== null)
  const angle = !!data.y.angle?.some((v) => v !== null)
  const formatX = weatherFormatX(range)
  const charts: Array<{
    title: string
    series: ChartSeries[]
    unit: string
    step?: (top: number) => number
    yRange?: (min: number | null, max: number | null) => [number, number]
    formatY?: (v: number) => string
  }> = [
    { title: t('weather.wind'), series: gusts ? WIND : WIND.slice(0, 1), unit: unitOf('windSpeed') },
    ...(waves ? [{ title: t('weather.waves'), series: WAVES, unit: boatLengthUnit(), step: smallStep }] : []),
    ...(angle ? [{ title: t('pointOfSail.title'), series: ANGLE, unit: '°', ...ANGLE_AXIS }] : []),
  ]
  return (
    <div className="route-weather-charts">
      <p className="history-when muted" aria-live="polite">
        {caption}
      </p>
      {charts.map((c) => (
        <figure className="history-chart" key={c.title}>
          <figcaption>
            <span className="history-title">{c.title}</span>
            <ul className="history-legend">
              {c.series.map((s) => {
                const value = hovered === null ? null : (data.y[s.key]?.[hovered] ?? null)
                if (s.key === 'angle') return <AngleLegend key={s.key} angle={value} side={hovered === null ? null : (data.y[SIDE]?.[hovered] ?? null)} />
                return (
                  <li key={s.key}>
                    <span className={s.area ? 'legend-key legend-area' : 'legend-key'} data-color={s.colorVar} />
                    <span className="legend-value">
                      {value === null ? '—' : value.toFixed(1)}
                      {value !== null ? <small> {c.unit}</small> : null}
                    </span>
                    {c.series.length > 1 ? <span className="legend-name">{s.label}</span> : null}
                  </li>
                )
              })}
            </ul>
          </figcaption>
          <TimeChart
            data={data}
            series={c.series}
            range={range}
            syncKey={syncKey}
            onHover={onHover}
            // a wind angle by its size: port and starboard alike
            label={chartLabel(c.title, data.y[c.series[0]!.key]!.map((v) => (v !== null && c.series[0]!.wrap ? Math.abs(v) : v)), c.unit)}
            formatX={formatX}
            {...(decorate ? { decorate } : {})}
            {...(c.step ? { step: c.step } : {})}
            {...(c.yRange ? { yRange: c.yRange } : {})}
            {...(c.formatY ? { formatY: c.formatY } : {})}
          />
        </figure>
      ))}
    </div>
  )
}

/** "52° starboard · upwind" under the pointer, else a dash; the side and band small like units (side +1 / −1 / 0). */
export function AngleLegend({ angle: signed, side }: { angle: number | null; side: number | null }) {
  const angle = signed === null ? null : Math.abs(signed)
  const band = angle === null ? null : bandOf(angle)
  return (
    <li>
      <span className="legend-key" data-color="--series-1" />
      <span className="legend-value">
        {angle === null ? '—' : `${Math.round(angle)}°`}
        {angle !== null ? (
          <small>
            {' '}
            {[side === 1 ? t('pointOfSail.starboard') : side === -1 ? t('pointOfSail.port') : null, band && t(`pointOfSail.${band}`)]
              .filter(Boolean)
              .join(' · ')}
          </small>
        ) : null}
      </span>
    </li>
  )
}

function chartLabel(title: string, values: Array<number | null>, unit: string): string {
  const v = values.filter((x): x is number => x !== null)
  if (!v.length) return title
  return `${title}: ${t('routeWeather.chartRange', { min: Math.min(...v).toFixed(1), max: Math.max(...v).toFixed(1), unit })}`
}
