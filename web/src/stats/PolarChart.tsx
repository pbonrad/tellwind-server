import { useEffect, useId, useRef, useState } from 'react'
import type { Polar } from '../api/schema.gen.ts'
import { formatLocale, formatSpeed, formatWindSpeed, toDisplay, unitOf } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { niceStep } from './DistanceChart.tsx'

type Curve = Polar['curves'][number]

const DEG = 180 / Math.PI
const deg = (rad: number) => `${Math.round(rad * DEG)}°`
const PAD = 28 // room for the angle labels around the half circle
/** Neighbouring points further apart than this are not joined: no line where there is no data. */
const MAX_GAP = (20 * Math.PI) / 180

/** A curve's points in runs without gaps (each run drawn as one line, a run of one as a dot). */
export function runsOf<P extends { angle: number }>(points: P[]): P[][] {
  const runs: P[][] = []
  for (const p of points) {
    const run = runs.at(-1)
    if (run && p.angle - run.at(-1)!.angle <= MAX_GAP + 1e-9) run.push(p)
    else runs.push([p])
  }
  return runs
}

/**
 * Colour of curve `i` of `count`: one hue, from the series colour (lightest wind) towards the
 * text colour (strongest), so stronger wind has more contrast on light and dark backgrounds alike.
 */
export function curveColor(i: number, count: number): string {
  const share = count <= 1 ? 100 : Math.round(100 - (65 * i) / (count - 1))
  return `color-mix(in oklab, var(--series-1) ${share}%, var(--text))`
}

/**
 * Where each curve's wind speed is written: just outside one end of the curve (the downwind end
 * first, else the upwind end), skipping places taken by an earlier label. `xy(i)` gives a curve's
 * two ends in px; returns the label position per curve, or null when both ends are taken.
 */
export function placeLabels(ends: Array<Array<readonly [number, number]>>): Array<readonly [number, number] | null> {
  const taken: Array<readonly [number, number]> = []
  return ends.map((candidates) => {
    const free = candidates.find(([x, y]) => taken.every(([tx, ty]) => Math.abs(tx - x) > 34 || Math.abs(ty - y) > 14))
    if (free) taken.push(free)
    return free ?? null
  })
}

/** x, y of a speed `r` (px) at true wind angle `a` (rad): wind from the top, the angle clockwise. */
const at = (cx: number, cy: number, r: number, a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)] as const

/**
 * The polar diagram: a half circle (0° = head to wind at the top, 180° at the bottom), boat speed
 * as the distance from the centre, one line per true wind speed. The best angles up- and downwind
 * are marked. Hover shows the nearest point; the legend names the wind speeds; the table below
 * (PolarTable) holds the same numbers.
 */
export function PolarChart({ polar }: { polar: Polar }) {
  const titleId = useId()
  const plot = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(480)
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
  const [hover, setHover] = useState<{ curve: number; point: number } | null>(null)
  const [focus, setFocus] = useState<number | null>(null) // a wind speed picked in the legend

  const curves = polar.curves
  const max = Math.max(...curves.flatMap((c) => c.points.map((p) => toDisplay('speed', p.speed))), 0)
  const step = niceStep(max)
  const top = Math.max(step, Math.ceil(max / step) * step)
  const cx = PAD + 4
  const R = Math.max(80, Math.min(250, W - cx - 44))
  const cy = PAD + R
  const H = 2 * R + 2 * PAD
  const svgW = cx + R + 44 // the half circle and its angle labels
  const r = (speedSi: number) => (toDisplay('speed', speedSi) / top) * R
  const number = new Intl.NumberFormat(formatLocale(), {
    maximumFractionDigits: step < 1 ? 1 : 0,
  })
  const rings = Array.from({ length: Math.round(top / step) }, (_, i) => (i + 1) * step)
  const active = hover?.curve ?? focus

  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const mx = e.clientX - box.left
    const my = e.clientY - box.top
    let best: { curve: number; point: number; d: number } | null = null
    curves.forEach((c, ci) =>
      c.points.forEach((p, pi) => {
        const [x, y] = at(cx, cy, r(p.speed), p.angle)
        const d = Math.hypot(x - mx, y - my)
        if (d < 24 && (!best || d < best.d)) best = { curve: ci, point: pi, d }
      }),
    )
    setHover(
      best
        ? {
            curve: (best as { curve: number }).curve,
            point: (best as { point: number }).point,
          }
        : null,
    )
  }
  const shown = hover
    ? {
        curve: curves[hover.curve]!,
        point: curves[hover.curve]!.points[hover.point]!,
      }
    : null
  // the wind speed at an end of each line, so the lines can be told apart without the legend
  const labels = placeLabels(
    curves.map((c) => {
      const byAngle = [c.points.at(-1)!, c.points[0]!]
      return byAngle.map((p) => at(cx, cy, r(p.speed) + 14, p.angle))
    }),
  )
  const shownXY = shown ? at(cx, cy, r(shown.point.speed), shown.point.angle) : null

  return (
    <figure className="stats-chart polar" aria-labelledby={titleId}>
      <figcaption id={titleId} className="stats-chart-title">
        {t('polar.chartTitle')} <span className="muted">({unitOf('speed')})</span>
      </figcaption>
      <div className="polar-body">
        <div className="stats-chart-plot polar-plot" ref={plot}>
          <svg
            width={svgW}
            height={H}
            viewBox={`0 0 ${svgW} ${H}`}
            role="img"
            aria-label={t('polar.chartLabel', { count: String(curves.length) })}
            onMouseMove={pick}
            onMouseLeave={() => setHover(null)}
          >
            {rings.map((v) => (
              <g key={v}>
                <path
                  className="stats-grid"
                  fill="none"
                  d={`M${cx},${cy - (v / top) * R} A${(v / top) * R},${(v / top) * R} 0 0 1 ${cx},${cy + (v / top) * R}`}
                />
                <text className="stats-axis" x={cx - 4} y={cy - (v / top) * R} dy="0.32em" textAnchor="end">
                  {number.format(v)}
                </text>
              </g>
            ))}
            {Array.from({ length: 7 }, (_, i) => (i * Math.PI) / 6).map((a) => {
              const [x, y] = at(cx, cy, R, a)
              const [lx, ly] = at(cx, cy, R + 14, a)
              return (
                <g key={a}>
                  <line className="stats-grid" x1={cx} y1={cy} x2={x} y2={y} />
                  <text className="stats-axis" x={lx} y={ly} dy="0.32em" textAnchor={a === 0 || a === Math.PI ? 'middle' : 'start'}>
                    {deg(a)}
                  </text>
                </g>
              )
            })}
            {curves.map((c, ci) => {
              const color = curveColor(ci, curves.length)
              const runs = runsOf(c.points)
              const d = runs
                .filter((run) => run.length > 1)
                .map((run) => run.map((p, i) => `${i ? 'L' : 'M'}${at(cx, cy, r(p.speed), p.angle).join(',')}`).join(' '))
                .join(' ')
              const dim = active !== null && active !== ci
              return (
                <g key={c.tws} className={dim ? 'polar-dim' : undefined}>
                  {d ? (
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={active === ci ? 3 : 2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ) : null}
                  {runs
                    .filter((run) => run.length === 1)
                    .map(([p]) => {
                      const [x, y] = at(cx, cy, r(p!.speed), p!.angle)
                      return <circle key={p!.angle} cx={x} cy={y} r={3} fill={color} />
                    })}
                  {[c.beat, c.run].map((v, k) => {
                    if (!v) return null
                    const p = c.points.find((x) => Math.abs(x.angle - v.angle) < 1e-6)
                    if (!p) return null
                    const [x, y] = at(cx, cy, r(p.speed), p.angle)
                    return <circle key={k} className="polar-vmg" cx={x} cy={y} r={4.5} fill={color} />
                  })}
                </g>
              )
            })}
            {curves.map((c, ci) => {
              const xy = labels[ci]
              if (!xy) return null
              return (
                <text
                  key={c.tws}
                  className={`polar-label${active !== null && active !== ci ? ' polar-dim' : ''}`}
                  x={xy[0]}
                  y={xy[1]}
                  dy="0.32em"
                  textAnchor="middle"
                >
                  {formatWindSpeed(c.tws, 0)}
                </text>
              )
            })}
            {shownXY ? <circle className="polar-hover" cx={shownXY[0]} cy={shownXY[1]} r={6} /> : null}
          </svg>
          {shown && shownXY ? (
            <div
              className="stats-tooltip polar-tooltip"
              role="status"
              style={{
                left: `${Math.min(shownXY[0] + 12, Math.max(0, svgW - 150))}px`,
                top: `${Math.max(0, shownXY[1] - 30)}px`,
              }}
            >
              <strong>
                {t('polar.windOf', {
                  wind: formatWindSpeed(shown.curve.tws, 0),
                })}
              </strong>
              <span>
                {deg(shown.point.angle)} · {formatSpeed(shown.point.speed)}
              </span>
              <span className="muted">{tn('polar.intervals', shown.point.n)}</span>
            </div>
          ) : null}
        </div>
        <ul className="polar-legend" aria-label={t('polar.legend')}>
          {curves.map((c, ci) => (
            <li key={c.tws}>
              <button
                type="button"
                className={focus === ci ? 'polar-legend-item active' : 'polar-legend-item'}
                aria-pressed={focus === ci}
                onClick={() => setFocus(focus === ci ? null : ci)}
              >
                <span className="polar-swatch" style={{ background: curveColor(ci, curves.length) }} aria-hidden="true" />
                {formatWindSpeed(c.tws, 0)}
                {c.beat ? <span className="muted polar-legend-vmg">{t('polar.beatAt', { angle: deg(c.beat.angle) })}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  )
}

/** The same numbers as a table: one row per angle, one column per wind speed; best VMG angles below. */
export function PolarTable({ curves }: { curves: Curve[] }) {
  const angles = [...new Set(curves.flatMap((c) => c.points.map((p) => Math.round(p.angle * DEG))))].sort((a, b) => a - b)
  const cell = (c: Curve, angle: number) => c.points.find((p) => Math.round(p.angle * DEG) === angle)
  const vmg = (v: Curve['beat']) => (v ? `${deg(v.angle)} · ${formatSpeed(v.vmg)}` : '—')
  return (
    <div className="polar-table-wrap">
      <table className="stats-table polar-table">
        <thead>
          <tr>
            <th scope="col">{t('polar.angle')}</th>
            {curves.map((c) => (
              <th key={c.tws} scope="col">
                {formatWindSpeed(c.tws, 0)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {angles.map((a) => (
            <tr key={a}>
              <th scope="row">{a}°</th>
              {curves.map((c) => {
                const p = cell(c, a)
                return <td key={c.tws}>{p ? formatSpeed(p.speed) : ''}</td>
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t('polar.bestUpwind')}</th>
            {curves.map((c) => (
              <td key={c.tws}>{vmg(c.beat)}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{t('polar.bestDownwind')}</th>
            {curves.map((c) => (
              <td key={c.tws}>{vmg(c.run)}</td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
