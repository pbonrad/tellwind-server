import { haversine, type LatLon } from '../tracks/geo.ts'

const NM = 1852

/** A route leads past the boat, and gives numbers and a line, up to this distance (m). */
export const NEAR_ROUTE = 5 * NM
/** Parts of a route this much (m) farther away than its nearest point count as passing the same spot. */
const SAME_SPOT = NM / 2
/** The boat has arrived within this distance (m) of the route's end, less on short routes. */
const ARRIVAL_RADIUS = NM
/** Slower than this (m/s, 1 kn), an ETA would mean nothing. */
export const MIN_SPEED = NM / 3600

const RAD = Math.PI / 180
const METRES_PER_DEGREE = 111_195

export const arrivalRadius = (routeLength: number) => Math.min(ARRIVAL_RADIUS, Math.max(300, routeLength / 4))

export interface OnRoute {
  /** From the boat to the nearest point of the route (m). */
  offset: number
  /** From the route's start to that point, along the route (m). */
  along: number
  /** From the boat to that point and along the route to its end (m). */
  remaining: number
  /** The way still ahead, [lon, lat]: the boat, the nearest point, the rest of the route. */
  line: number[][]
}

interface Candidate {
  index: number
  offset: number
  along: number
  point: LatLon
}

/**
 * Where the boat is on a route ([lon, lat] points in the direction sailed). Where the route passes the same
 * spot more than once (round trips, out and back the same way), the pass closest to `expected` counts:
 * how far along the route (m) the boat should be after what it has sailed. `length`: the route's length as
 * stored, so all numbers shown agree.
 */
export function locate(route: number[][], boat: LatLon, expected: number, length?: number): OnRoute {
  const points = route.map(([lon, lat]) => ({ lat: lat!, lon: lon! }))
  const cos = Math.cos(boat.lat * RAD)
  // metres east and north of the boat, flat: exact enough as far as anything is decided by it
  const flat = points.map((p) => ({
    x: ((((p.lon - boat.lon) % 360) + 540) % 360 - 180) * cos * METRES_PER_DEGREE,
    y: (p.lat - boat.lat) * METRES_PER_DEGREE,
  }))
  const candidates: Candidate[] = []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [flat[i - 1]!, flat[i]!]
    const [dx, dy] = [b.x - a.x, b.y - a.y]
    const square = dx * dx + dy * dy
    const f = square === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / square))
    const [x, y] = [a.x + f * dx, a.y + f * dy]
    const leg = haversine(points[i - 1]!, points[i]!)
    candidates.push({
      index: i,
      offset: Math.hypot(x, y),
      along: total + f * leg,
      point: { lat: boat.lat + y / METRES_PER_DEGREE, lon: ((boat.lon + x / cos / METRES_PER_DEGREE + 540) % 360) - 180 },
    })
    total += leg
  }
  const scale = length && total ? length / total : 1

  // each stretch near the boat is one pass; its nearest point stands for it
  const limit = Math.min(...candidates.map((c) => c.offset)) + SAME_SPOT
  const passes: Candidate[] = []
  let previous = -1
  for (const c of candidates) {
    if (c.offset > limit) continue
    if (c.index === previous + 1 && passes.length) {
      if (c.offset < passes[passes.length - 1]!.offset) passes[passes.length - 1] = c
    } else passes.push(c)
    previous = c.index
  }
  const best = passes.reduce((x, y) => (Math.abs(y.along * scale - expected) < Math.abs(x.along * scale - expected) ? y : x))
  return {
    offset: best.offset,
    along: best.along * scale,
    remaining: best.offset + (total - best.along) * scale,
    line: [[boat.lon, boat.lat], [best.point.lon, best.point.lat], ...route.slice(best.index)],
  }
}

/** When the boat gets there at `speed` (m/s) from where it was at `from`, with the time locks and bridges take (s); null when it is too slow to tell. */
export const etaAt = (from: Date, distance: number, speed: number | null, stops = 0): Date | null =>
  speed === null || speed < MIN_SPEED ? null : new Date(from.getTime() + (distance / speed + stops) * 1000)

/** A record under way: where it began and ended, over how long (s), and its average speed over ground (m/s). */
export interface SpeedRecord {
  from: LatLon | null
  to: LatLon | null
  seconds: number
  sog: number
}

/** This near a lock or an opening bridge (m) the boat slows down, waits and gets going again. */
const AT_STOP = 500
/** An average speed needs this much sailing (s). */
const SPEED_MIN_DATA = 10 * 60

/**
 * The average speed of `records`, without the time spent at `places`:
 * the way ahead counts its locks and bridges by themselves (owner's decision 2026-12-27; replayed on 32 sailed tracks, the ETA was
 * off by 57 instead of 74 minutes where there were any). With less than 10 minutes of sailing elsewhere all of it; null with less than that.
 */
export function averageSpeed(records: SpeedRecord[], places: LatLon[]): number | null {
  const mean = (list: SpeedRecord[]) => {
    const seconds = list.reduce((sum, r) => sum + r.seconds, 0)
    return seconds >= SPEED_MIN_DATA ? list.reduce((sum, r) => sum + r.sog * r.seconds, 0) / seconds : null
  }
  const sailing = records.filter((r) => {
    const [a, b] = [r.from ?? r.to, r.to ?? r.from]
    return !a || !b || !places.some((p) => locate([[a.lon, a.lat], [b.lon, b.lat]], p, 0).offset <= AT_STOP)
  })
  return mean(sailing) ?? mean(records)
}
