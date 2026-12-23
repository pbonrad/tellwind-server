import { COG_MIN_SOG, summariseCircular, summariseLinear } from '../aggregate.ts'
import type { IntervalRecord } from '../records.ts'
import { bearing } from '../sim/voyage.ts'
import { haversine } from '../tracks/geo.ts'
import { classifyOutliers, DEFAULT_OUTLIER_PARAMS, type OutlierParams } from '../tracks/outliers.ts'
import type { ImportPoint } from './parse.ts'

export interface PrepareOptions {
  from?: Date
  to?: Date
  /**
   * Keep at most one point per this many seconds; 0 = every point. Unset: chosen from the file's
   * spacing (DENSE_MIN_INTERVAL for files with points closer than that, else every point).
   */
  minIntervalSeconds?: number
  /** Speed is derived across gaps up to this long; unset: by the file's spacing (see MIN_DERIVE_GAP_SECONDS). */
  maxGapSeconds?: number
  now?: Date
  outliers?: OutlierParams
}

export type PreparedRecord = IntervalRecord & { outlier: boolean }

export interface PreparedImport {
  records: PreparedRecord[]
  counts: {
    inFile: number
    invalid: number
    outsideRange: number
    /** Points dropped by `minIntervalSeconds`. */
    thinned: number
    /** Records that would be imported. */
    kept: number
    /** Positions that are GPS glitches: left out of the records. */
    outliers: number
  }
  /** How the file's points are spaced and what that chose. */
  spacing: {
    /** Median seconds between consecutive points (before thinning); null with fewer than 2. */
    typicalSeconds: number | null
    /** Speed is derived across gaps up to this many seconds. */
    maxGapSeconds: number
    /** The thinning applied (0 = every point). */
    minIntervalSeconds: number
    /** True when the thinning was chosen automatically (dense file, no option given). */
    autoThinned: boolean
  }
}

/**
 * Speed is derived across gaps up to max(MIN_DERIVE_GAP, GAP_FACTOR × the file's typical spacing);
 * longer gaps count as "tracker off" and give no speed. Files differ (a phone every second, a
 * tracker every 4 or 20 minutes), so the limit follows each file's own rhythm.
 */
export const MIN_DERIVE_GAP_SECONDS = 15 * 60
export const GAP_FACTOR = 3
/** Files with points closer than this (s) are thinned to it by default: GPS jitter of a few metres
 * between points a second apart would look like knots of speed. */
export const DENSE_MIN_INTERVAL = 10
const MIN_TS = Date.UTC(2000, 0, 1)

/**
 * Turns read GPS points into records (schemaVersion 2), one per point at the point's own time, so
 * the file's timestamps and positions stay as they are. A record covers the stretch from the
 * previous point to its own (`intervalSeconds` = `samples` = the seconds between them):
 * - position: the point;
 * - SOG `{avg, min, max, n}` = distance ÷ time from the previous point (one measurement, so
 *   avg = min = max), COG `{mean, spread: 0, n}` = the bearing from it (none below 0.15 m/s, like
 *   the plugin);
 * - the first point, and the first after a longer gap (tracker off; see MIN_DERIVE_GAP_SECONDS):
 *   position only, `intervalSeconds` 1, `samples` 0.
 * Dense files are thinned (see DENSE_MIN_INTERVAL) unless `minIntervalSeconds` says otherwise.
 * GPS glitches are left out. Speeds in files are never used (units vary). Tellwind exports already
 * hold records and are taken as they are (inside the time range).
 */
export function prepareImport(points: ImportPoint[], skipped: number, opts: PrepareOptions): PreparedImport {
  const now = (opts.now ?? new Date()).getTime()
  let invalid = skipped
  let outside = 0
  const valid = points.filter((p) => {
    const ok =
      p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180 && !(p.lat === 0 && p.lon === 0) &&
      p.ts >= MIN_TS && p.ts <= now + 86_400_000
    if (!ok) invalid++
    return ok
  })
  const inRange = valid.filter((p) => {
    const ok = (!opts.from || p.ts >= opts.from.getTime()) && (!opts.to || p.ts <= opts.to.getTime())
    if (!ok) outside++
    return ok
  })
  inRange.sort((a, b) => a.ts - b.ts)
  const unique = inRange.filter((p, i) => i === 0 || p.ts !== inRange[i - 1]!.ts)

  // Tellwind exports: records as recorded
  if (unique.length && unique.every((p) => p.record)) {
    const records = unique.map((p) => ({ ts: new Date(p.ts).toISOString(), ...p.record!, outlier: false }))
    return {
      records,
      counts: { inFile: points.length + skipped, invalid, outsideRange: outside, thinned: 0, kept: records.length, outliers: 0 },
      spacing: { typicalSeconds: medianGapSeconds(unique), maxGapSeconds: MIN_DERIVE_GAP_SECONDS, minIntervalSeconds: 0, autoThinned: false },
    }
  }

  const glitch = classifyOutliers(unique, opts.outliers ?? DEFAULT_OUTLIER_PARAMS)
  const good = unique.filter((_, i) => !glitch[i])
  const typical = medianGapSeconds(good)
  const maxGapSeconds = opts.maxGapSeconds ?? Math.max(MIN_DERIVE_GAP_SECONDS, typical === null ? 0 : Math.round(GAP_FACTOR * typical))
  const autoThinned = opts.minIntervalSeconds === undefined && typical !== null && typical < DENSE_MIN_INTERVAL
  const minInterval = opts.minIntervalSeconds ?? (autoThinned ? DENSE_MIN_INTERVAL : 0)
  const minGap = minInterval * 1000
  const kept: ImportPoint[] = []
  for (const p of good) if (!kept.length || p.ts - kept[kept.length - 1]!.ts >= minGap) kept.push(p)

  const records: PreparedRecord[] = kept.map((p, i) => ({ ...pointRecord(p, kept[i - 1], maxGapSeconds), outlier: false }))
  return {
    records,
    counts: {
      inFile: points.length + skipped,
      invalid,
      outsideRange: outside,
      thinned: good.length - kept.length,
      kept: records.length,
      outliers: glitch.filter(Boolean).length,
    },
    spacing: { typicalSeconds: typical, maxGapSeconds, minIntervalSeconds: minInterval, autoThinned },
  }
}

/**
 * One GPS point as a record covering the stretch from `prev` (see prepareImport): SOG and COG from
 * the two positions; position only for the first point or after a gap over `maxGapSeconds`.
 * Shared by imports and phones (phones/receive.ts).
 */
export function pointRecord(p: { ts: number; lat: number; lon: number }, prev: { ts: number; lat: number; lon: number } | undefined, maxGapSeconds: number): IntervalRecord {
  const position = { latitude: p.lat, longitude: p.lon }
  if (!prev || p.ts <= prev.ts || p.ts - prev.ts > maxGapSeconds * 1000) {
    return {
      ts: new Date(p.ts).toISOString(),
      intervalSeconds: 1,
      samples: 0,
      values: { 'navigation.position': position, 'navigation.speedOverGround': null, 'navigation.courseOverGroundTrue': null },
    }
  }
  const seconds = Math.max(1, Math.round((p.ts - prev.ts) / 1000))
  const sog = haversine(prev, p) / ((p.ts - prev.ts) / 1000)
  const cog = (bearing(prev, p) * Math.PI) / 180
  return {
    ts: new Date(p.ts).toISOString(),
    intervalSeconds: seconds,
    samples: seconds,
    values: {
      'navigation.position': position,
      'navigation.speedOverGround': summariseLinear([{ value: sog, seconds }], 3),
      'navigation.courseOverGroundTrue': sog >= COG_MIN_SOG ? summariseCircular([{ value: cog, seconds }], false) : null,
    },
  }
}

/** Median seconds between consecutive points (sorted by time); null with fewer than two. */
function medianGapSeconds(points: ImportPoint[]): number | null {
  if (points.length < 2) return null
  const gaps = points.slice(1).map((p, i) => (p.ts - points[i]!.ts) / 1000).sort((a, b) => a - b)
  const mid = gaps.length >> 1
  const median = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2
  return Math.round(median * 10) / 10
}
