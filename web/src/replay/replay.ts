import type { Latest, LineString, Position, Track, WeatherObservation } from '../api/schema.gen.ts'
import { firstValue, PATHS } from '../dashboard/values.ts'

/** A snapshot of the track as the dashboard's `latest` would have shown it (never null here). */
export type Snapshot = NonNullable<Latest>

/** A good fix of the track, with the distance sailed up to it. */
export interface Fix {
  ms: number
  lon: number
  lat: number
  /** Metres from the track's first fix. */
  run: number
}

/** The snapshots prepared once, so each frame is a binary search and a little arithmetic. */
export interface Replay {
  start: number
  end: number
  snapshots: Snapshot[]
  snapshotMs: number[]
  fixes: Fix[]
  fixMs: number[]
  weather: WeatherObservation[]
  weatherMs: number[]
}

/** What the screen shows at one moment of the replay. */
export interface Frame {
  ms: number
  /** The snapshot the live dashboard would have shown then (null before the first one). */
  latest: Snapshot | null
  /** Where the boat is: between two fixes it moves on the straight line between them. */
  position: Position | null
  /** Heading, else course, else the direction it moves in (rad). */
  direction: number | null
  /** The track sailed so far, ending at `position`. */
  sailed: LineString
  /** Metres sailed and seconds since the start, and their average (m/s). */
  distance: number
  elapsed: number
  avgSpeed: number | null
  weather: WeatherObservation | null
}

const R = 6_371_008.8
const rad = Math.PI / 180

function haversine(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * rad
  const dLon = (bLon - aLon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

function bearing(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const y = Math.sin((bLon - aLon) * rad) * Math.cos(bLat * rad)
  const x = Math.cos(aLat * rad) * Math.sin(bLat * rad) - Math.sin(aLat * rad) * Math.cos(bLat * rad) * Math.cos((bLon - aLon) * rad)
  return (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)
}

/** Index of the last element ≤ ms (−1 when all are later). */
function lastAtOrBefore(sorted: number[], ms: number): number {
  let lo = 0
  let hi = sorted.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! <= ms) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/**
 * Prepares a finished track for the replay. The fixes are each snapshot's own position (a GPS
 * glitch's is null, so it is left out); the distance between them adds up like the track's.
 */
export function prepareReplay(track: Pick<Track, 'start' | 'end'>, snapshots: Snapshot[], weather: WeatherObservation[] = []): Replay {
  const fixes: Fix[] = []
  for (const s of snapshots) {
    const p = s.values['navigation.position'] as Position | null | undefined
    if (!p || typeof p.latitude !== 'number' || typeof p.longitude !== 'number') continue
    const prev = fixes[fixes.length - 1]
    const ms = Date.parse(s.ts)
    if (prev && prev.ms === ms) continue
    const run = prev ? prev.run + haversine(prev.lat, prev.lon, p.latitude, p.longitude) : 0
    fixes.push({ ms, lon: p.longitude, lat: p.latitude, run })
  }
  const sortedWeather = [...weather].sort((a, b) => Date.parse(a.recordTs) - Date.parse(b.recordTs))
  return {
    start: Date.parse(track.start.ts),
    end: Date.parse(track.end.ts),
    snapshots,
    snapshotMs: snapshots.map((s) => Date.parse(s.ts)),
    fixes,
    fixMs: fixes.map((f) => f.ms),
    weather: sortedWeather,
    weatherMs: sortedWeather.map((w) => Date.parse(w.recordTs)),
  }
}

/** The replay at `ms` (clamped to the track's time). */
export function frameAt(r: Replay, at: number): Frame {
  const ms = Math.min(r.end, Math.max(r.start, at))
  const si = lastAtOrBefore(r.snapshotMs, ms)
  const latest = si >= 0 ? r.snapshots[si]! : null

  const fi = lastAtOrBefore(r.fixMs, ms)
  let position: Position | null = null
  let moveDirection: number | null = null
  let distance = 0
  const coordinates: number[][] = []
  if (fi >= 0) {
    for (let k = 0; k <= fi; k++) coordinates.push([r.fixes[k]!.lon, r.fixes[k]!.lat])
    const a = r.fixes[fi]!
    const b = r.fixes[fi + 1]
    if (b && b.ms > a.ms) {
      const f = (ms - a.ms) / (b.ms - a.ms)
      const lat = a.lat + (b.lat - a.lat) * f
      const lon = a.lon + (b.lon - a.lon) * f
      position = { latitude: lat, longitude: lon }
      distance = a.run + (b.run - a.run) * f
      if (f > 0) coordinates.push([lon, lat])
      if (b.lat !== a.lat || b.lon !== a.lon) moveDirection = bearing(a.lat, a.lon, b.lat, b.lon)
    } else {
      position = { latitude: a.lat, longitude: a.lon }
      distance = a.run
    }
  } else if (r.fixes[0]) {
    // before the first fix (the first snapshot had none): the boat waits where the track begins
    position = { latitude: r.fixes[0].lat, longitude: r.fixes[0].lon }
  }

  const elapsed = (ms - r.start) / 1000
  const wi = lastAtOrBefore(r.weatherMs, ms)
  return {
    ms,
    latest,
    position,
    direction: firstValue(latest ?? undefined, PATHS.headingTrue, PATHS.cog, PATHS.headingMagnetic) ?? moveDirection,
    sailed: { type: 'LineString', coordinates },
    distance,
    elapsed,
    avgSpeed: elapsed > 0 ? distance / elapsed : null,
    weather: wi >= 0 ? r.weather[wi]! : null,
  }
}

/** Replay speeds offered (times real time). */
export const SPEEDS = [10, 30, 60, 120, 300, 600, 1200, 3000] as const

/** The speed that plays the track in about a minute: a long passage fast, a short sail slower. */
export function defaultSpeed(durationSeconds: number): number {
  const wanted = durationSeconds / 60
  return SPEEDS.reduce((best, s) => (Math.abs(Math.log(s / wanted)) < Math.abs(Math.log(best / wanted)) ? s : best), SPEEDS[0])
}
