import { useEffect, useRef } from 'react'
import { realPointer } from './pointer.ts'
import { panGesture, panHours, type PanGesture } from './pan.ts'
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
  /**
   * Draw as bars (0.18.1, rain in the hour, owner's wish): each value a bar centred on its time, `barSeconds` × 0.8
   * wide, so the crosshair's dot sits on it (over the hour before it, the dot stood beside it: owner's wish); null
   * values draw nothing.
   */
  bars?: boolean
  /** On the right-hand axis (`TimeChartProps.right`), e.g. a chance in % next to an amount. */
  right?: boolean
  /** A faint dashed line (0.20: the model's wind beside the boat's measured one). */
  faint?: boolean
  /** Dashed: rough values that go on where better ones end. */
  dashed?: boolean
}

/** A second y axis on the right (0.18.1): a fixed range, labels at `splits` with `suffix`, no grid of its own. */
export interface RightAxis {
  range: [number, number]
  splits: number[]
  suffix: string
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
  /**
   * Index into `data.x` to put the crosshair on from outside (an alert or a table row picked, 0.18); null hides
   * it. Undefined: only the pointer moves it.
   */
  cursorAt?: number | null
  /**
   * Arrows in a band above the plot, one per whole hour of `data.x` (0.18, owner's wish after a Windy-like app):
   * thinned to every 2, 3, 6 … hours where they would crowd; grey outside `active`.
   */
  arrows?: ChartArrows
  /** The axis for series with `right` (0.18.1). */
  right?: RightAxis
  /** A bar's time span (series with `bars`), default an hour. */
  barSeconds?: number
  /**
   * Dragging the chart sideways (2026-12-19, a route's departure): whole hours the curves were dragged (left =
   * later, positive) while dragging, and once more with `done` when let go. A mouse drags when pressed, a finger when
   * swiped; a finger held still first scrubs the crosshair (`pan.ts`). Without it the chart only points.
   */
  onPan?: (hours: number, done: boolean) => void
  /**
   * Hold the y axis (2026-12-19, owner's decision): while true it keeps the scale it had before and only grows, so a
   * higher value never gets cut off but nothing rescales under a drag; when false again it settles to the data once.
   */
  holdScale?: boolean
  /**
   * Lines as a curve through every point (2026-12-26, owner's decision: a forecast's corners only marked the hours).
   * Monotone, so it never goes above or below the values. For forecasts only: measured values keep their straight lines.
   */
  smooth?: boolean
  /** A dashed horizontal line one series is measured against, e.g. the least wind to sail with. */
  limit?: ChartLimit
}

/**
 * A level drawn across the plot with its name (2026-12-27, owner's wish: the hours with too little wind were hatched,
 * which said neither what nor why). Between it and the series `key` (one with an `area`), where that lies under it, a
 * light fill; not outside the passage. In the series' colour (owner's report: in grey it looked like the departure's line).
 */
export interface ChartLimit {
  key: string
  /** In the axis's units. */
  value: number
  label: string
}

export interface ChartArrows {
  /** Per index of `data.x`: how far (rad, clockwise) a downward arrow is turned; null: none. */
  turn: Array<number | null>
  /** Unix seconds [from, to] drawn in the text colour (the passage); outside grey. */
  active?: [number, number]
}

/** The arrows' band above the plot (css px), and the least room between two arrows. */
const ARROW_BAND = 20
const ARROW_GAP = 16
/** Hours between arrows (data every hour or closer), the first that leaves `ARROW_GAP`. */
const ARROW_STEPS = [1, 2, 3, 6, 12, 24]

export interface ChartDecoration {
  lines?: number[]
  outside?: [number, number]
  marked?: Array<[number, number]>
  /**
   * Time ranges as a bar along the bottom, named, in a calm colour (`--note`): the hours of a beat (2026-12-27, owner's
   * decision; hatched over the whole height before).
   */
  noted?: Array<{ from: number; to: number; label: string }>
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
 * Bars `seconds` wide, centred on their times (2026-12-26). Not uPlot's own: they are never wider than the smallest gap
 * between any two points, and a route's timeline has points minutes apart, which left bars of 2 px.
 */
export const barPaths =
  (seconds: number): uPlot.Series.PathBuilder =>
  (u, seriesIdx, from, to) => {
    const path = new Path2D()
    const bottom = u.valToPos(0, 'y', true)
    for (let i = from; i <= to; i++) {
      const [x, v] = [u.data[0][i]!, u.data[seriesIdx]![i]]
      if (v === null || v === undefined || v <= 0) continue
      const [left, right] = [u.valToPos(x - seconds / 2, 'x', true), u.valToPos(x + seconds / 2, 'x', true)]
      const top = u.valToPos(v, 'y', true)
      path.rect(left, top, right - left, bottom - top)
    }
    return { stroke: path, fill: path }
  }

/**
 * Time series chart (uPlot on a canvas): thin lines, optional area wash, hairline grid, y from 0
 * in knots, crosshair shared with charts of the same `syncKey`. Rebuilt when the theme or the
 * series change; data updates go in place.
 */
export function TimeChart({ data, series, range, height = 150, syncKey, onHover, label, formatX, step = yStep, decorate, yRange, cursorAt, arrows, right, barSeconds = 3600, onPan, holdScale = false, smooth = false, limit }: TimeChartProps) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | undefined>(undefined)
  const scheme = useColorScheme()
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const onPanRef = useRef(onPan)
  onPanRef.current = onPan
  const holdRef = useRef(holdScale)
  holdRef.current = holdScale
  const pannable = onPan !== undefined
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
  const arrowsRef = useRef(arrows)
  arrowsRef.current = arrows
  const withArrows = arrows !== undefined
  const rightRef = useRef(right)
  rightRef.current = right
  const withRight = right !== undefined
  const limitRef = useRef(limit)
  limitRef.current = limit
  const limitKey = limit?.key
  const seriesKey = series.map((s) => `${s.key}:${s.colorVar}:${s.area ? 1 : 0}:${s.band ? 1 : 0}:${s.bars ? 1 : 0}:${s.right ? 1 : 0}`).join('|')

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
    let ready = false
    // the area under the series the limit is for, as last drawn
    let limited: Path2D | null = null
    // when a pointer (mouse, pen, finger) last really moved or pressed on the chart: the cursor follows only that.
    // While the page scrolls under a resting pointer (a tapped alert brings the charts into view), Chrome sends
    // enter, leave and mouse events without either, which moved or cleared the tapped moment (CI's phone test,
    // 2026-12-17); see `realPointer`
    const real = realPointer()
    // a press on the plot (`onPan`): undecided, a drag, a finger scrubbing or nothing (`pan.ts`)
    let gesture: PanGesture | null = null
    let span = 0
    let hours = 0
    let holdTimer: ReturnType<typeof setTimeout> | undefined
    // the y axis as last fitted to the data, and while `holdScale` the held one (only ever grows)
    let fitted: [number, number] | null = null
    let held: [number, number] | null = null
    const yScale = (min: number | null, max: number | null): [number, number] => {
      const fit = yRangeRef.current?.(min, max) ?? [0, niceMax(max, stepRef.current)]
      let r: [number, number]
      if (!holdRef.current) {
        held = null
        fitted = fit
        r = fit
      } else {
        const from = held ?? fitted ?? fit
        r = held = [Math.min(from[0], fit[0]), Math.max(from[1], fit[1])]
      }
      el.dataset.yMax = String(r[1]) // the axis's top, for the browser tests
      return r
    }
    const opts: uPlot.Options = {
      width: Math.max(200, el.clientWidth),
      height: height + (withArrows ? ARROW_BAND : 0),
      legend: { show: false },
      padding: [8 + (withArrows ? ARROW_BAND : 0), withRight ? 0 : 8, 0, 0],
      cursor: {
        sync: { key: syncKey },
        drag: { x: false, y: false, setScale: false },
        // while dragging the curves, the pointer moves no crosshair; a chart that drags leaves uPlot no press (its
        // drag start would bring the crosshair back where the drag began when new data comes in)
        bind: {
          mousemove: (_u, _targ, handler) => (e) => (gesture?.state === 'pan' ? null : handler(e)),
          mousedown: (_u, _targ, handler) => (e) => (onPanRef.current ? null : handler(e)),
          mouseup: (_u, _targ, handler) => (e) => (onPanRef.current ? null : handler(e)),
        },
        // dots on the visible lines only, not on the band edges
        points: { size: (_u, i) => (edges.has(i) ? 0 : 8), width: 2 },
      },
      scales: {
        x: { time: true, range: () => rangeRef.current },
        y: { range: (_u, min, max) => yScale(min, max) },
        ...(withRight ? { y2: { range: () => rightRef.current?.range ?? [0, 100] } } : {}),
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
          // round steps from 0: 0 2 4 6 8 / 0 5 10 15 …; with `yRange` the multiples inside it (−5 0 5 10)
          splits: (u) => {
            const top = u.scales.y?.max ?? 4
            const bottom = u.scales.y?.min ?? 0
            const step = stepRef.current(top - bottom)
            const first = Math.ceil(bottom / step - 1e-9) * step
            return Array.from({ length: Math.floor((top - first) / step + 1e-9) + 1 }, (_, i) => first + i * step)
          },
          values: (_u, splits) => splits.map((s) => String(Number.isInteger(s) ? s : s.toFixed(1))),
        },
        // the second scale's labels on the right, with their unit (two axes need telling apart); the grid stays the
        // left axis's
        ...(withRight
          ? [
              {
                scale: 'y2',
                side: 1,
                stroke: text,
                font,
                grid: { show: false },
                ticks: { show: false },
                size: 40,
                splits: () => rightRef.current?.splits ?? [],
                values: (_u: uPlot, splits: number[]) => splits.map((s) => `${s} ${rightRef.current?.suffix ?? ''}`.trim()),
              } satisfies uPlot.Axis,
            ]
          : []),
      ],
      series: [
        {},
        ...series.flatMap((s) => {
          const color = cssVar(s.colorVar)
          const line: uPlot.Series = {
            label: s.label,
            stroke: color,
            width: 2,
            fill: s.area ? withAlpha(color, 0.14) : undefined,
            points: { show: false },
            spanGaps: false,
            ...(s.right ? { scale: 'y2' } : {}),
            // not on whole pixels: between points minutes apart the rounding would make the curve wobble
            ...(smooth && !s.bars ? { paths: uPlot.paths.spline!(), pxAlign: 0 } : {}),
            ...(s.key === limitKey ? { paths: keepArea(smooth ? uPlot.paths.spline!() : uPlot.paths.linear!(), (area) => (limited = area)) } : {}),
            ...(s.dashed ? { dash: [6, 5] } : {}),
            ...(s.faint ? { stroke: withAlpha(color, 0.6), width: 1.5, dash: [4, 4] } : {}),
          }
          if (s.bars) {
            Object.assign(line, {
              stroke: withAlpha(color, 0.9),
              width: 1,
              fill: withAlpha(color, 0.45),
              paths: barPaths(barSeconds * 0.8),
            })
          }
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
        // not while uPlot builds itself: its first cursor (none) would clear an hour set from outside in the same
        // render (a tapped alert switching the topic)
        ready: [() => (ready = true)],
        setCursor: [(u) => (ready && real.recent() && gesture?.state !== 'pan' ? onHoverRef.current?.(u.cursor.idx ?? null) : undefined)],
        // behind everything else: shaded parts, marked ranges, dashed lines
        drawClear: [(u) => drawDecoration(u, decorateRef.current)],
        draw: [
          (u) => drawNotes(u, decorateRef.current),
          (u) => drawLimit(u, limitRef.current, limited, 1 + columns.indexOf(limitKey ?? ''), cssVar(series.find((s) => s.key === limitKey)?.colorVar ?? '--series-1'), decorateRef.current?.outside),
          (u) => drawArrows(u, arrowsRef.current),
        ],
      },
    }
    const u = new uPlot(opts, toAligned(data), el)
    plot.current = u
    const resize = new ResizeObserver(() => u.setSize({ width: Math.max(200, el.clientWidth), height: height + (withArrows ? ARROW_BAND : 0) }))
    resize.observe(el)
    const leave = () => (real.left() ? onHoverRef.current?.(null) : undefined)
    el.addEventListener('pointermove', real.saw, true)
    el.addEventListener('pointerdown', real.saw, true)
    el.addEventListener('pointerleave', leave)
    // dragging sideways (`onPan`): the crosshair hidden, whole hours reported as they change, and once more at the end
    const over = u.over
    const scrubTo = (e: PointerEvent) => u.setCursor({ left: e.clientX - over.getBoundingClientRect().left, top: over.clientHeight / 2 })
    const decide = (e: PointerEvent, state: string) => {
      if (state === 'pan' && !el.classList.contains('panning')) {
        el.classList.add('panning')
        over.setPointerCapture?.(e.pointerId)
        u.setCursor({ left: -10, top: -10 })
      } else if (state === 'scrub') scrubTo(e)
    }
    const down = (e: PointerEvent) => {
      if (!onPanRef.current || (e.pointerType === 'mouse' && e.button !== 0)) return
      gesture = panGesture(e.pointerType, e.clientX, e.clientY, e.timeStamp)
      span = rangeRef.current[1] - rangeRef.current[0]
      hours = 0
      clearTimeout(holdTimer)
      if (e.pointerType !== 'mouse') {
        // a finger held still: the crosshair where it rests, then following it
        holdTimer = setTimeout(() => {
          if (gesture?.hold(performance.now()) === 'scrub') scrubTo(e)
        }, 360)
      }
    }
    const move = (e: PointerEvent) => {
      if (!gesture) return
      const state = gesture.move(e.clientX, e.clientY, e.timeStamp)
      decide(e, state)
      if (state !== 'pan') return
      const h = panHours(gesture.dx, over.clientWidth, span)
      if (h !== hours) {
        hours = h
        onPanRef.current?.(h, false)
      }
    }
    const up = () => {
      clearTimeout(holdTimer)
      const was = gesture?.state
      gesture = null
      if (was !== 'pan') return
      el.classList.remove('panning')
      onPanRef.current?.(hours, true)
    }
    over.addEventListener('pointerdown', down)
    over.addEventListener('pointermove', move)
    over.addEventListener('pointerup', up)
    over.addEventListener('pointercancel', up)
    return () => {
      clearTimeout(holdTimer)
      over.removeEventListener('pointerdown', down)
      over.removeEventListener('pointermove', move)
      over.removeEventListener('pointerup', up)
      over.removeEventListener('pointercancel', up)
      resize.disconnect()
      el.removeEventListener('pointermove', real.saw, true)
      el.removeEventListener('pointerdown', real.saw, true)
      el.removeEventListener('pointerleave', leave)
      u.destroy()
      plot.current = undefined
    }
    // data updates are handled below; rebuild only for theme, series, size or sync changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheme, seriesKey, height, syncKey, withArrows, withRight, smooth, limitKey])

  // data
  useEffect(() => {
    plot.current?.setData(toAligned(data))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, range[0], range[1], decorate, arrows, holdScale, limit?.value, limit?.label])

  // the crosshair from outside: only when it isn't already there (the pointer's own moves come back as `cursorAt`)
  // On the next frame: a chart built in this same render (a topic switch together with the hour) sets its scales
  // in a microtask, and `valToPos` before that puts the crosshair on the last hour.
  useEffect(() => {
    const u = plot.current
    if (!u || cursorAt === undefined) return
    const frame = requestAnimationFrame(() => {
      if (plot.current !== u || (u.cursor.idx ?? null) === cursorAt) return
      const x = cursorAt === null ? undefined : data.x[cursorAt]
      if (x === undefined) u.setCursor({ left: -10, top: -10 })
      else u.setCursor({ left: u.valToPos(x, 'x'), top: u.over.clientHeight / 2 })
    })
    return () => cancelAnimationFrame(frame)
  }, [cursorAt, data])

  return <div ref={box} className={pannable ? 'time-chart pannable' : 'time-chart'} role="img" aria-label={label} />
}

/** The decoration on uPlot's canvas, inside the plot area (canvas pixels). */
/** The arrows over the plot (`ChartArrows`): in the band above it, at whole hours, or with hours between the
 * points (the forecast's 3-hour steps) at every point; thinned so they never touch. */
function drawArrows(u: uPlot, a: ChartArrows | undefined) {
  if (!a) return
  const xs = u.data[0] as number[]
  const dpr = devicePixelRatio
  const perHour = Math.abs(u.valToPos(xs[0]! + 3600, 'x') - u.valToPos(xs[0]!, 'x'))
  const stepHours = xs.length > 1 ? (xs[1]! - xs[0]!) / 3600 : 1
  let nth = 1
  while (stepHours > 1 && nth < 64 && nth * stepHours * perHour < ARROW_GAP) nth *= 2
  const every = ARROW_STEPS.find((h) => h * perHour >= ARROW_GAP) ?? 48
  const { left, top, width } = u.bbox
  const y = top - (ARROW_BAND / 2) * dpr
  const [text, muted] = [cssVar('--text'), cssVar('--muted')]
  const ctx = u.ctx
  ctx.save()
  ctx.setLineDash([]) // uPlot leaves the last series' dashes on the canvas: they broke up the arrows
  ctx.lineWidth = 1.6 * dpr
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  xs.forEach((x, i) => {
    const turn = a.turn[i]
    if (turn === null || turn === undefined) return
    const at = new Date(x * 1000)
    if (stepHours > 1) {
      if (i % nth !== 0) return
    } else if (at.getMinutes() !== 0 || at.getSeconds() !== 0 || at.getHours() % every !== 0) return // whole hours, every n
    const px = u.valToPos(x, 'x', true)
    if (px < left || px > left + width) return
    ctx.strokeStyle = a.active && (x < a.active[0] || x > a.active[1]) ? muted : text
    ctx.setTransform(1, 0, 0, 1, px, y)
    ctx.rotate(turn)
    // `WindArrow`'s shape, 12 px, pointing down before the turn
    const k = dpr
    ctx.beginPath()
    ctx.moveTo(0, -5 * k)
    ctx.lineTo(0, 4 * k)
    ctx.moveTo(-3.5 * k, 0.5 * k)
    ctx.lineTo(0, 4 * k)
    ctx.lineTo(3.5 * k, 0.5 * k)
    ctx.stroke()
  })
  ctx.restore()
}

/** A series' path builder that also hands out the area under its line. */
const keepArea =
  (build: uPlot.Series.PathBuilder, keep: (area: Path2D | null) => void): uPlot.Series.PathBuilder =>
  (u, i, from, to) => {
    const paths = build(u, i, from, to)
    keep(paths?.fill instanceof Path2D ? paths.fill : null)
    return paths
  }

/** Small words on the plot, on a rim of the surface's colour so they read over a line. */
function drawWords(ctx: CanvasRenderingContext2D, words: string, x: number, y: number, color = cssVar('--muted')) {
  ctx.font = `${11 * devicePixelRatio}px ${cssVar('--font') || 'system-ui'}`
  ctx.lineJoin = 'round'
  ctx.setLineDash([])
  ctx.lineWidth = 3 * devicePixelRatio
  ctx.strokeStyle = cssVar('--surface')
  ctx.strokeText(words, x, y)
  ctx.fillStyle = color
  ctx.fillText(words, x, y)
}

/** The decoration's `noted` hours: a bar along the bottom of the plot, its name over it where it fits. */
function drawNotes(u: uPlot, d: ChartDecoration | undefined) {
  if (!d?.noted?.length) return
  const { left, top, width, height } = u.bbox
  const dpr = devicePixelRatio
  const x = (v: number) => Math.min(left + width, Math.max(left, u.valToPos(v, 'x', true)))
  const ctx = u.ctx
  const bar = 5 * dpr
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  for (const n of d.noted) {
    const [from, to] = [x(n.from), x(n.to)]
    ctx.fillStyle = cssVar('--note')
    ctx.fillRect(from, top + height - bar, Math.max(2, to - from), bar)
    ctx.font = `${11 * dpr}px ${cssVar('--font') || 'system-ui'}`
    if (ctx.measureText(n.label).width + 4 * dpr <= to - from) drawWords(ctx, n.label, from + 4 * dpr, top + height - bar - 4 * dpr)
  }
  ctx.restore()
}

/** The limit's line and name, and the light fill between it and its series where that lies under it (`ChartLimit`). */
function drawLimit(u: uPlot, limit: ChartLimit | undefined, area: Path2D | null, series: number, color: string, inside: [number, number] | undefined) {
  if (!limit) return
  const { left, top, width, height } = u.bbox
  const dpr = devicePixelRatio
  const y = Math.round(u.valToPos(limit.value, 'y', true)) + 0.5
  if (y < top || y > top + height) return
  const ctx = u.ctx
  const x = (v: number) => Math.min(left + width, Math.max(left, u.valToPos(v, 'x', true)))
  if (area) {
    // under the limit, where the series has values, less the area under its line
    const xs = u.data[0] as number[]
    const values = u.data[series] ?? []
    const known = new Path2D()
    const [from, to] = inside ? [x(inside[0]), x(inside[1])] : [left, left + width]
    for (let i = 1; i < xs.length; i++) {
      if (values[i] == null || values[i - 1] == null) continue
      const [a, b] = [Math.max(from, x(xs[i - 1]!)), Math.min(to, x(xs[i]!))]
      if (b > a) known.rect(a, y, b - a, top + height - y)
    }
    const above = new Path2D()
    above.rect(left - width, top - height, 3 * width, 3 * height)
    above.addPath(area)
    ctx.save()
    ctx.clip(above, 'evenodd')
    ctx.fillStyle = withAlpha(color, 0.3)
    ctx.fill(known)
    ctx.restore()
  }
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = dpr
  ctx.setLineDash([6 * dpr, 4 * dpr])
  ctx.beginPath()
  ctx.moveTo(left, y)
  ctx.lineTo(left + width, y)
  ctx.stroke()
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  // at the passage's end: the hours after it may be anything
  drawWords(ctx, limit.label, (inside ? x(inside[1]) : left + width) - 4 * dpr, y - 4 * dpr, color)
  ctx.restore()
}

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
    ctx.fillStyle = withAlpha(cssVar('--warning'), 0.22)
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
