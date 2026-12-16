import { t } from '../i18n/index.ts'
/**
 * The wind's angle to the course (release 0.17, owner's decision: for route and track weather): how far off the bow
 * the wind comes, 0° = head to wind, 180° = dead astern, and from which side. Bands as the plan agreed: upwind below
 * 60°, reaching to 120°, downwind beyond. Whether the boat can sail it (its polar) is for later.
 */
export type Side = 'port' | 'starboard' | null
export type Band = 'upwind' | 'reaching' | 'downwind'

export interface PointOfSail {
  /** Degrees, 0..180. */
  angle: number
  /** The side the wind comes from; null dead ahead or dead astern. */
  side: Side
  band: Band
}

export const UPWIND_BELOW = 60
export const DOWNWIND_ABOVE = 120

/** `windFrom` (where the wind comes from) and `course` (where the boat goes) in rad; null when either is missing. */
export function pointOfSail(windFrom: number | null | undefined, course: number | null | undefined): PointOfSail | null {
  if (windFrom == null || course == null || !Number.isFinite(windFrom) || !Number.isFinite(course)) return null
  // −180..180: positive = the wind comes from the right of the bow (starboard)
  let d = (((windFrom - course) * 180) / Math.PI) % 360
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  const angle = Math.abs(d)
  const rounded = Math.round(angle)
  const side: Side = rounded === 0 || rounded === 180 ? null : d > 0 ? 'starboard' : 'port'
  return { angle, side, band: bandOf(angle) }
}

/** The band of an angle (degrees), by whole degrees as shown. */
export function bandOf(angle: number): Band {
  const a = Math.round(angle)
  return a < UPWIND_BELOW ? 'upwind' : a <= DOWNWIND_ABOVE ? 'reaching' : 'downwind'
}

/** The side of a signed angle in degrees (starboard positive): +1, −1, or 0 dead ahead or astern (by whole degrees). */
export function sideOf(signed: number): 1 | -1 | 0 {
  const a = Math.round(Math.abs(signed))
  return a === 0 || a === 180 ? 0 : signed > 0 ? 1 : -1
}

/**
 * Signed angles (degrees, starboard positive) → their size on two lines, one per side (0.17, owner's choice: 0–180 with
 * the side as colour, so the line never breaks). Where the side changes (a tack, a gybe) the new side's line starts at
 * the point before, so the two join; dead ahead or astern belong to both.
 */
export function splitBySide(signed: Array<number | null>): { port: Array<number | null>; starboard: Array<number | null> } {
  const port: Array<number | null> = signed.map(() => null)
  const starboard: Array<number | null> = signed.map(() => null)
  signed.forEach((v, i) => {
    if (v === null) return
    const side = sideOf(v)
    if (side <= 0) port[i] = Math.abs(v)
    if (side >= 0) starboard[i] = Math.abs(v)
    const prev = i > 0 ? signed[i - 1] : null
    if (prev === null || prev === undefined) return
    const before = sideOf(prev)
    if (side === -1 && before === 1) port[i - 1] = Math.abs(prev)
    if (side === 1 && before === -1) starboard[i - 1] = Math.abs(prev)
  })
  return { port, starboard }
}

/**
 * The angle of something coming from `from` (rad) to the course, "52° STBD" (0.18: PT / STBD, owner's wish; the map's wind badge on history and track maps says "starboard" in full, `BoatMap`, on purpose); null
 * where either is missing. Dead ahead or astern: no side.
 */
export function angleText(from: number | null, course: number | null): string | null {
  const p = pointOfSail(from, course)
  if (!p) return null
  return p.side ? t('topic.angle', { angle: Math.round(p.angle), side: t(p.side === 'port' ? 'topic.pt' : 'topic.stbd') }) : `${Math.round(p.angle)}°`
}

/**
 * Where a current comes from (rad), for an arrow drawn like the wind's: Signal K's `set` is where it flows to (0.18.1,
 * maintainer review C3: written four times before).
 */
export const currentFrom = (set: number | null): number | null => (set === null ? null : set + Math.PI)
