import { haversine, type LatLon } from './geo.ts'
import { HOME_MOVING_SOG, HOME_RADIUS, type TrackParams } from './params.ts'

export interface TrackPoint extends LatLon {
  ts: number // ms since epoch
  sog: number | null // m/s
  /** Inside a range that detection must leave alone (a locked track, or a track outside the rebuild). */
  protected?: boolean
}

export interface DetectedTrack {
  /** Indexes into the points array, inclusive. */
  start: number
  end: number
  distance: number
  /** False if the boat may still be under way (the last point is the boat's latest and moving). */
  ended: boolean
}

/** Within the home harbour's radius. */
export const atHome = (p: LatLon, home: LatLon | null | undefined): boolean => !!home && haversine(p, home) <= HOME_RADIUS

/**
 * Moving: fast enough, or moved far enough since the previous positioned snapshot. In the home
 * harbour (this and the previous snapshot within its radius) only faster than HOME_MOVING_SOG:
 * berthing and moving to another berth there are mooring.
 */
export function movingFlags(points: TrackPoint[], params: TrackParams, home?: LatLon | null): boolean[] {
  return points.map((p, i) => {
    if (atHome(p, home) && (i === 0 || atHome(points[i - 1]!, home))) return p.sog !== null && p.sog > HOME_MOVING_SOG
    if (p.sog !== null && p.sog > params.movingSog) return true
    return i > 0 && haversine(points[i - 1]!, p) > params.movingDistance
  })
}

/**
 * Splits a time-ordered series of positioned snapshots into tracks.
 *
 * Moving snapshots closer together than `maxGap` form one track (short stops, e.g. at a lock,
 * stay inside it). The stationary snapshot just before the first moving one (departure) and
 * the one just after the last (arrival) are included when they are within `maxGap`.
 * Protected points are skipped and end a track. Tracks shorter than `minDistance` are dropped,
 * and so are moves that stay within the home harbour (`opts.home`).
 *
 * `firstIndex` lets the caller pass a leading context point (index 0) that only serves as the
 * "previous position" for the first real point; points before `firstIndex` never join a track.
 */
export function detectTracks(
  points: TrackPoint[],
  params: TrackParams,
  opts: { firstIndex?: number; isLatest?: boolean; now?: number; home?: LatLon | null } = {},
): DetectedTrack[] {
  const firstIndex = opts.firstIndex ?? 0
  const moving = movingFlags(points, params, opts.home)
  const clusters: Array<[number, number]> = []
  let current: [number, number] | undefined

  for (let i = firstIndex; i < points.length; i++) {
    const p = points[i]!
    if (p.protected) {
      if (current) clusters.push(current)
      current = undefined
      continue
    }
    if (!moving[i]) continue
    if (current && p.ts - points[current[1]]!.ts <= params.maxGap) {
      current[1] = i
    } else {
      if (current) clusters.push(current)
      current = [i, i]
    }
  }
  if (current) clusters.push(current)

  const usable = (i: number) => i >= firstIndex && i < points.length && !points[i]!.protected
  const tracks: DetectedTrack[] = []
  let previousEnd = -1
  for (const [firstMoving, lastMoving] of clusters) {
    let start = firstMoving
    const before = firstMoving - 1
    if (usable(before) && before > previousEnd && points[firstMoving]!.ts - points[before]!.ts <= params.maxGap) {
      start = before
    }
    let end = lastMoving
    const after = lastMoving + 1
    if (usable(after) && points[after]!.ts - points[lastMoving]!.ts <= params.maxGap) end = after

    let distance = 0
    for (let i = start + 1; i <= end; i++) distance += haversine(points[i - 1]!, points[i]!)
    if (end === start || distance < params.minDistance) continue
    // a move that never left the home harbour (to the fuel dock, another berth) is no track
    if (opts.home && points.slice(start, end + 1).every((p) => atHome(p, opts.home))) continue

    const hasLaterPoint = lastMoving < points.length - 1
    const stale = opts.now !== undefined && opts.now - points[lastMoving]!.ts > params.maxGap
    const ended = hasLaterPoint || opts.isLatest === false || stale
    tracks.push({ start, end, distance, ended })
    previousEnd = end
  }
  return tracks
}
