import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client.ts'
import { hasValues, maxKey, rangeWindow, toChartData, type ChartData, type RangeKey } from '../charts/series.ts'
import { TimeChart, type ChartSeries } from '../charts/TimeChart.tsx'
import { formatDateTime, formatTime } from '../format/time.ts'
import { currentUnitsKey, formatLocale, measureDisplay, toDisplay, unitOf } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { PATHS } from './values.ts'

// every line with its interval range (min–max) as a light band
const SPEED: ChartSeries[] = [
  { key: PATHS.sog, label: 'SOG', colorVar: '--series-1', band: true },
  { key: PATHS.stw, label: 'STW', colorVar: '--series-2', band: true },
]
const WIND_PATHS = new Set<string>([PATHS.aws, PATHS.tws])
const WIND: ChartSeries[] = [
  { key: PATHS.aws, label: 'AWS', colorVar: '--series-2', band: true },
  { key: PATHS.tws, label: 'TWS', colorVar: '--series-1', band: true },
]
const PATH_LIST = [PATHS.sog, PATHS.stw, PATHS.aws, PATHS.tws]
const RANGES: Array<{ key: RangeKey; label: MessageKey }> = [
  { key: 'track', label: 'history.track' },
  { key: '6h', label: 'history.6h' },
  { key: '24h', label: 'history.24h' },
]

export interface HistoryChartsProps {
  boatId: string
  track: { id: string; start: string; end: string; underway: boolean } | null
  newest: string | null
  now: Date
}

/**
 * Speed (SOG, STW) and wind (AWS, TWS) over the shown track or the last hours: two charts on
 * one time axis with a shared crosshair. Refreshed as the dashboard updates (at most every 30 s).
 */
export function HistoryCharts({ boatId, track, newest, now }: HistoryChartsProps) {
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
      <SpeedWindCharts source={{ boatId }} from={span.from} to={span.to} cacheKey={range} />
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
}: {
  source: SeriesSource
  from: Date
  to: Date
  cacheKey?: string
  /** Shown above the charts when nothing is pointed at (what the legend's values are). */
  idleHint?: string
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
    () => (series.data ? toChartData(series.data, PATH_LIST, (v, path) => toDisplay(WIND_PATHS.has(path) ? 'windSpeed' : 'speed', v)) : undefined),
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
  const index = hover !== null && data && hover < data.x.length ? hover : null
  const when = index !== null && data ? formatDateTime(new Date(data.x[index]! * 1000)) : null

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
            <Chart title={t('history.speed')} series={speed} data={data} index={index} range={xRange} formatX={formatX} onHover={setHover} />
          ) : null}
          {wind.length ? (
            <Chart title={t('history.wind')} series={wind} data={data} index={index} range={xRange} formatX={formatX} onHover={setHover} />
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

/** Legend with values (at the crosshair, else the newest) above one chart. */
function Chart({
  title,
  series,
  data,
  index,
  range,
  formatX,
  onHover,
}: {
  title: string
  series: ChartSeries[]
  data: ChartData
  index: number | null
  range: [number, number]
  formatX: (s: number) => string
  onHover: (i: number | null) => void
}) {
  // chart values are in display units already; one chart holds one kind (speed or wind)
  const quantity = series.some((s) => WIND_PATHS.has(s.key)) ? 'windSpeed' : 'speed'
  const knots = (v: number | null) => measureDisplay(quantity, v)
  const label = `${title}: ${series
    .map((s) => {
      const sum = summary(data.y[s.key]!)
      return sum ? t('history.summary', { name: s.label, avg: sum.avg.toFixed(1), max: sum.max.toFixed(1), unit: unitOf(quantity) }) : s.label
    })
    .join('; ')}`
  return (
    <figure className="history-chart">
      <figcaption>
        <span className="history-title">{title}</span>
        <ul className="history-legend">
          {series.map((s) => {
            // at the crosshair, else the newest interval with a value: its average and its maximum
            const i = index ?? lastIndex(data.y[s.key]!)
            const m = knots(i === null ? null : (data.y[s.key]![i] ?? null))
            const top = i === null ? null : (data.y[maxKey(s.key)]?.[i] ?? null)
            return (
              <li key={s.key}>
                <span className={s.area || s.band ? 'legend-key legend-area' : 'legend-key'} data-color={s.colorVar} />
                <span className="legend-value">
                  {m.value}
                  {m.value !== '—' ? <small> {m.unit}</small> : null}
                </span>
                {top !== null && m.value !== '—' ? (
                  <span className="legend-max" title={t('history.maxHint')}>
                    ↑{knots(top).value}
                  </span>
                ) : null}
                <span className="legend-name">{s.label}</span>
              </li>
            )
          })}
        </ul>
      </figcaption>
      <TimeChart data={data} series={series} range={range} syncKey="history" onHover={onHover} label={label} formatX={formatX} />
    </figure>
  )
}
