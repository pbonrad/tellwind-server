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
