/**
 * A tidal current from its harmonic constants: the usual sum of cosines, with the astronomical arguments and nodal corrections by
 * Schureman's formulas (Greenwich phase lags, UTC). Checked on 2026-12-27 against the model the constants were made from:
 * within 0.12 to 0.25 kn over two weeks at four stations.
 */
const RAD = Math.PI / 180
const HOUR = 3_600_000

type Nodal = (n: number) => [factor: number, degrees: number]
const none: Nodal = () => [1, 0]
const m2: Nodal = (n) => [1.0004 - 0.0373 * Math.cos(n), -2.14 * Math.sin(n)]
const o1: Nodal = (n) => [1.0089 + 0.1871 * Math.cos(n), 10.8 * Math.sin(n)]

/** Multiples of the hour angle, the moon's and the sun's longitude and the moon's perigee; a constant (°); the nodal correction. */
const BASIC: Record<string, [number, number, number, number, number, Nodal]> = {
  M2: [2, -2, 2, 0, 0, m2],
  S2: [2, 0, 0, 0, 0, none],
  N2: [2, -3, 2, 1, 0, m2],
  K2: [2, 0, 2, 0, 0, (n) => [1.0241 + 0.2863 * Math.cos(n), -17.74 * Math.sin(n)]],
  L2: [2, -1, 2, -1, 180, m2],
  MU2: [2, -4, 4, 0, 0, m2],
  K1: [1, 0, 1, 0, 90, (n) => [1.006 + 0.115 * Math.cos(n), -8.86 * Math.sin(n)]],
  O1: [1, -2, 1, 0, -90, o1],
  P1: [1, 0, -1, 0, -90, none],
  Q1: [1, -3, 1, 1, -90, o1],
  M3: [3, -3, 3, 0, 180, (n) => [m2(n)[0] ** 1.5, m2(n)[1] * 1.5]],
}
/** The shallow water tides, made of the others. */
const COMPOUND: Record<string, [string, number][]> = {
  M4: [['M2', 2]],
  M6: [['M2', 3]],
  M8: [['M2', 4]],
  S4: [['S2', 2]],
  S6: [['S2', 3]],
  MS4: [['M2', 1], ['S2', 1]],
  MN4: [['M2', 1], ['N2', 1]],
  MK3: [['M2', 1], ['K1', 1]],
  '2SM2': [['S2', 2], ['M2', -1]],
}

export const knownConstituent = (name: string): boolean => name in BASIC || name in COMPOUND

/** Factor and argument (°) of a constituent at a time (ms). */
function argument(name: string, t: number): [number, number] {
  const parts = COMPOUND[name]
  if (parts) {
    let [factor, degrees] = [1, 0]
    for (const [of, times] of parts) {
      const [f, v] = argument(of, t)
      factor *= f ** Math.abs(times)
      degrees += times * v
    }
    return [factor, degrees]
  }
  // centuries since noon on 31 December 1899
  const c = (t / 86_400_000 + 25_567.5) / 36_525
  const moon = 270.434164 + 481_267.8831417 * c
  const sun = 279.69668 + 36_000.76892 * c
  const perigee = 334.329556 + 4_069.0340333 * c
  const node = (259.183275 - 1_934.1420083 * c) * RAD
  const [h, s, l, p, constant, nodal] = BASIC[name]!
  const [factor, shift] = nodal(node)
  return [factor, h * 15 * ((t / HOUR) % 24) + s * moon + l * sun + p * perigee + constant + shift]
}

/** For each constituent the factor times cosine and sine of its argument: what a point's constants are multiplied by. */
export function waves(names: string[], t: number): Float64Array {
  const out = new Float64Array(names.length * 2)
  names.forEach((name, i) => {
    const [factor, degrees] = argument(name, t)
    out[2 * i] = factor * Math.cos(degrees * RAD)
    out[2 * i + 1] = factor * Math.sin(degrees * RAD)
  })
  return out
}
