import { destination, haversine, type LatLon } from '../tracks/geo.ts'
import { KNOT } from '../tracks/params.ts'
import { summariseSamples } from '../aggregate.ts'
import type { IntervalRecord } from '../records.ts'
import { instrumentValues, polarSpeed, trueWind } from './instruments.ts'

/**
 * A voyage is a list of legs:
 * - `stay`: lie still for some minutes (optionally with GPS jitter in metres)
 * - `sail`: sail some minutes on a fixed bearing
 * - `route`: sail through waypoints at a speed until the last one is reached
 * - `gap`: no snapshots for some minutes (plugin or Signal K off), position unchanged
 *
 * `motor` (with instruments): under engine the whole leg (`true`), or its first and last minutes
 * (out of and into the harbour). With instruments the engine also runs while the wind is too light
 * to sail (below `LIGHT_WIND`).
 *
 * `polar` (route, with instruments): while sailing, the speed follows the simulated boat's polar
 * (`polarSpeed`) for the wind and course of each interval instead of `knots`; closer than
 * `MOTOR_TWA` to the wind it motors at `knots` (the skipper doesn't tack through the harbours).
 */
export type Motor = boolean | { start: number; end: number }
export type Leg =
  | { stay: number; jitter?: number }
  | { sail: number; knots: number; bearing: number; motor?: Motor }
  | { route: LatLon[]; knots: number; motor?: Motor; polar?: boolean }
  | { gap: number }

/** True wind (m/s) below which the simulated skipper motors (≈ 4 kn). */
export const LIGHT_WIND = 2.1
/** True wind angle (degrees) closer than which the simulated skipper motors. */
export const MOTOR_TWA = 30

/** A record as the plugin uploads it (schemaVersion 2): one interval ending at `ts`. */
export type VoyageRecord = IntervalRecord

/** The boat's state is sampled this often inside an interval (seconds) and summarised. */
const SAMPLE_SECONDS = 10

export interface VoyageOptions {
  from?: LatLon
  /** Minutes per record (the plugin's interval). */
  interval?: number
  /**
   * Record every value the plugin records (wind, heel, depth, batteries …), derived
   * consistently and reproducibly from this seed. Without it: position and SOG only.
   */
  instruments?: { seed: number }
}

export const KIEL: LatLon = { lat: 54.3233, lon: 10.1394 }

/** Initial great-circle bearing from a to b, in degrees. */
export function bearing(a: LatLon, b: LatLon): number {
  const r = Math.PI / 180
  const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r)
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r)
  return ((Math.atan2(y, x) / r) + 360) % 360
}

/**
 * Records every `interval` minutes from `start`, as the plugin would upload them: each one
 * summarises the interval ending at its `ts` (avg/min/max of the linear values, circular means of
 * the angles, the position at the end). Returns the records and the end position and time.
 */
export function voyage(
  start: string,
  legs: Leg[],
  opts: VoyageOptions = {},
): { records: VoyageRecord[]; end: LatLon; endTs: number } {
  const interval = opts.interval ?? 5
  const stepMs = interval * 60_000
  let pos = opts.from ?? KIEL
  let cog = 0 // degrees
  let t = Date.parse(start)
  const records: VoyageRecord[] = []
  /** When the engine last stopped (ms), for the starter battery's surface charge. */
  let motorStopped: number | undefined
  let motorWasOn = false
  /** One record for the interval ending now (`t`), the boat going from `from` to `to`. */
  const push = (from: LatLon, to: LatLon, sog: number, moving: boolean, planned = false) => {
    const seconds = interval * 60
    const count = Math.max(1, Math.round(seconds / SAMPLE_SECONDS))
    const step = seconds / count
    const samples = []
    for (let k = 1; k <= count; k++) {
      const f = k / count
      const p = { lat: from.lat + (to.lat - from.lat) * f, lon: from.lon + (to.lon - from.lon) * f }
      const ts = t - (seconds - k * step) * 1000
      const motor = !!opts.instruments && moving && (planned || trueWind(ts, opts.instruments.seed).speed < LIGHT_WIND)
      if (motorWasOn && !motor) motorStopped = ts
      motorWasOn = motor
      samples.push({
        seconds: step,
        values: opts.instruments
          ? instrumentValues(
              { t: ts, pos: p, sog, cog: (cog * Math.PI) / 180, moving, motor, ...(motorStopped === undefined ? {} : { sinceMotor: ts - motorStopped }) },
              opts.instruments.seed,
            )
          : { 'navigation.position': { latitude: p.lat, longitude: p.lon }, 'navigation.speedOverGround': sog },
      })
    }
    records.push({ ts: new Date(t).toISOString(), intervalSeconds: seconds, samples: seconds, values: summariseSamples(samples) })
  }
  push(pos, pos, 0, false)
  let n = 0
  for (const leg of legs) {
    if ('gap' in leg) {
      t += leg.gap * 60_000
      continue
    }
    if ('route' in leg) {
      const motorSpeed = leg.knots * KNOT
      const waypoints = [...leg.route]
      let total = 0 // the route's length (m)
      for (let i = 0, p = pos; i < waypoints.length; p = waypoints[i]!, i++) total += haversine(p, waypoints[i]!)
      let done = 0 // metres sailed so far
      while (waypoints.length) {
        t += stepMs
        const from = pos
        // under engine out of the harbour (from the start) and into the next one (to the end)
        let planned =
          leg.motor === true ||
          (typeof leg.motor === 'object' && (done < leg.motor.start * 60 * motorSpeed || total - done <= leg.motor.end * 60 * motorSpeed))
        let speed = motorSpeed
        if (leg.polar && opts.instruments && !planned) {
          const wind = trueWind(t - stepMs / 2, opts.instruments.seed)
          const twa = Math.abs(((((wind.direction * 180) / Math.PI - bearing(pos, waypoints[0]!)) % 360) + 540) % 360 - 180)
          if (wind.speed < LIGHT_WIND || twa < MOTOR_TWA) planned = true
          else speed = polarSpeed(wind.speed, twa)
        }
        let left = speed * interval * 60
        while (left > 0 && waypoints.length) {
          const next = waypoints[0]!
          const d = haversine(pos, next)
          cog = bearing(pos, next)
          if (d <= left) {
            pos = next
            left -= d
            waypoints.shift()
          } else {
            pos = destination(pos, cog, left)
            left = 0
          }
        }
        push(from, pos, speed, true, planned)
        done += speed * interval * 60 - left
      }
      continue
    }
    const steps = Math.round(('stay' in leg ? leg.stay : leg.sail) / interval)
    for (let i = 0; i < steps; i++) {
      t += stepMs
      if ('stay' in leg) {
        // deterministic jitter around the anchored position
        const j = leg.jitter ?? 0
        const p = j ? destination(pos, (n++ * 137) % 360, j) : pos
        push(p, p, j ? 0.1 : 0, false)
      } else {
        cog = leg.bearing
        const from = pos
        pos = destination(pos, leg.bearing, leg.knots * KNOT * interval * 60)
        push(from, pos, leg.knots * KNOT, true, leg.motor === true)
      }
    }
  }
  return { records, end: pos, endTs: t }
}
