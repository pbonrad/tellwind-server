import { measure } from '../format/units.ts'
import { t } from '../i18n/index.ts'

/**
 * Apparent wind instrument: the boat seen from above, bow up. Arrows on the rim show where the wind comes from
 * (angle relative to the bow; Signal K: negative = port): A the apparent, T the true wind (owner's wishes 2026-12-20
 * and 2026-12-23). Red/green arcs mark the close-hauled sectors (port/starboard), the centre shows the apparent wind speed.
 */

const R = 100 // dial radius
const deg = (rad: number) => (rad * 180) / Math.PI

/** Point on a circle of radius r at `angle` degrees clockwise from the bow (top). */
export function polar(angle: number, r: number): { x: number; y: number } {
  const a = ((angle - 90) * Math.PI) / 180
  // `+ 0` turns -0 into 0
  return { x: Number((r * Math.cos(a)).toFixed(3)) + 0, y: Number((r * Math.sin(a)).toFixed(3)) + 0 }
}

/** SVG arc path from angle a to b (degrees clockwise from the bow) on radius r. */
export function arc(a: number, b: number, r: number): string {
  const p = polar(a, r)
  const q = polar(b, r)
  const large = Math.abs(b - a) > 180 ? 1 : 0
  const sweep = b > a ? 1 : 0
  return `M ${p.x} ${p.y} A ${r} ${r} 0 ${large} ${sweep} ${q.x} ${q.y}`
}

/** Angle on the dial (degrees, -180…180, clockwise from the bow) for a Signal K wind angle. */
export const dialAngle = (rad: number) => ((((deg(rad) + 180) % 360) + 360) % 360) - 180

const TICKS = Array.from({ length: 36 }, (_, i) => i * 10)
const LABELS = [30, 60, 90, 120, 150]

const sideOf = (a: number) => (a < 0 ? t('wind.port') : a > 0 ? t('wind.starboard') : '')

/** An arrow on the rim, its tip at the angle, with its letter (owner's wish 2026-12-23), upright wherever the wind comes from. */
function Mark({ className, angle, letter }: { className: string; angle: number; letter: string }) {
  const p = polar(angle, R + 6) // where the arrow is wide enough for it
  return (
    <g className={className}>
      <path transform={`rotate(${angle.toFixed(1)})`} d={`M 0 ${-R + 10} L 12 ${-R - 18} L 0 ${-R - 12} L -12 ${-R - 18} Z`} />
      <text x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central">
        {letter}
      </text>
    </g>
  )
}

export function WindDial({ angle, speed, trueAngle = null }: { angle: number | null; speed: number | null; trueAngle?: number | null }) {
  const aws = measure('windSpeed', speed) // one decimal, like every wind value
  const a = angle === null ? null : dialAngle(angle)
  const tw = trueAngle === null ? null : dialAngle(trueAngle)
  const label =
    (a === null
      ? t('wind.noData')
      : t('wind.dialLabel', { angle: Math.abs(Math.round(a)), side: sideOf(a), speed: `${aws.value} ${aws.unit}` })) +
    (tw === null ? '' : t('wind.dialTrue', { angle: Math.abs(Math.round(tw)), side: sideOf(tw) }))

  return (
    <svg className="wind-dial" viewBox="-120 -120 240 240" role="img" aria-label={label}>
      <circle className="dial-face" r={R + 14} />
      <circle className="dial-ring" r={R} />
      {/* close-hauled sectors: port red, starboard green */}
      <path className="dial-port" d={arc(-60, -20, R - 6)} />
      <path className="dial-starboard" d={arc(20, 60, R - 6)} />
      {TICKS.map((tick) => {
        const major = tick % 30 === 0
        const p = polar(tick, R)
        const q = polar(tick, R - (major ? 12 : 6))
        return <line key={tick} className={major ? 'dial-tick major' : 'dial-tick'} x1={p.x} y1={p.y} x2={q.x} y2={q.y} />
      })}
      {LABELS.flatMap((l) =>
        [l, -l].map((v) => {
          const p = polar(v, R - 24)
          return (
            <text key={v} className="dial-label" x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central">
              {l}
            </text>
          )
        }),
      )}
      {(() => {
        const p = polar(180, R - 24)
        return (
          <text className="dial-label" x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central">
            180
          </text>
        )
      })()}
      {/* the boat, bow up */}
      <path className="dial-boat" d="M 0 -46 C 14 -30 16 -6 13 30 L -13 30 C -16 -6 -14 -30 0 -46 Z" />
      {/* true and apparent wind: arrows on the rim, pointing in (apparent on top) */}
      {tw !== null ? <Mark className="dial-true" angle={tw} letter={t('wind.markTrue')} /> : null}
      {a !== null ? <Mark className="dial-pointer" angle={a} letter={t('wind.markApparent')} /> : null}
      <text className="dial-value" x="0" y="2" textAnchor="middle" dominantBaseline="central">
        {aws.value}
      </text>
      <text className="dial-unit" x="0" y="22" textAnchor="middle" dominantBaseline="central">
        {t('wind.aws')} {aws.unit}
      </text>
    </svg>
  )
}
