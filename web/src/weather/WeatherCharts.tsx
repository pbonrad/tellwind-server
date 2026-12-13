import { smallStep, TimeChart, type ChartDecoration, type ChartSeries } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { boatLengthUnit, convert, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { bandOf, pointOfSail, sideOf, splitBySide } from './pointOfSail.ts'

const WIND: ChartSeries[] = [
  { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
  { key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' },
]
const WAVES: ChartSeries[] = [{ key: 'waves', label: t('weather.waves'), colorVar: '--series-1', area: true }]
/**
 * The wind angle as a chart (0.17, owner's choice): its size off the bow, 0 (head to wind) to 180 (dead astern), with
 * lines at the bands' edges (60°, 120°); one line in the port colour, one in the starboard colour (`angleColumns`).
 * `key` holds the signed angle (degrees, starboard positive), read by the legend and the summary.
 */
export const ANGLE_AXIS = {
  yRange: (): [number, number] => [0, 180],
  step: () => 60,
}
export const angleSeries = (key: string): ChartSeries[] => [
  { key: `${key}:port`, label: t('pointOfSail.port'), colorVar: '--port' },
  { key: `${key}:starboard`, label: t('pointOfSail.starboard'), colorVar: '--starboard' },
]
/** The two side lines of a signed angle column, for `angleSeries(key)`. */
export function angleColumns(key: string, signed: Array<number | null>): ChartData['y'] {
  const { port, starboard } = splitBySide(signed)
  return { [key]: signed, [`${key}:port`]: port, [`${key}:starboard`]: starboard }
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
      ...angleColumns(
        'angle',
        sail.map((p) => (p ? (p.side === 'port' ? -p.angle : p.angle) : null)),
      ),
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
    /** The signed wind angle's column: one legend for both side lines. */
    angle?: string
  }> = [
    { title: t('weather.wind'), series: gusts ? WIND : WIND.slice(0, 1), unit: unitOf('windSpeed') },
    ...(waves ? [{ title: t('weather.waves'), series: WAVES, unit: boatLengthUnit(), step: smallStep }] : []),
    ...(angle ? [{ title: t('pointOfSail.title'), series: angleSeries('angle'), unit: '°', angle: 'angle', ...ANGLE_AXIS }] : []),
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
              {c.angle ? <AngleLegend angle={hovered === null ? null : (data.y[c.angle]?.[hovered] ?? null)} /> : null}
              {c.angle ? null : c.series.map((s) => {
                const value = hovered === null ? null : (data.y[s.key]?.[hovered] ?? null)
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
            label={chartLabel(c.title, c.angle ? data.y[c.angle]!.map((v) => (v === null ? null : Math.abs(v))) : data.y[c.series[0]!.key]!, c.unit)}
            formatX={formatX}
            {...(decorate ? { decorate } : {})}
            {...(c.step ? { step: c.step } : {})}
            {...(c.yRange ? { yRange: c.yRange } : {})}
          />
        </figure>
      ))}
    </div>
  )
}

/**
 * "52° starboard · upwind" (a signed angle, starboard positive) under the pointer, else what the colours mean; `side`
 * false: the angle's size alone (a finished track's average at rest).
 */
export function AngleLegend({ angle: signed, side: withSide = true }: { angle: number | null; side?: boolean }) {
  if (signed === null)
    return (
      <>
        <li>
          <span className="legend-key" data-color="--port" />
          <span className="legend-name">{t('pointOfSail.port')}</span>
        </li>
        <li>
          <span className="legend-key" data-color="--starboard" />
          <span className="legend-name">{t('pointOfSail.starboard')}</span>
        </li>
      </>
    )
  const angle = Math.abs(signed)
  const side = withSide ? sideOf(signed) : 0
  const band = bandOf(angle)
  return (
    <li>
      <span className="legend-key" data-color={side === 1 ? '--starboard' : side === -1 ? '--port' : '--series-1'} />
      <span className="legend-value">
        {`${Math.round(angle)}°`}
        <small>
          {' '}
          {[side === 1 ? t('pointOfSail.onStarboard') : side === -1 ? t('pointOfSail.onPort') : null, t(`pointOfSail.${band}`)].filter(Boolean).join(' · ')}
        </small>
      </span>
    </li>
  )
}

function chartLabel(title: string, values: Array<number | null>, unit: string): string {
  const v = values.filter((x): x is number => x !== null)
  if (!v.length) return title
  return `${title}: ${t('routeWeather.chartRange', { min: Math.min(...v).toFixed(1), max: Math.max(...v).toFixed(1), unit })}`
}
