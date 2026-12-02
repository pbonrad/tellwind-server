import { bearing } from '../sim/voyage.ts'
import { haversine } from '../tracks/geo.ts'
import { classifyOutliers, DEFAULT_OUTLIER_PARAMS, type OutlierParams } from '../tracks/outliers.ts'
import { KNOT } from '../tracks/params.ts'
import type { ImportPoint } from './parse.ts'

export interface PrepareOptions {
  from?: Date
  to?: Date
  /** Keep at most one point per this many seconds (0: keep all). Phone trackers record every second. */
  minIntervalSeconds: number
  now?: Date
  outliers?: OutlierParams
}

export interface PreparedImport {
  records: Array<{ ts: string; values: Record<string, unknown>; outlier: boolean }>
  counts: { inFile: number; invalid: number; outsideRange: number; thinned: number; kept: number; outliers: number }
}

/** Speed is derived over gaps up to this long; longer gaps (tracker off) give no speed. */
const MAX_DERIVE_GAP_MS = 15 * 60_000
const MIN_TS = Date.UTC(2000, 0, 1)

/**
 * Turns read points into plugin-like snapshots: valid positions only, inside [from, to], sorted,
 * one per timestamp, thinned to `minIntervalSeconds`. Speed (m/s) and course (rad) are derived from
 * consecutive positions, as speeds in exports are often missing or in unknown units. Tellwind
 * exports keep all their recorded values.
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

  const kept: ImportPoint[] = []
  const minGap = opts.minIntervalSeconds * 1000
  for (const p of inRange) {
    const last = kept.at(-1)
    if (last && (p.ts === last.ts || p.ts - last.ts < minGap)) continue
    kept.push(p)
  }

  // GPS glitches: kept (marked when stored) but never used to derive speed and course
  const outlier = classifyOutliers(kept, opts.outliers ?? DEFAULT_OUTLIER_PARAMS)
  let prev: ImportPoint | undefined
  const records = kept.map((p, i) => {
    const iso = new Date(p.ts).toISOString()
    if (p.values) return { ts: iso, values: p.values, outlier: outlier[i]! }
    if (outlier[i]) {
      return {
        ts: iso,
        values: {
          'navigation.position': { latitude: p.lat, longitude: p.lon },
          'navigation.speedOverGround': null,
          'navigation.courseOverGroundTrue': null,
        },
        outlier: true,
      }
    }
    let sog: number | null = null
    let cog: number | null = null
    if (prev && p.ts - prev.ts <= MAX_DERIVE_GAP_MS) {
      const d = haversine(prev, p)
      sog = Number((d / ((p.ts - prev.ts) / 1000)).toFixed(3))
      // course is meaningless when (nearly) stationary
      if (sog >= 0.5 * KNOT) cog = Number(((bearing(prev, p) * Math.PI) / 180).toFixed(4))
    }
    prev = p
    return {
      ts: iso,
      values: {
        'navigation.position': { latitude: p.lat, longitude: p.lon },
        'navigation.speedOverGround': sog,
        'navigation.courseOverGroundTrue': cog,
      },
      outlier: false,
    }
  })
  return {
    records,
    counts: {
      inFile: points.length + skipped,
      invalid,
      outsideRange: outside,
      thinned: inRange.length - kept.length,
      kept: kept.length,
      outliers: outlier.filter(Boolean).length,
    },
  }
}
