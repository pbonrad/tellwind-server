import { maxKey, minKey, type ChartData } from '../charts/series.ts'
import { TimeChart, type ChartSeries } from '../charts/TimeChart.tsx'
import { PATHS } from '../dashboard/values.ts'
import { measureDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import type { ExpectedBoat } from '../map/BoatMap.tsx'
import { bearingBetween } from '../map/geometry.ts'

/** The Boat tab's charts (`TrackBoat`): what was left of the dashboard's History when that tab went (0.28). */

/** Where chart data comes from: the owner's boat, or a track behind a share link (public). */
export type SeriesSource = { boatId: string } | { token: string; trackId: string }

// every line with its interval range (min–max) as a light band
export const SPEED: ChartSeries[] = [
  { key: PATHS.sog, label: 'SOG', colorVar: '--series-1', band: true },
  { key: PATHS.stw, label: 'STW', colorVar: '--series-2', band: true },
]
// heel: how far the boat leans, to either side (the roll's size); no band, the peak in the legend
export const heelSeries = (): ChartSeries[] => [{ key: PATHS.roll, label: t('history.heel'), colorVar: '--series-1' }]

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

/** The boat at a chart index for the map (0.17): its fix, heading for the next one (the one before at the end). */
export function boatAtIndex(data: ChartData, index: number): Pick<ExpectedBoat, 'position' | 'direction'> | null {
  const positions = data.positions
  const at = positions?.[index]
  if (!positions || !at) return null
  const later = positions.slice(index + 1).find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
  const earlier = positions.slice(0, index).reverse().find((p) => p && (p[0] !== at[0] || p[1] !== at[1]))
  const direction = later ? bearingBetween(at[0], at[1], later[0], later[1]) : earlier ? bearingBetween(earlier[0], earlier[1], at[0], at[1]) : null
  return { position: { latitude: at[0], longitude: at[1] }, direction }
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

/** Top of a series over the whole track: its interval maxima, else its averages. */
function peak(data: ChartData, key: string): number | null {
  const v = (data.y[maxKey(key)] ?? data.y[key] ?? []).filter((x): x is number => x !== null && Number.isFinite(x))
  return v.length ? Math.max(...v) : null
}

/** Legend with values (at the crosshair, else the newest, or with `whole` the track's average and top) above one chart. */
export function Chart({
  title,
  series,
  data,
  index,
  whole,
  range,
  formatX,
  onHover,
  syncKey,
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
  syncKey: string
  /** px (a track's Boat tab: one chart, as tall as a topic's, 0.20) */
  height?: number
}) {
  // chart values are in display units already; one chart holds one kind (speed or heel)
  const heel = series.some((s) => s.key === PATHS.roll)
  // heel in whole degrees, speeds in the user's units
  const knots = (v: number | null) =>
    heel ? { value: v === null || !Number.isFinite(v) ? '—' : String(Math.round(v)), unit: '°' } : measureDisplay('speed', v)
  const unit = heel ? '°' : unitOf('speed')
  const label = `${title}: ${series
    .map((s) => {
      const sum = summary(data.y[s.key]!)
      return sum ? t('history.summary', { name: s.label, avg: sum.avg.toFixed(1), max: sum.max.toFixed(1), unit }) : s.label
    })
    .join('; ')}`
  return (
    <figure className="history-chart">
      <figcaption>
        <span className="history-title">{title}</span>
        <ul className="history-legend">
          {series.map((s) => {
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
      />
    </figure>
  )
}
