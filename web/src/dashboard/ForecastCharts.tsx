import { useMemo, useState } from 'react'
import type { ForecastStep } from '../api/schema.gen.ts'
import { smallStep, TimeChart, type ChartArrows, type ChartDecoration, type ChartSeries } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { compass } from '../format/compass.ts'
import { boatLengthUnit, convert, currentUnitsKey, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { dayKey, formatWeekdayTime } from '../format/time.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import type { Period } from './forecastDays.ts'

/** Wave heights as everywhere else: feet when depth is in feet, else metres. */
const waveDisplay = (m: number) => (boatLengthUnit() === 'ft' ? convert.feet(m) : m)

/** Wind labels on the low forecast charts: at most about five (0 10 20 30), not every 5 kn. */
export const windStep = (top: number) => (top <= 8 ? 2 : top <= 20 ? 5 : top <= 50 ? 10 : 20)

/** Steps between temperature labels for a span (°C or °F): 2, 5 or 10. */
export const temperatureStep = (span: number) => (span <= 8 ? 2 : span <= 25 ? 5 : 10)

/** A temperature axis around the data with a little room, on whole steps (below 0 too). */
export function temperatureRange(min: number | null, max: number | null): [number, number] {
  if (min === null || max === null) return [0, 10]
  const step = temperatureStep(max - min + 2)
  return [Math.floor((min - 1) / step) * step, Math.ceil((max + 1) / step) * step]
}

/** The forecast's steps → chart columns, in display units; `rainAmount` (mm, rain and snow) for the legend only. */
export function forecastChartData(steps: ForecastStep[]): ChartData {
  const col = (f: (s: ForecastStep) => number | null) => steps.map(f)
  const conv = (v: number | null, c: (x: number) => number) => (v === null ? null : c(v))
  return {
    x: steps.map((s) => Date.parse(s.ts) / 1000),
    y: {
      wind: col((s) => conv(s.windSpeed, (x) => toDisplay('windSpeed', x))),
      gusts: col((s) => conv(s.windGust, (x) => toDisplay('windSpeed', x))),
      waves: col((s) => conv(s.waveHeight, waveDisplay)),
      temperature: col((s) => conv(s.temperature, (x) => toDisplay('temperature', x))),
      rain: col((s) => conv(s.precipitation, (x) => x * 100)),
      rainAmount: col((s) => (s.rain3h === null && s.snow3h === null ? null : (s.rain3h ?? 0) + (s.snow3h ?? 0))),
    },
  }
}

/** Dashed lines at each local midnight inside the forecast, and the `marked` periods, as far as the charts reach. */
export function forecastDecoration(steps: ForecastStep[], marked: Period[], timeZone?: string): ChartDecoration {
  const lines: number[] = []
  for (let i = 1; i < steps.length; i++) {
    if (dayKey(steps[i]!.ts, timeZone) === dayKey(steps[i - 1]!.ts, timeZone)) continue
    // the midnight between the two steps: the first full hour of the new day before the step
    const at = new Date(steps[i]!.ts)
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(at))
    lines.push(Date.parse(steps[i]!.ts) / 1000 - hour * 3600)
  }
  const seconds = (ts: string) => Date.parse(ts) / 1000
  const [start, end] = [steps[0], steps.at(-1)].map((s) => (s ? seconds(s.ts) : 0)) as [number, number]
  return {
    lines,
    marked: marked.map((p): [number, number] => [Math.max(start, seconds(p.from)), Math.min(end, seconds(p.to))]).filter(([from, to]) => to > from),
  }
}

interface Chart {
  title: MessageKey
  series: ChartSeries[]
  unit: string
  digits: number
  step?: (top: number) => number
  yRange?: (min: number | null, max: number | null) => [number, number]
  arrows?: ChartArrows
  /** Where it comes from at a step (rad), said after the first value. */
  from?: (s: ForecastStep) => number | null
}

/**
 * The forecast as charts, in the list's place once an hour or a day is tapped (0.27; 0.17 had a List / Chart
 * switch): the chart named `first` on top, the crosshair at the step `focus`,
 * wind with gusts, waves (at sea only), temperature and the chance of rain over the whole forecast, one axis each,
 * sharing the crosshair. The legends show the step under the pointer, else `focus`.
 */
export function ForecastCharts({
  steps,
  marked = [],
  timeZone,
  focus = 0,
  first,
}: {
  steps: ForecastStep[]
  marked?: Period[]
  timeZone?: string
  focus?: number
  first?: MessageKey
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const unitsKey = currentUnitsKey()
  const data = useMemo(() => forecastChartData(steps), [steps, unitsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const decorate = useMemo(() => forecastDecoration(steps, marked, timeZone), [steps, marked, timeZone])
  // where the wind and the waves come from, over their charts as on a route's (sailor review: no direction there at all)
  const windArrows = useMemo((): ChartArrows => ({ turn: steps.map((s) => s.windDirection) }), [steps])
  const waveArrows = useMemo((): ChartArrows => ({ turn: steps.map((s) => s.waveDirection) }), [steps])
  if (data.x.length < 2) return null
  const range: [number, number] = [data.x[0]!, data.x[data.x.length - 1]!]
  const formatX = (sec: number) => {
    const d = new Date(sec * 1000)
    const tz = timeZone ? { timeZone } : {}
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', ...tz }).format(d))
    // a day's start by its weekday, other ticks by the time
    return new Intl.DateTimeFormat(formatLocale(), hour === 0 ? { weekday: 'short', ...tz } : { hour: '2-digit', minute: '2-digit', ...tz }).format(d)
  }
  const has = (key: string) => data.y[key]!.some((v) => v !== null)
  const charts: Chart[] = [
    {
      title: 'weather.wind',
      series: [
        { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
        ...(has('gusts') ? [{ key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' }] : []),
      ],
      unit: unitOf('windSpeed'),
      digits: 0,
      step: windStep,
      arrows: windArrows,
      from: (s) => s.windDirection,
    },
    ...(has('waves') ? [{ title: 'weather.waves', series: [{ key: 'waves', label: t('weather.waves'), colorVar: '--series-1', area: true }], unit: boatLengthUnit(), digits: 1, step: smallStep, arrows: waveArrows, from: (s) => s.waveDirection } satisfies Chart] : []),
    ...(has('temperature')
      ? [
          {
            title: 'forecast.temperature',
            series: [{ key: 'temperature', label: t('forecast.temperature'), colorVar: '--series-1' }],
            unit: unitOf('temperature'),
            digits: 0,
            step: temperatureStep,
            yRange: temperatureRange,
          } satisfies Chart,
        ]
      : []),
    ...(has('rain')
      ? [
          {
            title: 'forecast.rainChance',
            series: [{ key: 'rain', label: t('forecast.rainChance'), colorVar: '--series-1', area: true }],
            unit: '%',
            digits: 0,
            step: () => 25,
            yRange: () => [0, 100],
          } satisfies Chart,
        ]
      : []),
  ]
  if (first) charts.sort((a, b) => Number(b.title === first) - Number(a.title === first))
  const at = hovered ?? focus
  return (
    <div className="forecast-charts">
      <p className="history-when muted" aria-live="polite">
        {steps[at] ? `${formatWeekdayTime(steps[at].ts, timeZone)} · ` : ''}
        {t('forecast.chartHint')}
      </p>
      {charts.map((c) => (
        <figure className="history-chart" key={c.title}>
          <figcaption>
            <span className="history-title">{t(c.title)}</span>
            <ul className="history-legend">
              {c.series.map((s, n) => {
                const from = n === 0 && c.from && steps[at] ? compass(c.from(steps[at])) : ''
                const value = data.y[s.key]?.[at] ?? null
                return (
                  <li key={s.key}>
                    <span className={s.area ? 'legend-key legend-area' : 'legend-key'} data-color={s.colorVar} />
                    <span className="legend-value">
                      {value === null ? '—' : value.toFixed(c.digits)}
                      {value !== null ? <small> {[c.unit, from].filter(Boolean).join(' ')}</small> : null}
                    </span>
                    {c.series.length > 1 ? <span className="legend-name">{s.label}</span> : null}
                  </li>
                )
              })}
              {/* how much rain the 3 hours bring, next to the chance */}
              {c.title === 'forecast.rainChance' && data.y.rainAmount![at] ? (
                <li>
                  <span className="legend-value">
                    {data.y.rainAmount![at]!.toFixed(1)}
                    <small> mm</small>
                  </span>
                </li>
              ) : null}
            </ul>
          </figcaption>
          <TimeChart
            data={data}
            series={c.series}
            range={range}
            height={110}
            syncKey="forecast"
            onHover={setHovered}
            cursorAt={focus}
            label={chartLabel(t(c.title), data.y[c.series[0]!.key]!, c.unit, c.digits)}
            formatX={formatX}
            decorate={decorate}
            smooth
            {...(c.step ? { step: c.step } : {})}
            {...(c.arrows ? { arrows: c.arrows } : {})}
            {...(c.yRange ? { yRange: c.yRange } : {})}
          />
        </figure>
      ))}
    </div>
  )
}

function chartLabel(title: string, values: Array<number | null>, unit: string, digits: number): string {
  const v = values.filter((x): x is number => x !== null)
  if (!v.length) return title
  return `${title}: ${t('routeWeather.chartRange', { min: Math.min(...v).toFixed(digits), max: Math.max(...v).toFixed(digits), unit })}`
}
