/**
 * Sunrise and sunset by the usual low-precision formula (a minute or two off), computed locally: no weather
 * call. Pure. Used by the simulator's forecast and by the route's "arrival after dark" alert (0.18).
 */

const DAY = 86_400_000
const RAD = Math.PI / 180

export interface SunDay {
  /** Unix seconds; undefined during polar day or night. */
  rise: number | undefined
  set: number | undefined
  /** Sun up (day) or down (night) all day; undefined where it rises and sets. */
  polar?: 'day' | 'night'
}

/** The sun's centre at sunrise and sunset (refraction and its radius), and at civil dawn and dusk (0.18.1). */
export const SUNSET_ALTITUDE = -0.833
export const CIVIL_ALTITUDE = -6

/**
 * Sunrise and sunset of the UTC day of `at` at a place (the solar day around that date's noon there); with
 * `altitude` CIVIL_ALTITUDE civil dawn and dusk instead.
 */
export function sunTimes(lat: number, lon: number, at: Date, altitude = SUNSET_ALTITUDE): SunDay {
  const day = Math.floor(at.getTime() / DAY) // days since 1970-01-01 (UTC)
  const n = day - 10_957 + 0.0008 // days since J2000 (2000-01-01 12:00), close enough
  const transit0 = n - lon / 360
  const m = (357.5291 + 0.98560028 * transit0) % 360
  const c = 1.9148 * Math.sin(m * RAD) + 0.02 * Math.sin(2 * m * RAD) + 0.0003 * Math.sin(3 * m * RAD)
  const lambda = (m + c + 180 + 102.9372) % 360
  const transit = 2_451_545 + transit0 + 0.0053 * Math.sin(m * RAD) - 0.0069 * Math.sin(2 * lambda * RAD)
  const decl = Math.asin(Math.sin(lambda * RAD) * Math.sin(23.44 * RAD))
  const cosH = (Math.sin(altitude * RAD) - Math.sin(lat * RAD) * Math.sin(decl)) / (Math.cos(lat * RAD) * Math.cos(decl))
  if (cosH > 1) return { rise: undefined, set: undefined, polar: 'night' }
  if (cosH < -1) return { rise: undefined, set: undefined, polar: 'day' }
  const toUnix = (jd: number) => Math.round((jd - 2_440_587.5) * 86_400)
  const h = Math.acos(cosH) / RAD / 360
  return { rise: toUnix(transit - h), set: toUnix(transit + h) }
}

/** Daylight, the twilight before sunrise or after sunset, or dark. */
export type Light = 'day' | 'sunrise' | 'sunset' | 'dark'

/** Which it is at `at`, from `darkAt` there; the twilight is the nearer of the two. */
export function lightOf(night: ReturnType<typeof darkAt>, at: number): Light {
  if (!night.dark) return 'day'
  if (night.afterDusk) return 'dark'
  return night.sunset !== null && night.sunrise !== null && night.sunrise - at < at - night.sunset ? 'sunrise' : 'sunset'
}

/** Whether the sun is below `altitude` at `at` (ms), and when it last went below it (ms; null in a polar night). */
function below(lat: number, lon: number, at: number, altitude: number): { below: boolean; since: number | null } {
  const days = [-1, 0, 1].map((d) => sunTimes(lat, lon, new Date(at + d * DAY), altitude))
  const today = days[1]!
  if (today.polar) return { below: today.polar === 'night', since: null }
  if (days.some((s) => s.rise !== undefined && s.set !== undefined && s.rise * 1000 <= at && at <= s.set * 1000)) return { below: false, since: null }
  const sets = days.flatMap((s) => (s.set !== undefined && s.set * 1000 < at ? [s.set * 1000] : []))
  return { below: true, since: sets.length ? Math.max(...sets) : null }
}

/**
 * Whether the sun is down at `at` (ms) at a place, and the last sunset before it (ms; null in a polar night or
 * when the sun is up); `afterDusk`: past civil dusk too, really dark (0.18.1, sailor review S7: half an hour after
 * sunset is still light enough to come in); `sunrise`: the next one (ms; null in a polar night). Looks at the days
 * around `at`, so a place far from Greenwich, whose solar day straddles two UTC days, comes out right.
 */
export function darkAt(lat: number, lon: number, at: number): { dark: boolean; sunset: number | null; afterDusk: boolean; sunrise: number | null } {
  const sun = below(lat, lon, at, SUNSET_ALTITUDE)
  if (!sun.below) return { dark: false, sunset: null, afterDusk: false, sunrise: null }
  const rises = [0, 1, 2].flatMap((d) => {
    const r = sunTimes(lat, lon, new Date(at + d * DAY)).rise
    return r !== undefined && r * 1000 > at ? [r * 1000] : []
  })
  return { dark: true, sunset: sun.since, afterDusk: below(lat, lon, at, CIVIL_ALTITUDE).below, sunrise: rises.length ? Math.min(...rises) : null }
}
