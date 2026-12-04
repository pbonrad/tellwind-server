import { useEffect, useId, useRef, useState } from 'react'
import { formatDistance, formatDuration, formatLocale, toDisplay, unitOf } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'

export interface ChartPeriod {
  key: string
  /** Short axis label ("Jun", "2026") and the full one for the tooltip ("June 2026"). */
  label: string
  title: string
  distance: number
  tracks: number
  days: number
  underwaySeconds: number
}

/** A round step for an axis up to `max`: 1, 2 or 5 × 10ⁿ, about four lines. */
export function niceStep(max: number): number {
  if (!(max > 0)) return 1
  const raw = max / 4
  const p = 10 ** Math.floor(Math.log10(raw))
  const f = raw / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p
}

const H = 200
const LEFT = 40
const BOTTOM = 22
const TOP = 8

/**
 * Distance per month (a year) or per year (all years): one series, so no legend; the title names
 * it. Bars with rounded tops from the baseline, hairline grid, hover tooltip with the period's
 * numbers. The table below the chart (StatsPage) holds the same numbers for reading.
 */
export function DistanceChart({ periods, title }: { periods: ChartPeriod[]; title: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const titleId = useId()
  // drawn at the plot's real width, so text and bars keep their size on any screen
  const plot = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(640)
  useEffect(() => {
    const el = plot.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry!.contentRect.width)
      if (width > 0) setW(width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const values = periods.map((p) => toDisplay('distance', p.distance))
  const step = niceStep(Math.max(...values, 0))
  const top = Math.max(step, Math.ceil(Math.max(...values, 0) / step) * step)
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  const plotW = W - LEFT
  const plotH = H - BOTTOM - TOP
  const slot = plotW / Math.max(1, periods.length)
  const barW = Math.max(4, Math.min(36, slot - 2 * Math.max(2, slot * 0.18)))
  // month names shortened to their first letter when there is no room
  const narrow = slot < 34
  const y = (v: number) => TOP + plotH - (v / top) * plotH
  const number = new Intl.NumberFormat(formatLocale(), { maximumFractionDigits: step < 1 ? 1 : 0 })
  const shown = hover === null ? null : periods[hover]

  return (
    <figure className="stats-chart" aria-labelledby={titleId}>
      <figcaption id={titleId} className="stats-chart-title">
        {title} <span className="muted">({unitOf('distance')})</span>
      </figcaption>
      <div className="stats-chart-plot" ref={plot}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('stats.chartLabel', { title })} onMouseLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line className="stats-grid" x1={LEFT} x2={W} y1={y(v)} y2={y(v)} />
              <text className="stats-axis" x={LEFT - 6} y={y(v)} dy="0.32em" textAnchor="end">
                {number.format(v)}
              </text>
            </g>
          ))}
          {periods.map((p, i) => {
            const x = LEFT + i * slot + (slot - barW) / 2
            const h = (values[i]! / top) * plotH
            const r = Math.min(4, barW / 2, h)
            const base = TOP + plotH
            return (
              <g key={p.key}>
                {h > 0 ? (
                  // rounded at the data end only, square on the baseline
                  <path
                    className={`stats-bar${hover === i ? ' stats-bar-hover' : ''}`}
                    d={`M${x},${base} V${base - h + r} Q${x},${base - h} ${x + r},${base - h} H${x + barW - r} Q${x + barW},${base - h} ${x + barW},${base - h + r} V${base} Z`}
                  />
                ) : null}
                <text className="stats-axis" x={x + barW / 2} y={H - 6} textAnchor="middle">
                  {narrow ? p.label.slice(0, 1) : p.label}
                </text>
                {/* hit target: the whole column, bigger than the bar */}
                <rect x={LEFT + i * slot} y={TOP} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            )
          })}
        </svg>
        {shown ? (
          <div
            className="stats-tooltip"
            role="status"
            // centred over the bar; near an edge it grows inwards, so it never leaves the chart
            style={
              hover! < periods.length / 4
                ? { left: `${LEFT + hover! * slot}px` }
                : hover! >= (periods.length * 3) / 4
                  ? { right: `${W - LEFT - (hover! + 1) * slot}px` }
                  : { left: `${LEFT + (hover! + 0.5) * slot}px`, transform: 'translateX(-50%)' }
            }
          >
            <strong>{shown.title}</strong>
            <span>{formatDistance(shown.distance)}</span>
            <span className="muted">
              {tn('count.tracks', shown.tracks)} · {tn('stats.days', shown.days)} · {formatDuration(shown.underwaySeconds)}
            </span>
          </div>
        ) : null}
      </div>
    </figure>
  )
}
