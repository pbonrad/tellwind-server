import { describe, expect, it } from 'vitest'
import { emptyGrid, areaAround } from '../src/routing/grid.ts'
import { Lanes } from '../src/routing/lanes.ts'
import { SPORT } from '../src/routing/rules.ts'
import type { SportRows } from '../src/seamap/sport.ts'

type Place = [number, number]

const LAT = 52.37
const north = (m: number) => LAT + m / 111_195
const LON = [5, 5.004, 5.008, 5.012, 5.016]
const row = (m: number): Place[] => LON.map((lon) => [lon, north(m)])
const legs = (p: Place[]) => p.slice(1).map((b, i): [Place, Place] => [p[i]!, b])

/** A fairway from west to east, 300 m wide: red to the north, green to the south; `lane` m outside its green buoys those for pleasure craft. */
function water(lane: number) {
  const grid = emptyGrid(areaAround([5, LAT], [5.016, LAT])!)
  const rows: SportRows = {
    sides: [
      { sport: [], main: legs(row(150)), marks: row(150) },
      { sport: legs(row(-150 - lane)), main: legs(row(-150)), marks: [...row(-150), ...row(-150 - lane)] },
    ],
  }
  const at = (m: number) => {
    const p = grid.positionOf(5.0081, north(m))
    return Math.floor(p.y) * grid.width + Math.floor(p.x)
  }
  return { grid, rows, at }
}

describe('lanes for pleasure craft', () => {
  it('are sailed with their row to starboard, rather than the fairway beside them', () => {
    const { grid, rows, at } = water(200)
    const lanes = Lanes.on(grid, rows)!
    const [lane, fairway] = [at(-250), at(0)]
    expect(lanes.isLane(lane)).toBe(true)
    expect(lanes.isLane(fairway)).toBe(false)
    // east: the green buoys to the south are to starboard
    expect(lanes.extra(lane, 1, 0)).toBeCloseTo(0)
    expect(lanes.extra(fairway, 1, 0)).toBeCloseTo(SPORT.cost.fairway)
    // west: the other way round
    expect(lanes.extra(lane, -1, 0)).toBeCloseTo(SPORT.cost.against)
    expect(lanes.extra(fairway, -1, 0)).toBeCloseTo(0)
  })

  it('their row is dear to cross on any course, and so is the water outside of it', () => {
    const { grid, rows, at } = water(200)
    const lanes = Lanes.on(grid, rows)!
    const across = Array.from({ length: 30 }, (_, k) => lanes.extra(at(-300 - k * 10), 0, 1))
    expect(Math.max(...across)).toBe(SPORT.cost.row)
    expect(lanes.extra(at(-450), 1, 0)).toBe(SPORT.cost.outside)
    expect(lanes.extra(at(-800), 1, 0)).toBe(0)
  })

  it('none where the rows are too near or too far apart, but the row counts', () => {
    for (const wide of [20, 600]) {
      const { grid, rows, at } = water(wide)
      const lanes = Lanes.on(grid, rows)!
      expect(lanes.isLane(at(-150 - wide / 2)), `${wide} m`).toBe(false)
      expect(lanes.extra(at(-150 - wide - 125), 1, 0)).toBe(SPORT.cost.outside)
    }
  })

  it('none without such buoys, or without the other side of the fairway', () => {
    const { grid, rows } = water(200)
    expect(Lanes.on(grid, { sides: [] })).toBeNull()
    expect(Lanes.on(grid, { sides: [{ sport: [], main: [], marks: [] }, rows.sides[1]!] })).toBeNull()
  })
})
