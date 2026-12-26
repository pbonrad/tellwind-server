import { afterEach, expect, it, vi } from 'vitest'
import { barPaths } from '../src/charts/TimeChart.tsx'

afterEach(() => vi.unstubAllGlobals())

it('rain bars: as wide as asked for and centred, however close other points lie (2026-12-26)', () => {
  const rects: number[][] = []
  vi.stubGlobal('Path2D', class { rect(...r: number[]) { rects.push(r) } })
  // hours at 0 and 3600 s, points minutes beside them without a bar; 1 px = 100 s, 1 mm = 10 px from y = 100
  const u = { data: [[0, 60, 3540, 3600, 7200], [1, null, null, 2, 0]], valToPos: (v: number, scale: string) => (scale === 'x' ? v / 100 : 100 - v * 10) }
  barPaths(2880)(u as never, 1, 0, 4)
  expect(rects).toEqual([
    [-14.4, 90, 28.8, 10],
    [21.6, 80, 28.799999999999997, 20],
  ])
})
