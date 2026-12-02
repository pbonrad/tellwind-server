import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { useColorScheme } from '../app/theme.ts'
import type { ChartData } from './series.ts'

export interface ChartSeries {
  key: string
  label: string
  /** CSS variable holding the series colour, e.g. `--series-1` (light/dark come from the theme). */
  colorVar: string
  /** Draw as a filled area (a light wash under the line). */
  area?: boolean
}

export interface TimeChartProps {
  data: ChartData
  series: ChartSeries[]
  /** Fixed x range (Unix seconds), so both charts and every refresh show the same window. */
  range: [number, number]
  height?: number
  /** Charts with the same key share the crosshair. */
  syncKey: string
  /** Index into `data.x` under the pointer, null when it leaves. */
  onHover?: (index: number | null) => void
  /** Accessible summary of what the chart shows. */
  label: string
  /** Formats an axis time label for this window (Unix seconds). */
  formatX: (seconds: number) => string
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/** `#rrggbb` + alpha → `rgba(...)` (canvas can't use color-mix). */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1]!, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** Step between y-axis labels for an axis up to `top` (kn): 2, 5 or 10. */
export const yStep = (top: number) => (top <= 10 ? 2 : top <= 40 ? 5 : 10)

/** 0 to a round number above the data (kn): 0–6, 0–8, 0–15, 0–20 … */
export function niceMax(max: number | null): number {
  if (max === null || !Number.isFinite(max) || max <= 0) return 4
  const step = yStep(max)
  const top = Math.max(step, Math.ceil(max / step) * step)
  return max > top * 0.95 ? top + step : top // keep the line off the top edge
}

/**
 * Time series chart (uPlot on a canvas): thin lines, optional area wash, hairline grid, y from 0
 * in knots, crosshair shared with charts of the same `syncKey`. Rebuilt when the theme or the
 * series change; data updates go in place.
 */
export function TimeChart({ data, series, range, height = 150, syncKey, onHover, label, formatX }: TimeChartProps) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | undefined>(undefined)
  const scheme = useColorScheme()
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const formatRef = useRef(formatX)
  formatRef.current = formatX
  const rangeRef = useRef(range)
  rangeRef.current = range
  const seriesKey = series.map((s) => `${s.key}:${s.colorVar}:${s.area ? 1 : 0}`).join('|')

  const toAligned = (d: ChartData): uPlot.AlignedData => [d.x, ...series.map((s) => d.y[s.key] ?? d.x.map(() => null))]

  // build
  useEffect(() => {
    const el = box.current
    if (!el) return
    const text = cssVar('--muted')
    const grid = cssVar('--border')
    const font = `11px ${cssVar('--font') || 'system-ui'}`
    const opts: uPlot.Options = {
      width: Math.max(200, el.clientWidth),
      height,
      legend: { show: false },
      padding: [8, 8, 0, 0],
      cursor: {
        sync: { key: syncKey },
        drag: { x: false, y: false, setScale: false },
        points: { size: 8, width: 2 },
      },
      scales: {
        x: { time: true, range: () => rangeRef.current },
        y: { range: (_u, _min, max) => [0, niceMax(max)] },
      },
      axes: [
        {
          stroke: text,
          font,
          grid: { stroke: grid, width: 1 },
          ticks: { show: false },
          size: 26,
          space: 64,
          values: (_u, splits) => splits.map((s) => formatRef.current(s)),
        },
        {
          stroke: text,
          font,
          grid: { stroke: grid, width: 1 },
          ticks: { show: false },
          size: 30,
          // round steps from 0: 0 2 4 6 8 / 0 5 10 15 …
          splits: (u) => {
            const top = u.scales.y?.max ?? 4
            const step = yStep(top)
            return Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step)
          },
          values: (_u, splits) => splits.map((s) => String(Math.round(s))),
        },
      ],
      series: [
        {},
        ...series.map((s) => {
          const color = cssVar(s.colorVar)
          return {
            label: s.label,
            stroke: color,
            width: 2,
            fill: s.area ? withAlpha(color, 0.14) : undefined,
            points: { show: false },
            spanGaps: false,
          } satisfies uPlot.Series
        }),
      ],
      hooks: {
        setCursor: [(u) => onHoverRef.current?.(u.cursor.idx ?? null)],
      },
    }
    const u = new uPlot(opts, toAligned(data), el)
    plot.current = u
    const resize = new ResizeObserver(() => u.setSize({ width: Math.max(200, el.clientWidth), height }))
    resize.observe(el)
    const leave = () => onHoverRef.current?.(null)
    el.addEventListener('pointerleave', leave)
    return () => {
      resize.disconnect()
      el.removeEventListener('pointerleave', leave)
      u.destroy()
      plot.current = undefined
    }
    // data updates are handled below; rebuild only for theme, series, size or sync changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheme, seriesKey, height, syncKey])

  // data
  useEffect(() => {
    plot.current?.setData(toAligned(data))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, range[0], range[1]])

  return <div ref={box} className="time-chart" role="img" aria-label={label} />
}
