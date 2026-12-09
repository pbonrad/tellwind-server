import type { Pool } from '../db.ts'
import { KNOT } from '../tracks/params.ts'

/**
 * The boat's polar diagram from all of its own sailing (Statistics, its own tab; owner's decision:
 * a polar describes the boat, not a season, and one year is too little data): boat speed by
 * true wind speed and angle. Only intervals known to be sailed (engine detection; owner's
 * decision: no polar without it), steady (true wind angle spread ≤ STEADY_SPREAD, so tacks and
 * gybes drop out), mostly sampled, with ≥ 3 kn of wind and ≥ 1 kn of boat speed. Speed through
 * water, or speed over ground for boats without a log. Per bin the 90th percentile ("sailed well",
 * robust against a single surf), bins with fewer than MIN_N intervals left out. Nothing stored.
 */

/** Wind speed bins: centres in knots; an interval belongs to the nearest one (bounds halfway between). */
export const TWS_BINS = [4, 6, 8, 10, 12, 14, 16, 20, 25]
const TWS_MIN = 3
const TWS_MAX = 27.5
/** True wind angle bins, degrees. */
export const TWA_STEP = 5
/** 1 − mean resultant length of the true wind angle within the interval: ≈ ±14° of wandering. */
export const STEADY_SPREAD = 0.03
export const MIN_N = 3
const PERCENTILE = 0.9
const MIN_SPEED = 1 * KNOT

export interface PolarPoint {
  /** True wind angle, rad (0 = head to wind, π = dead downwind; both tacks together). */
  angle: number
  /** Boat speed, m/s (90th percentile of the bin). */
  speed: number
  /** Intervals in the bin. */
  n: number
}

export interface PolarCurve {
  /** The bin's true wind speed, m/s (its centre). */
  tws: number
  intervals: number
  points: PolarPoint[]
  /** Best velocity made good upwind / downwind: at which angle, how fast towards / away from the wind (m/s). */
  beat: { angle: number; vmg: number } | null
  run: { angle: number; vmg: number } | null
}

export interface PolarDto {
  /** False when the boat has no engine detection: then no polar (motoring would be mixed in). */
  engineDetection: boolean
  /** The boat speed used: through water (log), or over ground for boats without one. */
  speedSource: 'stw' | 'sog' | null
  /** Intervals used. */
  intervals: number
  /** The oldest and newest interval used (end times), null without curves. */
  first: string | null
  last: string | null
  curves: PolarCurve[]
}

export interface PolarSample {
  tws: number
  /** rad, −π…π */
  twa: number
  spread: number | null
  stw: number | null
  sog: number | null
  /** The interval's end. */
  ts?: Date | string
}

const DEG = Math.PI / 180

function percentile(sorted: number[], p: number): number {
  const i = (sorted.length - 1) * p
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo)
}

/** The TWS bin (index into TWS_BINS) for a wind speed in m/s, or -1 outside them. */
export function twsBin(tws: number): number {
  const kn = tws / KNOT
  if (kn < TWS_MIN || kn >= TWS_MAX) return -1
  let best = 0
  for (let i = 1; i < TWS_BINS.length; i++) if (Math.abs(kn - TWS_BINS[i]!) < Math.abs(kn - TWS_BINS[best]!)) best = i
  return best
}

/** Bins the samples into curves (pure). */
export function buildPolar(samples: PolarSample[]): Omit<PolarDto, 'engineDetection'> {
  // through water when the boat has a log (a value in most intervals under way), else over ground
  const moving = samples.filter((s) => s.sog !== null && s.sog >= MIN_SPEED)
  const withStw = moving.filter((s) => s.stw !== null && s.stw > 0).length
  const source: 'stw' | 'sog' | null = moving.length === 0 ? null : withStw >= moving.length * 0.8 ? 'stw' : 'sog'
  const bins = new Map<number, Map<number, number[]>>()
  let intervals = 0
  const used = new Map<number, Map<number, Array<Date | string | undefined>>>() // times per bin, for first/last
  for (const s of samples) {
    const speed = source === 'stw' ? s.stw : s.sog
    if (speed === null || !(speed >= MIN_SPEED)) continue
    if (s.spread === null || s.spread > STEADY_SPREAD) continue
    const bin = twsBin(s.tws)
    if (bin < 0) continue
    const angle = Math.round(Math.abs(s.twa) / DEG / TWA_STEP) * TWA_STEP
    if (angle > 180) continue
    let byAngle = bins.get(bin)
    if (!byAngle) bins.set(bin, (byAngle = new Map()))
    const list = byAngle.get(angle) ?? []
    list.push(speed)
    byAngle.set(angle, list)
    let times = used.get(bin)
    if (!times) used.set(bin, (times = new Map()))
    times.set(angle, [...(times.get(angle) ?? []), s.ts])
    intervals++
  }
  const curves: PolarCurve[] = []
  let first: number | null = null
  let last: number | null = null
  for (const [bin, byAngle] of [...bins].sort((a, b) => a[0] - b[0])) {
    for (const [angle, list] of byAngle) {
      if (list.length < MIN_N) continue
      for (const ts of used.get(bin)!.get(angle)!) {
        if (ts === undefined) continue
        const ms = new Date(ts).getTime()
        if (first === null || ms < first) first = ms
        if (last === null || ms > last) last = ms
      }
    }
    const points: PolarPoint[] = [...byAngle]
      .filter(([, list]) => list.length >= MIN_N)
      .sort((a, b) => a[0] - b[0])
      .map(([deg, list]) => ({
        angle: deg * DEG,
        speed: percentile(
          [...list].sort((a, b) => a - b),
          PERCENTILE,
        ),
        n: list.length,
      }))
    if (!points.length) continue
    let beat: PolarCurve['beat'] = null
    let run: PolarCurve['run'] = null
    for (const p of points) {
      const vmg = p.speed * Math.cos(p.angle)
      if (p.angle < Math.PI / 2 && vmg > (beat?.vmg ?? 0)) beat = { angle: p.angle, vmg }
      if (p.angle > Math.PI / 2 && -vmg > (run?.vmg ?? 0)) run = { angle: p.angle, vmg: -vmg }
    }
    curves.push({
      tws: TWS_BINS[bin]! * KNOT,
      intervals: points.reduce((s, p) => s + p.n, 0),
      points,
      beat,
      run,
    })
  }
  return {
    speedSource: curves.length ? source : null,
    intervals: curves.reduce((s, c) => s + c.intervals, 0),
    first: first === null ? null : new Date(first).toISOString(),
    last: last === null ? null : new Date(last).toISOString(),
    curves,
  }
}

const TWS = 'environment.wind.speedTrue'
const TWA = 'environment.wind.angleTrueWater'
const STW = 'navigation.speedThroughWater'

export async function getPolar(pool: Pool, boatId: string): Promise<PolarDto> {
  const boat = await pool.query<{ on: boolean }>('SELECT engine_battery IS NOT NULL AS on FROM boats WHERE id = $1', [boatId])
  if (!boat.rows[0]?.on)
    return {
      engineDetection: false,
      speedSource: null,
      intervals: 0,
      first: null,
      last: null,
      curves: [],
    }
  // a minute at least: the plugin's short first record after a start (≈ 15 s) is too noisy for a curve
  // sailed = the engine battery's value is there and not above the threshold (unknown never counts)
  const { rows } = await pool.query<PolarSample>(
    `SELECT (r.data->'${TWS}'->>'avg')::float8 AS tws, (r.data->'${TWA}'->>'mean')::float8 AS twa,
            (r.data->'${TWA}'->>'spread')::float8 AS spread, (r.data->'${STW}'->>'avg')::float8 AS stw, r.sog, r.ts
       FROM boats b
       JOIN tracks t ON t.boat_id = b.id
       JOIN records r ON r.boat_id = t.boat_id AND r.ts BETWEEN t.start_ts AND t.end_ts
      WHERE b.id = $1
        AND NOT is_hidden(r.boat_id, r.ts) AND r.samples >= 0.8 * r.interval_seconds AND r.interval_seconds >= 60
        AND jsonb_typeof(r.data->'${TWS}'->'avg') = 'number' AND jsonb_typeof(r.data->'${TWA}'->'mean') = 'number'
        AND (r.data->('electrical.batteries.' || b.engine_battery || '.voltage')->>'avg')::float8 <= b.engine_threshold`,
    [boatId],
  )
  return { engineDetection: true, ...buildPolar(rows) }
}
