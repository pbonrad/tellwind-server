import { expect, it } from 'vitest'
import { inside, type Area } from '../src/seamap/land.ts'

it('finds land the same way in a coast of thousands of edges as edge by edge', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  /** A ragged ring, on whole numbers as in a tile: many edges are level or end at the same height. */
  const ring = (points: number, radius: number) =>
    Array.from({ length: points }, (_, k) => {
      const [angle, r] = [(k / points) * 2 * Math.PI, radius * (0.6 + 0.4 * random())]
      return { x: Math.round(2048 + Math.cos(angle) * r), y: Math.round(2048 + Math.sin(angle) * r) }
    })
  const rings = [ring(3000, 2000), ring(400, 900), ring(5, 200)]
  const all = rings.flat()
  const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)]
  const coast: Area = { rings, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
  const byEdge = (x: number, y: number) => {
    let within = false
    for (const r of rings) {
      r.forEach((a, i) => {
        const b = r.at(i - 1)!
        if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within
      })
    }
    return within
  }
  let land = 0
  for (let k = 0; k < 4000; k++) {
    // every other one at the height of a point
    const [x, y] = [random() * 4096, k % 2 ? random() * 4096 : all[Math.floor(random() * all.length)]!.y]
    expect(inside(coast, x, y), `${x}, ${y}`).toBe(byEdge(x, y))
    if (byEdge(x, y)) land++
  }
  expect(coast.bands!.length).toBeGreaterThan(100)
  expect(land).toBeGreaterThan(500)
})
