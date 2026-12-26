import { distances, part, perDegree } from '../geo/line.ts'
import { correctionFor, isTideless, lowWaterAt, TIDELESS_M } from '../seascape/datum.ts'
import { DOUBTFUL, type Grid } from './grid.ts'
import { HIGH_WATER_M } from './rules.ts'

/**
 * The grid as it is when the boat gets into a harbour that is too shallow at the lowest tide (2026-12-26): around it
 * (`HIGH_WATER_M`) the water stands as much higher as the shallowest place on the way in needs for the draft (m), at most as the
 * highest tide. `line`: a way through too shallow water; `ends`: those of its ends that lie in such a harbour. Null where
 * there is no tide or nothing is missing.
 */
export function atHighWater(grid: Grid, line: number[][], ends: number[][], draft: number): Grid | null {
  const along = distances(line)
  const length = along.at(-1)!
  const depth = grid.depth.slice()
  const raised = new Int16Array(depth.length)
  let changed = false
  for (const end of ends) {
    const [lon, lat] = end as [number, number]
    const low = lowWaterAt(lat, lon)
    const own = grid.cellAt(lon, lat)
    if (!low || low.value < TIDELESS_M || own < 0 || isTideless(grid.uncertainty[own]!)) continue
    const [latM, lonM] = perDegree(lat)
    const near = ([x, y]: number[]) => Math.hypot((x! - lon) * lonM, (y! - lat) * latM) <= HIGH_WATER_M
    let least = Infinity
    for (let at = 0; at <= length; at += grid.cellM / 2) {
      const p = part(line, along, at, at)[0]!
      const d = near(p) ? grid.depth[grid.cellAt(p[0]!, p[1]!)]! : DOUBTFUL
      if (d < DOUBTFUL) least = Math.min(least, d)
    }
    // from the lowest tide the depths were taken down to, up to about the highest
    const rise = Math.round(Math.min(draft * 100 - least, correctionFor(low, false)!.cm + low.value * 100))
    if (!(rise > 0)) continue
    changed = true
    const { x, y } = grid.positionOf(lon, lat)
    const reach = HIGH_WATER_M / grid.cellM
    for (let cy = Math.max(0, Math.floor(y - reach)); cy <= Math.min(grid.height - 1, y + reach); cy++) {
      for (let cx = Math.max(0, Math.floor(x - reach)); cx <= Math.min(grid.width - 1, x + reach); cx++) {
        const i = cy * grid.width + cx
        if (grid.depth[i]! < DOUBTFUL - rise && Math.hypot(cx + 0.5 - x, cy + 0.5 - y) <= reach && rise > raised[i]!) {
          depth[i] = grid.depth[i]! + rise
          raised[i] = rise
        }
      }
    }
  }
  return changed ? { ...grid, depth, raised } : null
}
