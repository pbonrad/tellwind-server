/** Track detection thresholds. Raw SI units like the stored data. */
export interface TrackParams {
  /** A snapshot is "moving" when SOG exceeds this (m/s) … */
  movingSog: number
  /** … or the boat moved more than this (m) since the previous snapshot. */
  movingDistance: number
  /** Moving snapshots further apart than this (ms) belong to different tracks (stop or data gap). */
  maxGap: number
  /** Shorter tracks are noise (GPS jumps, shifting berth) and dropped (m). */
  minDistance: number
}

export const KNOT = 1852 / 3600 // m/s

export const DEFAULT_TRACK_PARAMS: TrackParams = {
  movingSog: 0.5 * KNOT,
  movingDistance: 100,
  maxGap: 30 * 60_000,
  minDistance: 0.25 * 1852,
}

/**
 * No upload for longer than this (ms) → boat status "offline". Used for phones (no fixed rhythm) and boats
 * without records; Signal K boats go by their own interval, see `offlineAfter`.
 */
export const OFFLINE_AFTER = 30 * 60_000
/** Least slack after a Signal K boat's expected next upload before it counts as offline (ms). */
export const OFFLINE_SLACK = 5 * 60_000
/** No Signal K boat counts as offline sooner (ms): with a record per minute under way, the next one may come 5 min after it has stopped. */
export const OFFLINE_LEAST = 10 * 60_000

/**
 * How long a boat may stay silent before it is offline (ms). The plugin uploads one record per interval, also
 * while moored, so a Signal K boat is offline once one interval plus max(interval, OFFLINE_SLACK) has passed:
 * 10 min at the default 5 min and below it (`OFFLINE_LEAST`), 120 min at 60 min. Without a known interval (phones, no records) OFFLINE_AFTER.
 */
export function offlineAfter(intervalSeconds: number | null): number {
  if (!intervalSeconds || intervalSeconds <= 0) return OFFLINE_AFTER
  const interval = intervalSeconds * 1000
  return Math.max(OFFLINE_LEAST, interval + Math.max(interval, OFFLINE_SLACK))
}

/** A boat that has stopped is moored after this long (ms; owner, 2027-01-01): one record of the default interval, or five of a minute. */
export const SETTLE = 5 * 60_000
/** Near a lock or an opening bridge it may be waiting, for this long (ms): a longer stop splits the track (`maxGap`). */
export const WAIT_MOST = DEFAULT_TRACK_PARAMS.maxGap
/** Near (m): a first guess, to be checked with the first sails. */
export const WAIT_NEAR_M = 300

/** Home harbour (owner's decision: fixed, about a harbour's size): ends of tracks within it are marked. */
export const HOME_RADIUS = 300 // m
/** Within the home harbour only faster than this counts as moving (berthing is mooring, not sailing). */
export const HOME_MOVING_SOG = 2 * KNOT
