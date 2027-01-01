import type { Latest, Place, Position, Status, TrackEnd } from '../api/schema.gen.ts'
import { formatPosition } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'

/** On a passage, a wait at a lock or bridge included. */
export const isMoving = (state: Status['state'] | undefined): boolean => state === 'sailing' || state === 'motoring' || state === 'waiting'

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
  depthKeel: 'environment.depth.belowKeel',
} as const

export type DepthKind = 'surface' | 'transducer' | 'keel'

/**
 * The depth to show and which one it is: below surface, else below transducer, else below keel.
 * Signal K reports below transducer always and below surface or keel when the depth instrument
 * has an offset set; the label stays "Depth" like on board, the kind goes into a tooltip.
 */
export function depthOf(latest: Latest | undefined): { value: number; kind: DepthKind } | null {
  for (const [kind, path] of [
    ['surface', PATHS.depthSurface],
    ['transducer', PATHS.depthTransducer],
    ['keel', PATHS.depthKeel],
  ] as const) {
    const v = value(latest, path)
    if (v !== null) return { value: v, kind }
  }
  return null
}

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

/** Every battery in the newest record that has at least one value (its averages); house and starter first. */
export function batteries(latest: Latest | undefined): Battery[] {
  const found = new Map<string, Battery>()
  for (const [path, raw] of Object.entries(latest?.values ?? {})) {
    const m = BATTERY.exec(path)
    const v = central(raw)
    if (!m || v === null) continue
    const b = found.get(m[1]!) ?? { id: m[1]!, soc: null, voltage: null, current: null }
    if (m[2] === 'voltage') b.voltage = v
    else if (m[2] === 'current') b.current = v
    else b.soc = v
    found.set(b.id, b)
  }
  const rank = (id: string) => (BATTERY_ORDER.includes(id) ? BATTERY_ORDER.indexOf(id) : BATTERY_ORDER.length)
  return [...found.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * The representative number of a recorded value (schemaVersion 2): a linear value's average over
 * the interval, an angle's circular mean; null for positions, missing values and anything else.
 */
export function central(v: unknown): number | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (num(o.avg)) return o.avg
  if (num(o.mean)) return o.mean
  return null
}

/** The newest record's value of a path: average (linear) or circular mean (angles); null without one. */
export function value(latest: Latest | undefined, path: string): number | null {
  return central(latest?.values[path])
}

/** The highest value of a linear path in the newest record's interval (e.g. gusts); null without one. */
export function peak(latest: Latest | undefined, path: string): number | null {
  const v = latest?.values[path] as Record<string, unknown> | null | undefined
  return v && num(v.max) ? v.max : null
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

/** A track's or planned route's end, as far as its name goes. */
export type NamedEnd = Pick<TrackEnd, 'position' | 'place'>

export const endName = (end: NamedEnd) => placeName(end.place, end.position)

/** "Kiel", without the country: for cards whose flags show the countries. */
export const shortEndName = (end: NamedEnd) => (end.place ? end.place.name : endName(end))

/** "Kiel → Laboe", or "… → Under way" for a track not yet ended (countries are shown as flags where they matter). */
export const trackRoute = (track: { start: TrackEnd; end: TrackEnd; ended: boolean }) =>
  `${shortEndName(track.start)} → ${track.ended ? shortEndName(track.end) : t('dash.underway')}`

/** The countries a track started and ended in, start first (one when the same, none without places). */
export const trackCountries = (track: { start: NamedEnd; end: NamedEnd; ended: boolean }): string[] => [
  ...new Set([track.start.place?.country, track.ended ? track.end.place?.country : undefined].filter((c): c is string => !!c).map((c) => c.toUpperCase())),
]

const BATTERY_NAMES: Record<string, MessageKey> = { house: 'battery.house', starter: 'battery.starter' }

/** A battery's name from its Signal K id (`electrical.batteries.<id>`): known ones translated, others capitalised. */
export function batteryName(id: string): string {
  const key = BATTERY_NAMES[id]
  return key ? t(key) : id.charAt(0).toUpperCase() + id.slice(1)
}
