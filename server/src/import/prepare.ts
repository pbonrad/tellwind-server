import { COG_MIN_SOG, summariseCircular, summariseLinear, type Weighted } from '../aggregate.ts'
import type { IntervalRecord } from '../records.ts'
import { bearing } from '../sim/voyage.ts'
import { haversine } from '../tracks/geo.ts'
import { classifyOutliers, DEFAULT_OUTLIER_PARAMS, type OutlierParams } from '../tracks/outliers.ts'
import type { ImportPoint } from './parse.ts'

export interface PrepareOptions {
  from?: Date
  to?: Date
  /** Length of the records (seconds), aligned like the plugin's; default 300 (5 minutes). */
  intervalSeconds?: number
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
    /** Points summarised into intervals beyond one per interval. */
    thinned: number
    /** Records that would be imported. */
    kept: number
    /** Positions that are GPS glitches: left out of the records. */
    outliers: number
  }
}

export const DEFAULT_IMPORT_INTERVAL = 300
/** Speed is derived over gaps up to this long; longer gaps (tracker off) give no speed. */
const MAX_DERIVE_GAP_MS = 15 * 60_000
const MIN_TS = Date.UTC(2000, 0, 1)

/**
 * Turns read GPS points into records like the plugin's (schemaVersion 2): points are grouped into
 * intervals of `intervalSeconds`, aligned to the clock (`ts` = interval end, covering (ts − I, ts]).
 * Per interval:
 * - position: the last good fix;
 * - SOG `{avg, min, max, n}` and COG `{mean, spread, n}` from the stretches between consecutive
 *   good fixes, each weighted by its seconds (no speed across gaps > 15 min, no course below
 *   0.15 m/s, like the plugin); n and `samples` = seconds covered by such stretches;
 * - an interval with a single isolated fix has its position only.
 * GPS glitches are left out. Speeds in files are never used (units vary). Tellwind exports already
 * hold records and are taken as they are (inside the time range).
 */
export function prepareImport(points: ImportPoint[], skipped: number, opts: PrepareOptions): PreparedImport {
  const now = (opts.now ?? new Date()).getTime()
  const interval = opts.intervalSeconds ?? DEFAULT_IMPORT_INTERVAL
  const ms = interval * 1000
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
    }
  }

  const glitch = classifyOutliers(unique, opts.outliers ?? DEFAULT_OUTLIER_PARAMS)
  const good = unique.filter((_, i) => !glitch[i])

  interface Bucket {
    end: number
    last: ImportPoint
    speed: Weighted[]
    course: Weighted[]
    seconds: number
  }
  const buckets = new Map<number, Bucket>()
  const endOf = (t: number) => Math.ceil(t / ms) * ms // the interval (end − I, end] holding t
  const bucket = (end: number) => {
    let b = buckets.get(end)
    if (!b) buckets.set(end, (b = { end, last: undefined as unknown as ImportPoint, speed: [], course: [], seconds: 0 }))
    return b
  }
  let prev: ImportPoint | undefined
  for (const p of good) {
    if (prev && p.ts - prev.ts <= MAX_DERIVE_GAP_MS) {
      // the stretch from the previous fix counts, split over the intervals it crosses
      const sog = haversine(prev, p) / ((p.ts - prev.ts) / 1000)
      const cog = (bearing(prev, p) * Math.PI) / 180
      let from = prev.ts
      while (from < p.ts) {
        const end = endOf(from + 1)
        const to = Math.min(end, p.ts)
        const seconds = (to - from) / 1000
        const b = bucket(end)
        b.speed.push({ value: sog, seconds })
        if (sog >= COG_MIN_SOG) b.course.push({ value: cog, seconds })
        b.seconds += seconds
        from = to
      }
    }
    bucket(endOf(p.ts)).last = p
    prev = p
  }

  // intervals a stretch merely crosses, without a fix of their own, take no record
  const records: PreparedRecord[] = [...buckets.values()].filter((b) => b.last).sort((a, b) => a.end - b.end).map((b) => ({
    ts: new Date(b.end).toISOString(),
    intervalSeconds: interval,
    samples: Math.min(interval, Math.round(b.seconds)),
    values: {
      'navigation.position': { latitude: b.last.lat, longitude: b.last.lon },
      'navigation.speedOverGround': summariseLinear(b.speed, 3),
      'navigation.courseOverGroundTrue': summariseCircular(b.course, false),
    },
    outlier: false,
  }))
  return {
    records,
    counts: {
      inFile: points.length + skipped,
      invalid,
      outsideRange: outside,
      thinned: good.length - records.length,
      kept: records.length,
      outliers: glitch.filter(Boolean).length,
    },
  }
}
