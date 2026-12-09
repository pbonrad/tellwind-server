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

/** No upload for longer than this (ms) → boat status "offline". */
export const OFFLINE_AFTER = 30 * 60_000

/** Home harbour (owner's decision: fixed, about a harbour's size): ends of tracks within it are marked. */
export const HOME_RADIUS = 300 // m
/** Within the home harbour only faster than this counts as moving (berthing is mooring, not sailing). */
export const HOME_MOVING_SOG = 2 * KNOT
