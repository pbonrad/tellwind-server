import { useMemo } from 'react'
import type { RouteWeather, RouteWeatherSample } from '../api/schema.gen.ts'
import { smallStep, TimeChart, type ChartDecoration, type ChartSeries } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { boatLengthUnit, convert, currentUnitsKey, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { isMarked } from './routeWeather.ts'

const WIND: ChartSeries[] = [
  { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
  { key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' },
]
const WAVES: ChartSeries[] = [
  {
    key: 'waves',
    label: t('weather.waves'),
    colorVar: '--series-1',
    area: true,
  },
]

/** Wave heights as the table shows them: feet when depth is in feet, else metres. */
const waveDisplay = (m: number) => (boatLengthUnit() === 'ft' ? convert.feet(m) : m)

/** The timeline → chart columns, in display units. */
export function routeChartData(timeline: RouteWeatherSample[]): ChartData {
  const v = (f: (s: RouteWeatherSample) => number | null | undefined, conv: (x: number) => number) =>
    timeline.map((s) => {
      const x = f(s)
      return x == null ? null : conv(x)
    })
  return {
    x: timeline.map((s) => Date.parse(s.ts) / 1000),
    y: {
      wind: v(
        (s) => s.weather?.windSpeed,
        (x) => toDisplay('windSpeed', x),
      ),
      gusts: v(
        (s) => s.weather?.windGust,
        (x) => toDisplay('windSpeed', x),
      ),
      waves: v((s) => s.weather?.waveHeight, waveDisplay),
    },
  }
}

/** Hours shown before departure and after arrival: the server's `MARGIN_HOURS` / `AFTER_HOURS` (planned/weather.ts). */
export const ROUTE_BEFORE_HOURS = 1
export const ROUTE_AFTER_HOURS = 6

/** Departure and arrival lines, the hours before and after shaded, and the marked hours (± half an hour). */
export function routeDecoration(answer: Pick<RouteWeather, 'depart' | 'arrive' | 'timeline'>): ChartDecoration {
  const [depart, arrive] = [Date.parse(answer.depart) / 1000, Date.parse(answer.arrive) / 1000]
  const marked: Array<[number, number]> = answer.timeline
    .filter((s) => s.phase === 'passage' && isMarked(s.flags))
    .map((s) => {
      const x = Date.parse(s.ts) / 1000
      return [Math.max(depart, x - 1800), Math.min(arrive, x + 1800)]
    })
  return {
    lines: [depart, arrive],
    outside: [depart, arrive],
    marked,
    markedColor: '#f59e0b',
  }
}

/**
 * Wind with gusts and, where the sea has them, waves over the passage, from some hours before departure to some
 * after arrival (owner's decision: so leaving earlier or later can be judged). Two charts, one axis each, sharing
 * the crosshair; `onHover` gives the timeline index, which moves the outlined boat on the map.
 */
export function RouteWeatherCharts({ answer, hovered, onHover }: { answer: RouteWeather; hovered: number | null; onHover: (i: number | null) => void }) {
  const unitsKey = currentUnitsKey()
  const data = useMemo(() => routeChartData(answer.timeline), [answer.timeline, unitsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const decorate = useMemo(() => routeDecoration(answer), [answer])
  if (data.x.length < 2) return null
  // always the passage with the same hours around it, also where the forecast has not begun yet (departure now):
  // stepping the departure moves the charts, departure and arrival keep their place (owner's wish)
  const range: [number, number] = [
    Date.parse(answer.depart) / 1000 - ROUTE_BEFORE_HOURS * 3600,
    Date.parse(answer.arrive) / 1000 + ROUTE_AFTER_HOURS * 3600,
  ]
  const formatX = (s: number) =>
    new Intl.DateTimeFormat(
      formatLocale(),
      range[1] - range[0] > 30 * 3600 ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' },
    ).format(new Date(s * 1000))
  const sample = hovered !== null ? answer.timeline[hovered] : undefined
  const waves = data.y.waves!.some((v) => v !== null)
  const charts: Array<{
    title: string
    series: ChartSeries[]
    unit: string
    step?: (top: number) => number
  }> = [
    { title: t('weather.wind'), series: WIND, unit: unitOf('windSpeed') },
    ...(waves
      ? [
          {
            title: t('weather.waves'),
            series: WAVES,
            unit: boatLengthUnit(),
            step: smallStep,
          },
        ]
      : []),
  ]
  return (
    <div className="route-weather-charts">
      <p className="history-when muted" aria-live="polite">
        {sample ? `${formatWeekdayTime(sample.ts)} · ${t(`routeWeather.phase.${sample.phase}`)}` : t('routeWeather.chartHint')}
      </p>
      {charts.map((c) => (
        <figure className="history-chart" key={c.title}>
          <figcaption>
            <span className="history-title">{c.title}</span>
            <ul className="history-legend">
              {c.series.map((s) => {
                const i = hovered ?? null
                const value = i === null ? null : (data.y[s.key]?.[i] ?? null)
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
            syncKey="route-weather"
            onHover={onHover}
            label={chartLabel(c.title, data.y[c.series[0]!.key]!, c.unit)}
            formatX={formatX}
            decorate={decorate}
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
