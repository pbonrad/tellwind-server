import type { LineString, MultiLineString } from '../api/schema.gen.ts'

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
