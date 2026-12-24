/** Measuring along a line ([lon, lat] points) without the database: depths (seascape/along.ts), land (seamap/land.ts). */

/** Metres per degree of latitude and longitude at a latitude (WGS 84, as PostGIS measures). */
export function perDegree(lat: number): [number, number] {
  const f = (lat * Math.PI) / 180
  const e2 = 0.00669437999014
  const w = 1 - e2 * Math.sin(f) ** 2
  return [((6_378_137 * (1 - e2)) / w ** 1.5) * (Math.PI / 180), (6_378_137 / Math.sqrt(w)) * Math.cos(f) * (Math.PI / 180)]
}

function legLength(a: number[], b: number[]): number {
  const [lat, lon] = perDegree((a[1]! + b[1]!) / 2)
  return Math.hypot((b[1]! - a[1]!) * lat, (b[0]! - a[0]!) * lon)
}

/** How far along the line each of its points is; the last is its length. */
export function distances(line: number[][]): number[] {
  const out = [0]
  for (let i = 1; i < line.length; i++) out.push(out[i - 1]! + legLength(line[i - 1]!, line[i]!))
  return out
}

/** The longest line looked at for depths, bridges, land and borders, and the longest planned route (m): more than once round the world. */
export const LONGEST_LINE_M = 50_000_000

export const tooLong = (line: number[][]): boolean => distances(line).at(-1)! > LONGEST_LINE_M

/** The part of a line from one distance to another, with the points between them. */
export function part(line: number[][], along: number[], from: number, to: number): [number, number][] {
  const at = (d: number): [number, number] => {
    let i = 1
    while (i < line.length - 1 && along[i]! < d) i++
    const leg = along[i]! - along[i - 1]!
    const t = leg > 0 ? Math.max(0, Math.min(1, (d - along[i - 1]!) / leg)) : 0
    const [a, b] = [line[i - 1]!, line[i]!]
    return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t]
  }
  const between = line.filter((_, i) => along[i]! > from && along[i]! < to) as [number, number][]
  return [at(from), ...between, at(to)]
}
