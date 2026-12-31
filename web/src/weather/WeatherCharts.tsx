import { niceMax, smallStep, TimeChart, type ChartArrows, type ChartDecoration, type ChartLimit, type ChartSeries, type RightAxis } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { boatLengthUnit, convert, format, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { bandOf, pointOfSail, sideOf, splitBySide } from './pointOfSail.ts'
import type { Topic } from './topics.ts'
import { KNOT, LIGHT_WIND_KN } from './WeatherOverview.tsx'

const WIND: ChartSeries[] = [
  { key: 'wind', label: t('weather.wind'), colorVar: '--series-1', area: true },
  { key: 'gusts', label: t('weather.gusts'), colorVar: '--series-2' },
]
/** The model's wind beside the boat's measured one (0.20, a track's): faint and dashed. */
const MODEL_WIND: ChartSeries = { key: 'modelWind', label: t('trackWeather.modelWind'), colorVar: '--series-1', faint: true }
const WAVES: ChartSeries[] = [{ key: 'waves', label: t('weather.waves'), colorVar: '--series-1', area: true }]
// the other topics (0.18)
const CURRENT: ChartSeries[] = [{ key: 'current', label: t('topic.current'), colorVar: '--series-1', area: true }]
/** With hours by Open-Meteo, less certain than the better currents (`currentRough`): those dashed; the legend reads them all. */
const CURRENT_ROUGH: LegendSeries[] = [
  { ...CURRENT[0]!, key: 'current:good', valueKey: 'current' },
  { ...CURRENT[0]!, key: 'current:rough', label: t('current.rough'), dashed: true },
]
/**
 * Rain as one chart (0.18.1, owner's wish; two before): the amount in the hour as bars (left axis, mm; drawn from
 * `rain:bars`, whole hours only, the legend reads `rain`), the chance as a line on a 0–100 % axis on the right.
 */
const RAIN: LegendSeries[] = [
  { key: 'rain:bars', valueKey: 'rain', label: t('topic.rainAmount'), colorVar: '--series-1', bars: true, unit: 'mm', digits: 1 },
  { key: 'rainChance', label: t('topic.rainChance'), colorVar: '--series-2', right: true, unit: '%', digits: 0 },
]
const PERCENT_AXIS: RightAxis = { range: [0, 100], splits: [0, 50, 100], suffix: '%' }
const TEMPERATURE: ChartSeries[] = [
  { key: 'temperature', label: t('topic.air'), colorVar: '--series-1' },
  { key: 'feelsLike', label: t('weather.feelsLike'), colorVar: '--series-2' },
]
const TIDE: ChartSeries[] = [{ key: 'seaLevel', label: t('topic.seaLevel'), colorVar: '--series-1' }]
/** An axis around the values (they may be below 0), at least `span` high, on multiples of `unit`. */
const around =
  (unit: number, span: number) =>
  (min: number | null, max: number | null): [number, number] => {
    const lo = Math.floor((min ?? 0) / unit) * unit
    const hi = Math.max(Math.ceil((max ?? 0) / unit) * unit, lo + span)
    return [lo, hi]
  }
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
    /** The other topics' values (0.18, routes): SI, chance 0..1, mm. */
    currentDrift?: number | null
    currentRough?: boolean | undefined
    rainChance?: number | null
    rain?: number | null
    temperature?: number | null
    feelsLike?: number | null
    seaLevel?: number | null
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
      current: col((r) => r.currentDrift ?? null, (x) => toDisplay('speed', x)),
      ...roughColumns(rows, col((r) => r.currentDrift ?? null, (x) => toDisplay('speed', x))),
      rainChance: col((r) => r.rainChance ?? null, convert.percent),
      rain: col((r) => r.rain ?? null, (x) => x),
      // the bars: an amount per whole hour (the hour that ends there); the departure's and arrival's own samples
      // between the hours would draw a second, overlapping bar
      'rain:bars': rows.map((r) => (r.rain === undefined || r.rain === null || Date.parse(r.ts) % 3_600_000 !== 0 ? null : r.rain)),
      temperature: col((r) => r.temperature ?? null, (x) => toDisplay('temperature', x)),
      feelsLike: col((r) => r.feelsLike ?? null, (x) => toDisplay('temperature', x)),
      seaLevel: col((r) => r.seaLevel ?? null, waveDisplay),
      ...angleColumns(
        'angle',
        sail.map((p) => (p ? (p.side === 'port' ? -p.angle : p.angle) : null)),
      ),
    },
  }
}

/** The current's line in two, the rough one from the last good value on; nothing where none is rough. */
function roughColumns(rows: { currentRough?: boolean | undefined }[], all: (number | null)[]): ChartData['y'] {
  if (!rows.some((r) => r.currentRough)) return {}
  return {
    'current:good': all.map((v, i) => (rows[i]!.currentRough ? null : v)),
    'current:rough': all.map((v, i) => (rows[i]!.currentRough || rows[i - 1]?.currentRough || rows[i + 1]?.currentRough ? v : null)),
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

/** One topic's chart (a route's Weather tab, 0.18.1, owner's decision): taller than the 150 px of stacked charts. */
export const TOPIC_CHART_HEIGHT = 200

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
  topic,
  arrows,
  onPan,
  holdScale = false,
  smooth = false,
}: {
  data: ChartData
  range: [number, number]
  decorate?: ChartDecoration
  hovered: number | null
  onHover: (i: number | null) => void
  caption: string
  syncKey: string
  /** Only this topic's charts (0.18, routes); without: wind, waves and the wind angle (tracks). */
  topic?: Topic
  /** Arrows over the first chart, an hour each (0.18: a route's topic, the way it goes). */
  arrows?: ChartArrows
  /** Dragging the charts sideways (`TimeChart.onPan`): a route's departure. */
  onPan?: (hours: number, done: boolean) => void
  /** Hold the y axes (`TimeChart.holdScale`): while dragging and until the dragged departure's answer is in. */
  holdScale?: boolean
  /** Curves instead of straight lines (`TimeChart.smooth`): a forecast's, never a recording's. */
  smooth?: boolean
}) {
  if (data.x.length < 2) return null
  const charts = chartsOf(data, topic)
  const formatX = weatherFormatX(range)
  return (
    <div className="route-weather-charts">
      <p className="history-when muted" aria-live="polite">
        {caption}
      </p>
      {charts.map((c, n) => (
        <figure className="history-chart" key={c.title}>
          <figcaption>
            <span className="history-title">{c.title}</span>
            <ul className="history-legend">
              {c.angle ? <AngleLegend angle={hovered === null ? null : (data.y[c.angle]?.[hovered] ?? null)} /> : null}
              {c.angle ? null : c.series.map((s) => {
                const value = hovered === null ? null : (data.y[s.valueKey ?? s.key]?.[hovered] ?? null)
                // a faint line is there to compare with: its name only, so three series stay on one line beside the
                // title, also on a phone (2026-12-18, owner's report)
                if (s.faint || s.dashed)
                  return (
                    <li key={s.key}>
                      <span className={s.dashed ? 'legend-key legend-faint legend-dashed' : 'legend-key legend-faint'} data-color={s.colorVar} />
                      <span className="legend-name">{s.label}</span>
                    </li>
                  )
                return (
                  <li key={s.key}>
                    <span className={s.bars ? 'legend-key legend-bar' : s.area ? 'legend-key legend-area' : 'legend-key'} data-color={s.colorVar} />
                    <span className="legend-value">
                      {value === null ? '—' : value.toFixed(s.digits ?? c.digits ?? 1)}
                      {value !== null ? <small> {s.unit ?? c.unit}</small> : null}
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
            cursorAt={hovered}
            {...(topic ? { height: TOPIC_CHART_HEIGHT } : {})}
            // a wind angle by its size: port and starboard alike
            label={
              c.angle
                ? chartLabel(c.title, data.y[c.angle]!.map((v) => (v === null ? null : Math.abs(v))), c.unit)
                : c.series.length > 1 && c.series.some((s) => s.unit)
                  ? // one range per series where they have their own units (rain: the amount and the chance)
                    `${c.title}: ${c.series.map((s) => chartLabel(s.label, data.y[s.valueKey ?? s.key] ?? [], s.unit ?? c.unit)).join('; ')}`
                  : chartLabel(c.title, data.y[c.series[0]!.valueKey ?? c.series[0]!.key]!, c.unit)
            }
            formatX={formatX}
            {...(decorate ? { decorate } : {})}
            {...(c.step ? { step: c.step } : {})}
            {...(c.yRange ? { yRange: c.yRange } : {})}
            {...(arrows && n === 0 ? { arrows } : {})}
            {...(c.right ? { right: c.right } : {})}
            {...(c.limit ? { limit: c.limit } : {})}
            {...(onPan ? { onPan } : {})}
            holdScale={holdScale}
            smooth={smooth}
          />
        </figure>
      ))}
    </div>
  )
}

/** A chart's series with what its legend needs: its own unit and decimals where they differ from the chart's, the
 * column it reads when the drawn one differs (bars). */
type LegendSeries = ChartSeries & { valueKey?: string; unit?: string; digits?: number }

interface ChartSpec {
  title: string
  series: LegendSeries[]
  unit: string
  /** A second axis on the right for the series marked `right` (rain's chance). */
  right?: RightAxis
  step?: (top: number) => number
  yRange?: (min: number | null, max: number | null) => [number, number]
  limit?: ChartLimit
  /** The signed wind angle's column: one legend for both side lines. */
  angle?: string
  /** Decimals in the legend (default 1). */
  digits?: number
}

/** The charts of a topic, those with values only; without a topic the tracks' set (wind, waves, wind angle). */
function chartsOf(data: ChartData, topic: Topic | undefined): ChartSpec[] {
  const has = (key: string) => !!data.y[key]?.some((v) => v !== null)
  const wind: ChartSpec = {
    title: t('weather.wind'),
    series: [...(has('gusts') ? WIND : WIND.slice(0, 1)), ...(has('modelWind') ? [MODEL_WIND] : [])],
    unit: unitOf('windSpeed'),
  }
  const leastWind = toDisplay('windSpeed', LIGHT_WIND_KN * KNOT)
  const waves: ChartSpec = { title: t('weather.waves'), series: WAVES, unit: boatLengthUnit(), step: smallStep }
  const angle: ChartSpec = { title: t('pointOfSail.title'), series: angleSeries('angle'), unit: '°', angle: 'angle', ...ANGLE_AXIS }
  const specs: ChartSpec[] = (() => {
    switch (topic) {
      case undefined:
        return [wind, ...(has('waves') ? [waves] : []), ...(has('angle') ? [angle] : [])]
      case 'wind':
        // the angle to the course in the table and on the map, no chart of its own (owner's wish, 0.18; a track's
        // measured angle too, 2026-12-18)
        // the least wind to sail with, always in sight (2026-12-27); for the wind itself, not the gusts, as in the Sail index
        return [{ ...wind, limit: { key: 'wind', value: leastWind, label: t('chart.leastWind', { wind: format('windSpeed', LIGHT_WIND_KN * KNOT, 0) }) }, yRange: (_min, max) => [0, niceMax(Math.max(max ?? 0, leastWind))] }]
      case 'waves':
        return [waves]
      case 'current':
        return [{ title: t('topic.current'), series: has('current:rough') ? CURRENT_ROUGH : CURRENT, unit: unitOf('speed'), step: smallStep }]
      case 'rain':
        // a dry passage still shows the chance: the amount's axis from 0 to at least 1 mm
        return [{ title: t('topic.rain'), series: RAIN, unit: 'mm', step: smallStep, yRange: (_min, max) => [0, Math.max(1, niceMax(max, smallStep))], right: PERCENT_AXIS }]
      case 'temperature':
        return [{ title: t('topic.temperature'), series: has('feelsLike') ? TEMPERATURE : TEMPERATURE.slice(0, 1), unit: unitOf('temperature'), yRange: around(2, 6), step: (top) => (top > 20 ? 5 : 2) }]
      case 'tide':
        return [{ title: t('topic.seaLevel'), series: TIDE, unit: boatLengthUnit(), yRange: around(0.5, 1), step: smallStep, digits: 2 }]
    }
  })()
  return specs.filter((c) => c.angle || c.series.some((s) => has(s.valueKey ?? s.key)))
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
