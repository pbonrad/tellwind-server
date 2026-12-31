import { describe, expect, it } from 'vitest'
import { emptyGrid, type Grid } from '../src/routing/grid.ts'
import { Router } from '../src/routing/router.ts'
import { RECOMMENDED, SHORTEST, THROUGH_RED } from '../src/routing/rules.ts'
import { LAND } from '../src/seascape/tiles.ts'

/** Waters of 256 × 256 cells with islands, shoals and narrow gaps, the same for the same number. */
function water(seed: number): Grid {
  const grid = emptyGrid({ x: 1055, y: 668, columns: 1, rows: 1 })
  grid.depth.fill(1000)
  let n = seed
  const random = (below: number) => {
    n = (n * 1_103_515_245 + 12_345) % 2_147_483_648
    return Math.floor((n / 2_147_483_648) * below)
  }
  for (let k = 0; k < 60; k++) {
    const [x, y, wide, high] = [random(230), random(230), 2 + random(40), 2 + random(25)]
    // the ends stay in deep water
    if (x < 30 || x + wide > 225) continue
    const depth = [LAND, LAND, 150, 220, 330][random(5)]!
    for (let cy = y; cy < Math.min(256, y + high); cy++) grid.depth.fill(depth, cy * 256 + x, cy * 256 + x + wide)
  }
  return grid
}

describe('the outlook of a large search', () => {
  it('leaves the way as it is found without', () => {
    let detours = 0
    for (let seed = 1; seed <= 12; seed++) {
      const grid = water(seed)
      const [without, withIt] = [new Router(grid, 1.9), new Router(grid, 1.9, 0)]
      for (const costs of [RECOMMENDED, THROUGH_RED, SHORTEST]) {
        for (const [from, to] of [[20, 235], [120, 128], [235, 20]] as const) {
          const [start, end] = [from * 256 + 10, to * 256 + 245]
          const found = without.search(start, end, costs)
          expect(withIt.search(start, end, costs)).toEqual(found)
          if (found && found.costs.at(-1)! > 1.05 * Math.hypot(235, to - from)) detours++
        }
      }
    }
    // not open water only
    expect(detours).toBeGreaterThan(20)
  })

  it('finds no way where there is none', () => {
    const grid = water(3)
    for (let y = 0; y < 256; y++) grid.depth[y * 256 + 120] = LAND
    for (let y = 0; y < 256; y++) grid.depth[y * 256 + 121] = LAND
    expect(new Router(grid, 1.9, 0).search(128 * 256 + 10, 128 * 256 + 245, RECOMMENDED)).toBeNull()
  })
})
