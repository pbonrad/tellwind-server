import type { LineString, MultiLineString, Position } from '../api/schema.gen.ts'

/** A track's line, or a trip's tracks. */
export type Lines = LineString | MultiLineString

/** Every point of a line or of several lines ([lon, lat]). */
export const pointsOf = (lines: Lines | null | undefined): number[][] =>
  !lines ? [] : lines.type === 'MultiLineString' ? lines.coordinates.flat() : lines.coordinates

const R = 6_371_008.8
const rad = Math.PI / 180

/** Great-circle distance in metres. */
export function distanceBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * rad
  const dLon = (bLon - aLon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial bearing from a to b (rad, 0 = north, clockwise). */
export function bearingBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const y = Math.sin((bLon - aLon) * rad) * Math.cos(bLat * rad)
  const x = Math.cos(aLat * rad) * Math.sin(bLat * rad) - Math.sin(aLat * rad) * Math.cos(bLat * rad) * Math.cos((bLon - aLon) * rad)
  return (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)
}

/** Cumulative distances along a line ([lon, lat]), scaled to `length` (a route's stored length). */
function cumulative(line: number[][], length: number): number[] {
  const cum = [0]
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!]
    cum.push(cum[i - 1]! + distanceBetween(a[1]!, a[0]!, b[1]!, b[0]!))
  }
  const total = cum.at(-1)!
  return total > 0 ? cum.map((d) => (d * length) / total) : cum
}

/** The longitude a fraction `f` of the way from `a` to `b`, the short way round across the 180° meridian (0.18.1). */
export function lonBetween(a: number, b: number, f: number): number {
  // only where it crosses: exact otherwise (a modulo would move 10.15 to 10.149999…)
  const delta = b - a > 180 ? b - a - 360 : b - a < -180 ? b - a + 360 : b - a
  const lon = a + f * delta
  return lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon
}

/** The point at `d` (m from the start) along the line. */
function pointAt(line: number[][], cum: number[], d: number): number[] {
  const found = cum.findIndex((c) => c >= d)
  if (found < 0) return line.at(-1)!
  const i = Math.max(1, found)
  const [a, b] = [line[i - 1]!, line[i]!]
  const span = cum[i]! - cum[i - 1]!
  const f = span > 0 ? (d - cum[i - 1]!) / span : 0
  return [lonBetween(a[0]!, b[0]!, f), a[1]! + f * (b[1]! - a[1]!)]
}

/** The part of a line from `from` to `to` (m from its start), following its bends. */
export function sliceLine(line: number[][], length: number, from: number, to: number): number[][] {
  const cum = cumulative(line, length)
  const [a, b] = [Math.max(0, Math.min(from, to)), Math.min(length, Math.max(from, to))]
  const inner = line.filter((_, i) => cum[i]! > a && cum[i]! < b)
  return [pointAt(line, cum, a), ...inner, pointAt(line, cum, b)]
}

/**
 * Where the boat is `along` m from the departure on a line (a route's or a track's; 0.17: the forecast points lie up
 * to a few nm apart, so a straight line between them cuts corners), heading the way it sails there; `reverse`: sailed
 * from the line's end.
 */
export function positionAlong(reverse: boolean, line: number[][], length: number, along: number): { position: Position; direction: number | null } {
  const cum = cumulative(line, length)
  const d = Math.max(0, Math.min(length, reverse ? length - along : along))
  const [lon, lat] = pointAt(line, cum, d)
  // the segment the point lies on (the first one with any length from there)
  const found = cum.findIndex((c) => c >= d)
  let i = found < 0 ? line.length - 1 : Math.max(1, found)
  while (i < line.length - 1 && cum[i]! - cum[i - 1]! <= 0) i++
  const [a, b] = [line[i - 1]!, line[i]!]
  const bearing = a[0] === b[0] && a[1] === b[1] ? null : bearingBetween(a[1]!, a[0]!, b[1]!, b[0]!)
  const direction = bearing === null ? null : reverse ? (bearing + Math.PI) % (2 * Math.PI) : bearing
  return { position: { latitude: lat!, longitude: lon! }, direction }
}

/** From longitude `a` to `b` the short way round (degrees, −180 … 180). */
const lonDelta = (a: number, b: number) => ((((b - a + 180) % 360) + 360) % 360) - 180

/**
 * How far along a line (m from the departure; `reverse`: sailed from the line's end) the point on it nearest `lon`/`lat`
 * lies (2026-12-18: hovering a planned route's line on the map shows that moment). Flat within each segment, which
 * is close enough for the few nm between a route's points.
 */
export function alongNearest(reverse: boolean, line: number[][], length: number, lon: number, lat: number): number {
  const cum = cumulative(line, length)
  const k = Math.cos(lat * rad)
  let best = { dist: Infinity, d: 0 }
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!]
    // in degrees around the point, longitudes scaled down (across the 180° meridian the short way)
    const ax = lonDelta(lon, a[0]!)
    const bx = ax + lonDelta(a[0]!, b[0]!)
    const [x1, y1, x2, y2] = [ax * k, a[1]! - lat, bx * k, b[1]! - lat]
    const [dx, dy] = [x2 - x1, y2 - y1]
    const span = dx * dx + dy * dy
    const f = span > 0 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / span)) : 0
    const dist = (x1 + f * dx) ** 2 + (y1 + f * dy) ** 2
    if (dist < best.dist) best = { dist, d: cum[i - 1]! + f * (cum[i]! - cum[i - 1]!) }
  }
  return reverse ? length - best.d : best.d
}

/** Metres per degree of latitude (and of longitude at the equator). */
const DEGREE_M = 111_320

/**
 * How far along a track (m from its start) a point on the map means (0.20): tracks often pass a place twice (out and
 * back, a round trip from the harbour), where `alongNearest` would jump to whichever pass lies a metre closer. The
 * line's segments within `reach` m of the point are taken as passes (their nearest points close together along the
 * line); each pass's point nearest the mouse counts, and of those the one nearest `near` (the moment shown now, m), else the nearest of all.
 */
export function nearestAlong(line: number[][], length: number, lon: number, lat: number, reach: number, near: number | null): number {
  const cum = cumulative(line, length)
  const k = Math.cos(lat * rad)
  const segments: Array<{ dist: number; d: number }> = []
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!]
    const ax = lonDelta(lon, a[0]!)
    const bx = ax + lonDelta(a[0]!, b[0]!)
    const [x1, y1, x2, y2] = [ax * k, a[1]! - lat, bx * k, b[1]! - lat]
    const [dx, dy] = [x2 - x1, y2 - y1]
    const span = dx * dx + dy * dy
    const f = span > 0 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / span)) : 0
    const dist = Math.sqrt((x1 + f * dx) ** 2 + (y1 + f * dy) ** 2) * DEGREE_M
    segments.push({ dist, d: cum[i - 1]! + f * (cum[i]! - cum[i - 1]!) })
  }
  if (!segments.length) return 0
  const nearest = segments.reduce((m, s) => (s.dist < m.dist ? s : m))
  const within = segments.filter((s) => s.dist <= Math.max(reach, nearest.dist)).sort((a, b) => a.d - b.d)
  // nearest points close together along the line are one pass (its neighbouring segments); far apart along it, the
  // line came back (an out and back turns between two neighbouring segments, so their order alone does not tell)
  const passes: Array<{ dist: number; d: number }> = []
  for (const s of within) {
    const pass = passes.at(-1)
    if (pass && s.d - pass.d <= 2 * Math.max(reach, nearest.dist) + 1) {
      if (s.dist < pass.dist) passes[passes.length - 1] = s
    } else passes.push(s)
  }
  if (near === null || passes.length < 2) return nearest.d
  return passes.reduce((m, p) => (Math.abs(p.d - near) < Math.abs(m.d - near) ? p : m)).d
}
