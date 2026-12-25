import { nearestOn, perDegree } from '../geo/line.ts'
import type { Tile } from '../geo/tiles.ts'
import { landIn } from './land.ts'
import { SEAMAP_ZOOM } from './tiles.ts'
import { waterLinesIn } from './waterways.ts'

/**
 * Bridges and locks beside a line that stand over other water (0.34): a side canal's bridge at its mouth, the lock next door.
 * Within `ON_M` of the line everything counts. Further off it is left out only where the line keeps to a waterway of its own
 * and the bridge stands on one that branches off, or behind land. A line drawn roughly, off any waterway, keeps all of them:
 * better one bridge too many than a low one not said.
 */
const ON_M = 15
/** A bridge belongs to the waterway at most this far from it (m). */
const OF_M = 15
/** A waterway runs along with a line up to this angle between them (cosine: 40°). */
const ALONG = 0.77
const STEP_M = 4

type Leg = [[number, number], [number, number]]

const cosine = ([a, b]: Leg, [c, d]: Leg): number => {
  const [latM, lonM] = perDegree(a[1])
  const [ux, uy, vx, vy] = [(b[0] - a[0]) * lonM, (b[1] - a[1]) * latM, (d[0] - c[0]) * lonM, (d[1] - c[1]) * latM]
  return Math.abs(ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1)
}

/** Whether a place `off` m beside the line ([lon, lat]) stands over other water than the line's. */
export function overOtherWater(line: number[][], tiles: Tile[]): (kind: 'bridge' | 'lock', at: { longitude: number; latitude: number }, off: number) => boolean {
  const water = waterLinesIn(tiles, SEAMAP_ZOOM)
  const onLand = landIn(tiles)
  /** The legs of waterways within `metres` of a place, the nearest first. */
  const near = (p: [number, number], metres: number): { leg: Leg; off: number }[] => {
    const [latM, lonM] = perDegree(p[1])
    const [dx, dy] = [metres / lonM, metres / latM]
    return water
      .filter(([a, b]) => Math.min(a[0], b[0]) <= p[0] + dx && Math.max(a[0], b[0]) >= p[0] - dx && Math.min(a[1], b[1]) <= p[1] + dy && Math.max(a[1], b[1]) >= p[1] - dy)
      .map((leg) => ({ leg, off: nearestOn(...leg, p).off }))
      .filter((l) => l.off <= metres)
      .sort((a, b) => a.off - b.off)
  }
  return (kind, at, off) => {
    if (off <= ON_M) return false
    const p: [number, number] = [at.longitude, at.latitude]
    let own: { leg: Leg; t: number; off: number } | null = null
    for (let i = 1; i < line.length; i++) {
      const leg = [line[i - 1], line[i]] as Leg
      const found = nearestOn(...leg, p)
      if (!own || found.off < own.off) own = { leg, ...found }
    }
    if (!own) return false
    const [a, b] = own.leg
    const on: [number, number] = [a[0] + (b[0] - a[0]) * own.t, a[1] + (b[1] - a[1]) * own.t]
    const follows = near(on, OF_M).some((l) => cosine(l.leg, own.leg) >= ALONG)
    const [of] = near(p, OF_M)
    if (!follows) return false
    // a lock lies across its own water: beside a line that keeps to a waterway it is another one's
    if (!of) return kind === 'lock'
    if (cosine(of.leg, own.leg) < ALONG) return true
    if (onLand(...p) !== false) return false
    for (let d = STEP_M; d < off; d += STEP_M) if (onLand(on[0] + ((p[0] - on[0]) * d) / off, on[1] + ((p[1] - on[1]) * d) / off)) return true
    return false
  }
}
