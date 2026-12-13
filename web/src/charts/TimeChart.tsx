import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { useColorScheme } from '../app/theme.ts'
import { maxKey, minKey, type ChartData } from './series.ts'

export interface ChartSeries {
  key: string
  label: string
  /** CSS variable holding the series colour, e.g. `--series-1` (light/dark come from the theme). */
  colorVar: string
  /** Draw as a filled area (a light wash under the line). */
  area?: boolean
  /** Draw the interval's range (`<key>:min` … `<key>:max` in the data) as a light band around the line. */
  band?: boolean
  /** An angle drawn −180…180: the line breaks where it crosses ±180 (a gybe) instead of running across the chart. */
  wrap?: boolean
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
  /** Step between y labels for an axis up to `top` (default `yStep`, for knots); e.g. wave heights in m. */
  step?: (top: number) => number
  /**
   * Drawn behind the lines (the weather along a route): `marked` time ranges in the warning colour, the parts
   * `outside` [from, to] shaded, and dashed vertical `lines` (departure, arrival). Unix seconds.
   */
  decorate?: ChartDecoration
  /**
   * The y axis from the data's lowest and highest value (display units) instead of 0 to a round number above the
   * highest: temperatures (below 0 too), a fixed 0–100 for percentages. Labels at `step` multiples inside it.
   */
  yRange?: (min: number | null, max: number | null) => [number, number]
  /** y axis labels (default the number); e.g. a wind angle's "60 S" / "60 P". */
  formatY?: (value: number) => string
}

export interface ChartDecoration {
  lines?: number[]
  outside?: [number, number]
  marked?: Array<[number, number]>
  /** CSS colour of `marked` (default `--warning`). */
  markedColor?: string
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

/** Steps for small values (wave heights in m or ft): 0.5, 1 or 2 … */
export const smallStep = (top: number) => (top <= 2 ? 0.5 : top <= 5 ? 1 : top <= 12 ? 2 : 5)

/** 0 to a round number above the data (kn): 0–6, 0–8, 0–15, 0–20 … */
export function niceMax(max: number | null, stepOf: (top: number) => number = yStep): number {
  if (max === null || !Number.isFinite(max) || max <= 0) return stepOf(0) * 2
  const step = stepOf(max)
  const top = Math.max(step, Math.ceil(max / step) * step)
  return max > top * 0.95 ? top + step : top // keep the line off the top edge
}

/**
 * Time series chart (uPlot on a canvas): thin lines, optional area wash, hairline grid, y from 0
 * in knots, crosshair shared with charts of the same `syncKey`. Rebuilt when the theme or the
 * series change; data updates go in place.
 */
export function TimeChart({ data, series, range, height = 150, syncKey, onHover, label, formatX, step = yStep, decorate, yRange, formatY }: TimeChartProps) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | undefined>(undefined)
  const scheme = useColorScheme()
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const formatRef = useRef(formatX)
  formatRef.current = formatX
  const rangeRef = useRef(range)
  rangeRef.current = range
  const stepRef = useRef(step)
  stepRef.current = step
  const decorateRef = useRef(decorate)
  decorateRef.current = decorate
  const yRangeRef = useRef(yRange)
  yRangeRef.current = yRange
  const formatYRef = useRef(formatY)
  formatYRef.current = formatY
  const labelled = !!formatY
  const seriesKey = series.map((s) => `${s.key}:${s.colorVar}:${s.area ? 1 : 0}:${s.band ? 1 : 0}:${s.wrap ? 1 : 0}`).join('|')

  /** uPlot's columns: x, then per series its line and, with a band, its min and max edges. */
  const columns = series.flatMap((s) => (s.band ? [s.key, minKey(s.key), maxKey(s.key)] : [s.key]))
  const toAligned = (d: ChartData): uPlot.AlignedData => [d.x, ...columns.map((k) => d.y[k] ?? d.x.map(() => null))]

  // build
  useEffect(() => {
    const el = box.current
    if (!el) return
    // uPlot series indexes (x = 0) of the band edges, and the bands to fill
    const edges = new Set<number>()
    const bands: Array<{ min: number; max: number; colorVar: string }> = []
    let index = 1
    for (const s of series) {
      if (s.band) {
        bands.push({ min: index + 1, max: index + 2, colorVar: s.colorVar })
        edges.add(index + 1).add(index + 2)
        index += 3
      } else index += 1
    }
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
        // dots on the visible lines only, not on the band edges
        points: { size: (_u, i) => (edges.has(i) ? 0 : 8), width: 2 },
      },
      scales: {
        x: { time: true, range: () => rangeRef.current },
        y: { range: (_u, min, max) => yRangeRef.current?.(min, max) ?? [0, niceMax(max, stepRef.current)] },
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
          size: labelled ? 40 : 30,
          // round steps from 0: 0 2 4 6 8 / 0 5 10 15 …; with `yRange` the multiples inside it (−5 0 5 10)
          splits: (u) => {
            const top = u.scales.y?.max ?? 4
            const bottom = u.scales.y?.min ?? 0
            const step = stepRef.current(top - bottom)
            const first = Math.ceil(bottom / step - 1e-9) * step
            return Array.from({ length: Math.floor((top - first) / step + 1e-9) + 1 }, (_, i) => first + i * step)
          },
          values: (_u, splits) => splits.map((s) => formatYRef.current?.(s) ?? String(Number.isInteger(s) ? s : s.toFixed(1))),
        },
      ],
      series: [
        {},
        ...series.flatMap((s) => {
          const color = cssVar(s.colorVar)
          const line = {
            label: s.label,
            stroke: color,
            width: 2,
            fill: s.area ? withAlpha(color, 0.14) : undefined,
            points: { show: false },
            spanGaps: false,
            ...(s.wrap ? { gaps: wrapGaps } : {}),
          } satisfies uPlot.Series
          // band edges: drawn invisibly, so the band between them can be filled
          const edge = {
            stroke: 'transparent',
            width: 0,
            points: { show: false },
            spanGaps: false,
          } satisfies uPlot.Series
          return s.band ? [line, { ...edge, label: `${s.label} min` }, { ...edge, label: `${s.label} max` }] : [line]
        }),
      ],
      bands: bands.map((b) => ({
        series: [b.max, b.min] as [number, number],
        fill: withAlpha(cssVar(b.colorVar), 0.16),
      })),
      hooks: {
        setCursor: [(u) => onHoverRef.current?.(u.cursor.idx ?? null)],
        // behind everything else: shaded parts, marked ranges, dashed lines
        drawClear: [(u) => drawDecoration(u, decorateRef.current)],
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
  }, [scheme, seriesKey, height, syncKey, labelled])

  // data
  useEffect(() => {
    plot.current?.setData(toAligned(data))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, range[0], range[1], decorate])

  return <div ref={box} className="time-chart" role="img" aria-label={label} />
}

/** Gaps where an angle jumps by more than half the circle between two points (−175° → 175°: across dead astern). */
const wrapGaps: uPlot.Series.GapsRefiner = (u, seriesIdx, idx0, idx1, nullGaps) => {
  const xs = u.data[0]
  const ys = u.data[seriesIdx]!
  const gaps: uPlot.Series.Gaps = [...nullGaps]
  for (let i = idx0 + 1; i <= idx1; i++) {
    const a = ys[i - 1]
    const b = ys[i]
    if (a == null || b == null || Math.abs(b - a) <= 180) continue
    gaps.push([Math.round(u.valToPos(xs[i - 1]!, 'x', true)), Math.round(u.valToPos(xs[i]!, 'x', true))])
  }
  return gaps.sort((p, q) => p[0] - q[0])
}

/** The decoration on uPlot's canvas, inside the plot area (canvas pixels). */
function drawDecoration(u: uPlot, d: ChartDecoration | undefined) {
  if (!d) return
  const { left, top, width, height } = u.bbox
  const x = (v: number) => Math.min(left + width, Math.max(left, u.valToPos(v, 'x', true)))
  const ctx = u.ctx
  ctx.save()
  if (d.outside) {
    ctx.fillStyle = withAlpha(cssVar('--muted').startsWith('#') ? cssVar('--muted') : '#64748b', 0.1)
    const [a, b] = [x(d.outside[0]), x(d.outside[1])]
    if (a > left) ctx.fillRect(left, top, a - left, height)
    if (b < left + width) ctx.fillRect(b, top, left + width - b, height)
  }
  if (d.marked?.length) {
    ctx.fillStyle = withAlpha(d.markedColor ?? cssVar('--warning'), 0.22)
    for (const [from, to] of d.marked) ctx.fillRect(x(from), top, Math.max(2, x(to) - x(from)), height)
  }
  if (d.lines?.length) {
    ctx.strokeStyle = cssVar('--muted')
    ctx.lineWidth = Math.max(1, devicePixelRatio)
    ctx.setLineDash([4 * devicePixelRatio, 3 * devicePixelRatio])
    for (const v of d.lines) {
      const px = Math.round(x(v)) + 0.5
      ctx.beginPath()
      ctx.moveTo(px, top)
      ctx.lineTo(px, top + height)
      ctx.stroke()
    }
  }
  ctx.restore()
}
