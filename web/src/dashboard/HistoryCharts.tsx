import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client.ts'
import { hasValues, maxKey, minKey, rangeWindow, toChartData, type ChartData, type RangeKey } from '../charts/series.ts'
import { TimeChart, type ChartSeries } from '../charts/TimeChart.tsx'
import { formatDateTime, formatTime } from '../format/time.ts'
import { currentUnitsKey, formatLocale, measureDisplay, toDisplay, unitOf } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { ANGLE_AXIS, AngleLegend, angleColumns, angleSeries } from '../weather/WeatherCharts.tsx'
import { PATHS } from './values.ts'
import type { ExpectedBoat } from '../map/BoatMap.tsx'
import { bearingBetween } from '../map/geometry.ts'
import { pointOfSail } from '../weather/pointOfSail.ts'

// every line with its interval range (min–max) as a light band
export const SPEED: ChartSeries[] = [
  { key: PATHS.sog, label: 'SOG', colorVar: '--series-1', band: true },
  { key: PATHS.stw, label: 'STW', colorVar: '--series-2', band: true },
]
const WIND_PATHS = new Set<string>([PATHS.aws, PATHS.tws])
const WIND: ChartSeries[] = [
  { key: PATHS.aws, label: 'AWS', colorVar: '--series-2', band: true },
  { key: PATHS.tws, label: 'TWS', colorVar: '--series-1', band: true },
]
// heel: how far the boat leans, to either side (the roll's size); no band, the peak in the legend
export const heelSeries = (): ChartSeries[] => [{ key: PATHS.roll, label: t('history.heel'), colorVar: '--series-1' }]
// the true wind angle the boat measured (0.17, owner's decision: a track's point of sail belongs to its history):
// its size off the bow, one line per side in the port / starboard colours; the signed degrees (Signal K: starboard
// positive) stay in the data for the legend
const PATH_LIST = [PATHS.sog, PATHS.stw, PATHS.aws, PATHS.tws, PATHS.twa, PATHS.roll]

/** Signed true wind angle (degrees, starboard positive as in Signal K) → its two side lines. */
function angleOf(data: ChartData): ChartData {
  const signed = data.y[PATHS.twa]
  return signed ? { ...data, y: { ...data.y, ...angleColumns(PATHS.twa, signed) } } : data
}

/** Roll (signed, port negative) → heel in degrees: the average's size, the peak = the larger side. */
export function heelOf(data: ChartData): ChartData {
  const avg = data.y[PATHS.roll]
  if (!avg) return data
  const min = data.y[minKey(PATHS.roll)]
  const max = data.y[maxKey(PATHS.roll)]
  const abs = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.abs(v))
  const y: ChartData['y'] = { ...data.y, [PATHS.roll]: avg.map(abs) }
  delete y[minKey(PATHS.roll)]
  y[maxKey(PATHS.roll)] = avg.map((_, i) => {
    const a = abs(min?.[i])
    const b = abs(max?.[i])
    return a === null ? b : b === null ? a : Math.max(a, b)
  })
  return { ...data, y }
}
const RANGES: Array<{ key: RangeKey; label: MessageKey }> = [
  { key: 'track', label: 'history.track' },
  { key: '6h', label: 'history.6h' },
  { key: '24h', label: 'history.24h' },
]

/**
 * The boat at a chart index for the map (0.17): its fix, heading for the next one (the one before at the end), and the
 * wind it measured, like the route's badge: TWS, from = course + TWA, and the wind angle. Without TWA no wind.
 */
export function boatAtIndex(data: ChartData, index: number): ExpectedBoat | null {
  const positions = data.positions
  const at = positions?.[index]
  if (!positions || !at) return null
  const later = positions.slice(index + 1).find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
  const earlier = positions.slice(0, index).reverse().find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
  const direction = later ? bearingBetween(at[0], at[1], later[0], later[1]) : earlier ? bearingBetween(earlier[0], earlier[1], at[0], at[1]) : null
  const tws = data.y[PATHS.tws]?.[index] // in the user's unit
  const twa = data.y[PATHS.twa]?.[index] // degrees, + = starboard
  const wind =
    tws != null && twa != null && direction !== null
      ? (() => {
          const from = (((direction + (twa * Math.PI) / 180) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
          return { from, speed: tws / toDisplay('windSpeed', 1), angle: pointOfSail(from, direction), measured: true }
        })()
      : null
  return { position: { latitude: at[0], longitude: at[1] }, direction, wind }
}

export interface HistoryChartsProps {
  boatId: string
  track: { id: string; start: string; end: string; underway: boolean } | null
  newest: string | null
  now: Date
  /** The boat at the crosshair, for the map. */
  onPosition?: (p: ExpectedBoat | null) => void
}

/**
 * Speed (SOG, STW) and wind (AWS, TWS) over the shown track or the last hours: two charts on
 * one time axis with a shared crosshair. Refreshed as the dashboard updates (at most every 30 s).
 */
export function HistoryCharts({ boatId, track, newest, now, onPosition }: HistoryChartsProps) {
  const [chosen, setChosen] = useState<RangeKey>('track')
  const range: RangeKey = chosen === 'track' && !track ? '6h' : chosen
  const span = rangeWindow(range, now, newest, track)
  return (
    <section className="history" aria-label={t('history.title')}>
      <div className="history-head">
        <div className="segmented" role="group" aria-label={t('history.range')}>
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={range === r.key}
              disabled={r.key === 'track' && !track}
              onClick={() => setChosen(r.key)}
            >
              {t(r.label)}
            </button>
          ))}
        </div>
      </div>
      <SpeedWindCharts source={{ boatId }} from={span.from} to={span.to} cacheKey={range} {...(onPosition ? { onPosition } : {})} />
    </section>
  )
}

/**
 * The speed and wind charts for a fixed time window (dashboard ranges, a track's start to end).
 * Times are rounded to whole minutes, so a moving window refetches as time goes on, not on
 * every render.
 */
/** Where chart data comes from: the owner's boat, or a track behind a share link (public). */
export type SeriesSource = { boatId: string } | { token: string; trackId: string }

export function SpeedWindCharts({
  source,
  from: fromDate,
  to: toDate,
  cacheKey = '',
  idleHint = t('history.latest'),
  whole = false,
  onPosition,
}: {
  source: SeriesSource
  from: Date
  to: Date
  cacheKey?: string
  /** Shown above the charts when nothing is pointed at (what the legend's values are). */
  idleHint?: string
  /** A finished track: when nothing is pointed at, the legend shows the whole window's average and top, not its last values. */
  whole?: boolean
  /** The boat at the crosshair (null when nothing is pointed at or without a fix): for the map, with its own wind. */
  onPosition?: (p: ExpectedBoat | null) => void
}) {
  const from = new Date(Math.floor(fromDate.getTime() / 60_000) * 60_000).toISOString()
  const to = new Date(Math.ceil(toDate.getTime() / 60_000) * 60_000).toISOString()

  const paths = PATH_LIST.join(',')
  const series = useQuery({
    queryKey:
      'boatId' in source ? ['series', source.boatId, cacheKey, from, to] : ['shared', source.token, 'series', source.trackId, from, to],
    queryFn: ({ signal }) =>
      'boatId' in source
        ? api('getSeries', { params: { boatId: source.boatId }, query: { from, to, paths, maxPoints: 300 }, signal })
        : // the server cuts it to exactly the track's time
          api('getSharedSeries', { params: { token: source.token, trackId: source.trackId }, query: { paths, maxPoints: 300 }, signal }),
    placeholderData: keepPreviousData, // a refresh keeps the charts, no flash
    staleTime: 30_000,
  })
  // in the user's units: boat speed and wind may differ (kn and m/s …); recomputed when they change
  const unitsKey = currentUnitsKey()
  const data = useMemo(
    () =>
      series.data
        ? angleOf(
            heelOf(
              toChartData(series.data, PATH_LIST, (v, path) =>
                path === PATHS.roll || path === PATHS.twa ? (v * 180) / Math.PI : toDisplay(WIND_PATHS.has(path) ? 'windSpeed' : 'speed', v),
              ),
            ),
          )
        : undefined,
    [series.data, unitsKey],
  )
  const [hover, setHoverNow] = useState<number | null>(null)
  // leaving a chart counts only after a moment: moving across the gap to the other chart
  // doesn't flash the idle text in between
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const setHover = useCallback((i: number | null) => {
    clearTimeout(leaveTimer.current)
    if (i === null) leaveTimer.current = setTimeout(() => setHoverNow(null), 200)
    else setHoverNow(i)
  }, [])
  useEffect(() => () => clearTimeout(leaveTimer.current), [])

  const xRange: [number, number] = [Date.parse(from) / 1000, Date.parse(to) / 1000]
  const multiDay = xRange[1] - xRange[0] > 26 * 3600
  const formatX = (s: number) => {
    const d = new Date(s * 1000)
    return multiDay
      ? new Intl.DateTimeFormat(formatLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d)
      : formatTime(d)
  }

  const speed = SPEED.filter((s) => hasValues(data?.y[s.key]))
  const wind = WIND.filter((s) => hasValues(data?.y[s.key]))
  const heel = heelSeries().filter((s) => hasValues(data?.y[s.key]))
  const angle = hasValues(data?.y[PATHS.twa]) ? angleSeries(PATHS.twa) : []
  const index = hover !== null && data && hover < data.x.length ? hover : null
  const when = index !== null && data ? formatDateTime(new Date(data.x[index]! * 1000)) : null
  const boatAt = index !== null && data ? boatAtIndex(data, index) : null
  useEffect(() => {
    onPosition?.(boatAt)
  }, [index, data, onPosition]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPosition?.(null), [onPosition])

  return (
    <>
      <p className="history-when muted" aria-live="polite">
        {when ?? idleHint}
      </p>
      {!data ? (
        <div className="history-placeholder" />
      ) : !speed.length && !wind.length ? (
        <p className="muted history-empty">{t('history.empty')}</p>
      ) : (
        <div className={series.isPlaceholderData ? 'history-charts refreshing' : 'history-charts'}>
          {speed.length ? (
            <Chart title={t('history.speed')} series={speed} data={data} index={index} whole={whole} range={xRange} formatX={formatX} onHover={setHover} />
          ) : null}
          {wind.length ? (
            <Chart title={t('history.wind')} series={wind} data={data} index={index} whole={whole} range={xRange} formatX={formatX} onHover={setHover} />
          ) : null}
          {angle.length ? (
            <Chart title={t('pointOfSail.title')} series={angle} data={data} index={index} whole={whole} range={xRange} formatX={formatX} onHover={setHover} />
          ) : null}
          {heel.length ? (
            <Chart title={t('history.heel')} series={heel} data={data} index={index} whole={whole} range={xRange} formatX={formatX} onHover={setHover} />
          ) : null}
        </div>
      )}
    </>
  )
}

function lastIndex(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null) return i
  return null
}

function summary(values: (number | null)[]): { avg: number; max: number } | null {
  const v = values.filter((x): x is number => x !== null)
  if (!v.length) return null
  return { avg: v.reduce((a, b) => a + b, 0) / v.length, max: Math.max(...v) }
}

/** Top of a series over the whole window: its interval maxima (gusts for the wind), else its averages. */
function peak(data: ChartData, key: string): number | null {
  const v = (data.y[maxKey(key)] ?? data.y[key] ?? []).filter((x): x is number => x !== null && Number.isFinite(x))
  return v.length ? Math.max(...v) : null
}

/** Legend with values (at the crosshair, else the newest, or with `whole` the window's average and top) above one chart. */
export function Chart({
  title,
  series,
  data,
  index,
  whole,
  range,
  formatX,
  onHover,
  syncKey = 'history',
  height,
}: {
  title: string
  series: ChartSeries[]
  data: ChartData
  index: number | null
  whole: boolean
  range: [number, number]
  formatX: (s: number) => string
  onHover: (i: number | null) => void
  syncKey?: string
  /** px (a track's Boat tab: one chart, as tall as a topic's, 0.20) */
  height?: number
}) {
  // chart values are in display units already; one chart holds one kind (speed or wind)
  const windAngle = series.some((s) => s.key.startsWith(`${PATHS.twa}:`))
  const heel = windAngle || series.some((s) => s.key === PATHS.roll)
  const quantity = series.some((s) => WIND_PATHS.has(s.key)) ? 'windSpeed' : 'speed'
  // heel in whole degrees, speeds in the user's units
  const knots = (v: number | null) =>
    heel ? { value: v === null || !Number.isFinite(v) ? '—' : String(Math.round(v)), unit: '°' } : measureDisplay(quantity, v)
  const unit = heel ? '°' : unitOf(quantity)
  // a wind angle by its size, port and starboard alike: one summary
  const sizes = windAngle ? data.y[PATHS.twa]!.map((v) => (v === null ? null : Math.abs(v))) : null
  const label = `${title}: ${(sizes ? [{ label: title, values: sizes }] : series.map((s) => ({ label: s.label, values: data.y[s.key]! })))
    .map(({ label: name, values }) => {
      const sum = summary(values)
      return sum ? t('history.summary', { name, avg: sum.avg.toFixed(1), max: sum.max.toFixed(1), unit }) : name
    })
    .join('; ')}`
  return (
    <figure className="history-chart">
      <figcaption>
        <span className="history-title">{title}</span>
        <ul className="history-legend">
          {sizes ? (
            // under the pointer (or the newest) its size, side and band; a finished track at rest its average size
            index === null && whole ? (
              <AngleLegend angle={summary(sizes)?.avg ?? null} side={false} />
            ) : (
              <AngleLegend angle={data.y[PATHS.twa]![index ?? lastIndex(data.y[PATHS.twa]!) ?? -1] ?? null} />
            )
          ) : null}
          {sizes ? null : series.map((s) => {
            // at the crosshair, else the newest interval with a value: its average and its maximum;
            // a finished track (whole): the average and the top over the whole track
            const overall = index === null && whole ? summary(data.y[s.key]!) : null
            const i = index ?? lastIndex(data.y[s.key]!)
            const m = knots(overall ? overall.avg : i === null ? null : (data.y[s.key]![i] ?? null))
            const top = overall ? peak(data, s.key) : i === null ? null : (data.y[maxKey(s.key)]?.[i] ?? null)
            return (
              <li key={s.key}>
                <span className={s.area || s.band ? 'legend-key legend-area' : 'legend-key'} data-color={s.colorVar} />
                {/* the same shape at rest and under the pointer, numbers in a fixed width: the legend never wraps
                    differently while the pointer moves, so the charts stay put (the line above says what a finished
                    track's values at rest are) */}
                <span className="legend-value">
                  <span className="legend-num">{m.value}</span>
                  {m.value !== '—' ? <small> {m.unit}</small> : null}
                </span>
                {top !== null && m.value !== '—' ? (
                  <span className="legend-max" title={t('history.maxHint')}>
                    {t('history.max')} <span className="legend-num">{knots(top).value}</span>
                  </span>
                ) : null}
                <span className="legend-name">{s.label}</span>
              </li>
            )
          })}
        </ul>
      </figcaption>
      <TimeChart
        data={data}
        series={series}
        range={range}
        syncKey={syncKey}
        onHover={onHover}
        // the moment shown elsewhere (the map's line, 0.20) moves the crosshair too
        cursorAt={index}
        {...(height ? { height } : {})}
        label={label}
        formatX={formatX}
        {...(windAngle ? ANGLE_AXIS : {})}
      />
    </figure>
  )
}
