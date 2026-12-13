import { smallStep, TimeChart, type ChartDecoration, type ChartSeries } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { boatLengthUnit, convert, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'

const WIND: ChartSeries[] = [
  { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
  { key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' },
]
const WAVES: ChartSeries[] = [{ key: 'waves', label: t('weather.waves'), colorVar: '--series-1', area: true }]

/** Wave heights as the table shows them: feet when depth is in feet, else metres. */
const waveDisplay = (m: number) => (boatLengthUnit() === 'ft' ? convert.feet(m) : m)

/** Rows of a time (s) and the wind, gusts and waves (SI, null = none) → chart columns in display units. */
export function weatherChartData(rows: Array<{ ts: string; windSpeed: number | null; windGust: number | null; waveHeight: number | null }>): ChartData {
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
  const formatX = weatherFormatX(range)
  const charts: Array<{ title: string; series: ChartSeries[]; unit: string; step?: (top: number) => number }> = [
    { title: t('weather.wind'), series: gusts ? WIND : WIND.slice(0, 1), unit: unitOf('windSpeed') },
    ...(waves ? [{ title: t('weather.waves'), series: WAVES, unit: boatLengthUnit(), step: smallStep }] : []),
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
            label={chartLabel(c.title, data.y[c.series[0]!.key]!, c.unit)}
            formatX={formatX}
            {...(decorate ? { decorate } : {})}
            {...(c.step ? { step: c.step } : {})}
          />
        </figure>
      ))}
    </div>
  )
}

function chartLabel(title: string, values: Array<number | null>, unit: string): string {
  const v = values.filter((x): x is number => x !== null)
  if (!v.length) return title
  return `${title}: ${t('routeWeather.chartRange', { min: Math.min(...v).toFixed(1), max: Math.max(...v).toFixed(1), unit })}`
}
