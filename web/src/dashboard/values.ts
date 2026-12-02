import type { Latest, Place, Position, TrackEnd } from '../api/schema.gen.ts'
import { formatPosition } from '../format/units.ts'

/** Signal K paths the dashboard shows (raw SI values, as uploaded by the plugin). */
export const PATHS = {
  sog: 'navigation.speedOverGround',
  stw: 'navigation.speedThroughWater',
  cog: 'navigation.courseOverGroundTrue',
  headingTrue: 'navigation.headingTrue',
  headingMagnetic: 'navigation.headingMagnetic',
  roll: 'navigation.attitude.roll',
  awa: 'environment.wind.angleApparent',
  aws: 'environment.wind.speedApparent',
  tws: 'environment.wind.speedTrue',
  twd: 'environment.wind.directionTrue',
  twa: 'environment.wind.angleTrueWater',
  depthSurface: 'environment.depth.belowSurface',
  depthTransducer: 'environment.depth.belowTransducer',
  houseSoc: 'electrical.batteries.house.capacity.stateOfCharge',
  houseVoltage: 'electrical.batteries.house.voltage',
  houseCurrent: 'electrical.batteries.house.current',
  starterVoltage: 'electrical.batteries.starter.voltage',
} as const

/** A numeric value of the newest snapshot; null when missing or not a number. */
export function value(latest: Latest | undefined, path: string): number | null {
  const v = latest?.values[path]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** First of several paths that has a value (e.g. true heading, else magnetic, else course). */
export function firstValue(latest: Latest | undefined, ...paths: string[]): number | null {
  for (const p of paths) {
    const v = value(latest, p)
    if (v !== null) return v
  }
  return null
}

/** "Kiel, DE"; the position when the place is not known (yet). */
export function placeName(place: Place, position: Position): string {
  if (place) return place.country ? `${place.name}, ${place.country}` : place.name
  return formatPosition(position.latitude, position.longitude)
}

export const endName = (end: TrackEnd) => placeName(end.place, end.position)
