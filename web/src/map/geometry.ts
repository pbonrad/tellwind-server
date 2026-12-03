import type { LineString, MultiLineString } from '../api/schema.gen.ts'

/** A track's line, or a trip's tracks. */
export type Lines = LineString | MultiLineString

/** Every point of a line or of several lines ([lon, lat]). */
export const pointsOf = (lines: Lines | null | undefined): number[][] =>
  !lines ? [] : lines.type === 'MultiLineString' ? lines.coordinates.flat() : lines.coordinates
