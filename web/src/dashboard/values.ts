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
} as const

export interface Battery {
  /** Signal K battery id: `house`, `starter`, … */
  id: string
  /** State of charge, ratio 0–1. */
  soc: number | null
  voltage: number | null
  /** A; positive = charging, negative = discharging (Signal K). */
  current: number | null
}

const BATTERY = /^electrical\.batteries\.([^.]+)\.(capacity\.stateOfCharge|voltage|current)$/
const BATTERY_ORDER = ['house', 'starter']

/** Every battery in the newest snapshot that has at least one value; house and starter first. */
export function batteries(latest: Latest | undefined): Battery[] {
  const found = new Map<string, Battery>()
  for (const [path, v] of Object.entries(latest?.values ?? {})) {
    const m = BATTERY.exec(path)
    if (!m || typeof v !== 'number' || !Number.isFinite(v)) continue
    const b = found.get(m[1]!) ?? { id: m[1]!, soc: null, voltage: null, current: null }
    if (m[2] === 'voltage') b.voltage = v
    else if (m[2] === 'current') b.current = v
    else b.soc = v
    found.set(b.id, b)
  }
  const rank = (id: string) => (BATTERY_ORDER.includes(id) ? BATTERY_ORDER.indexOf(id) : BATTERY_ORDER.length)
  return [...found.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
}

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
