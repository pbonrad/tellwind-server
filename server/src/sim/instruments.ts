import type { LatLon } from '../tracks/geo.ts'
import { KNOT } from '../tracks/params.ts'

/** Boat state at one snapshot, as the voyage generator knows it. */
export interface BoatState {
  t: number // ms since epoch
  pos: LatLon
  sog: number // m/s
  cog: number // rad, 0…2π
  moving: boolean
  /** Under engine: the alternator charges the starter battery, the boat stays upright. */
  motor?: boolean
  /** Milliseconds since the engine last stopped (surface charge on the starter battery), if it ran before. */
  sinceMotor?: number
}

const TAU = 2 * Math.PI
const DEG = Math.PI / 180

/** Deterministic pseudo-random number in [-1, 1) for (seed, time, channel): same input, same value. */
export function noise(seed: number, t: number, channel: number): number {
  let h = (seed ^ Math.imul(Math.floor(t / 1000) | 0, 0x9e3779b1) ^ Math.imul(channel + 1, 0x85ebca77)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  h ^= h >>> 16
  return (h >>> 0) / 2 ** 31 - 1
}

const wrapSigned = (a: number) => ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI
const wrap = (a: number) => ((a % TAU) + TAU) % TAU
const round = (v: number, digits: number) => Number(v.toFixed(digits))

/**
 * The simulated boat's polar (a ~30 ft cruiser): speed through water (m/s) for a true wind speed
 * (m/s) and angle (degrees off the bow, 0…180). Rises with the wind towards hull speed (~7.3 kn),
 * best on a beam reach, a little slower close-hauled and dead downwind; nothing inside 30°.
 */
export function polarSpeed(tws: number, twaDeg: number): number {
  const a = Math.abs(twaDeg)
  if (a < 30) return 0
  const hull = 7.3 * KNOT
  const base = hull * (1 - Math.exp(-tws / KNOT / 7))
  const angle = 0.7 + 0.3 * Math.sin(((a - 20) * Math.PI) / 180)
  return base * angle
}

/** A slowly changing south-westerly: direction the wind comes from (rad) and speed (m/s). */
export function trueWind(t: number, seed: number): { direction: number; speed: number } {
  const hours = t / 3_600_000
  const direction = wrap((240 + 25 * Math.sin(hours / 7) + 4 * noise(seed, t, 1)) * DEG)
  const speed = Math.max(1, 6 + 2.5 * Math.sin(hours / 5 + 1) + 0.8 * noise(seed, t, 2))
  return { direction, speed }
}

/**
 * All values the Tellwind Logger records, derived consistently from the boat's motion and the
 * wind (Signal K SI units, like the plugin sends them). Wind angles are relative to the heading,
 * positive to starboard; apparent wind is the vector sum of true wind and boat speed.
 */
export function instrumentValues(s: BoatState, seed: number): Record<string, unknown> {
  const wind = trueWind(s.t, seed)
  const variation = 4 * DEG // magnetic variation, east
  const heading = wrap(s.cog + (s.moving ? 3 * DEG * noise(seed, s.t, 3) : 0))
  const stw = s.moving ? Math.max(0, s.sog * (1 + 0.05 * noise(seed, s.t, 4))) : 0

  const twa = wrapSigned(wind.direction - heading)
  const awx = wind.speed * Math.cos(twa) + stw
  const awy = wind.speed * Math.sin(twa)
  const aws = Math.hypot(awx, awy)
  const awa = Math.atan2(awy, awx)

  // heel away from the wind when sailing, a little rocking when moored or under engine
  const heel = s.moving && !s.motor ? Math.min(0.45, 0.025 * aws * Math.abs(Math.sin(awa))) : 0.01 * noise(seed, s.t, 5)
  const roll = s.moving ? -Math.sign(awa) * heel : heel

  // pseudo sea floor: shallow near land-ish positions, deeper in between
  const depth = 4 + 18 * Math.abs(Math.sin(s.pos.lat * 40) * Math.cos(s.pos.lon * 25))

  // house battery: discharges at anchor, charges under way (engine/solar), 0.2 … 1.0
  const hours = s.t / 3_600_000
  const soc = Math.min(1, Math.max(0.2, 0.75 + 0.2 * Math.sin(hours / 9)))
  const houseCurrent = s.moving ? (s.motor ? 18 : 6) + 2 * noise(seed, s.t, 6) : -3.5 + noise(seed, s.t, 7)
  // starter battery: only the alternator charges it (≈ 14.1 V while the engine runs); after the
  // engine stops a surface charge decays from ≈ 13.2 V to its rest of ≈ 12.75 V within ~15 minutes
  const surface = s.sinceMotor === undefined ? 0 : 0.45 * Math.exp(-s.sinceMotor / 300_000)
  const starter = s.motor ? 14.1 + 0.05 * noise(seed, s.t, 11) : 12.75 + surface + 0.03 * noise(seed, s.t, 10)

  return {
    'navigation.speedOverGround': round(s.sog, 3),
    'navigation.speedThroughWater': round(stw, 3),
    'environment.depth.belowSurface': round(depth, 2),
    'environment.depth.belowTransducer': round(depth - 0.5, 2),
    'navigation.headingTrue': round(heading, 4),
    'navigation.headingMagnetic': round(wrap(heading - variation), 4),
    'navigation.courseOverGroundTrue': round(s.cog, 4),
    'navigation.position': { latitude: round(s.pos.lat, 7), longitude: round(s.pos.lon, 7) },
    'environment.wind.angleApparent': round(awa, 4),
    'environment.wind.angleTrueWater': round(twa, 4),
    'environment.wind.directionTrue': round(wind.direction, 4),
    'environment.wind.speedApparent': round(aws, 2),
    'environment.wind.speedTrue': round(wind.speed, 2),
    'navigation.attitude.roll': round(roll, 4),
    'navigation.attitude.pitch': round(0.02 * noise(seed, s.t, 8), 4),
    'electrical.batteries.house.voltage': round(12.1 + 1.0 * soc + 0.05 * noise(seed, s.t, 9), 2),
    'electrical.batteries.house.current': round(houseCurrent, 1),
    'electrical.batteries.house.capacity.stateOfCharge': round(soc, 3),
    'electrical.batteries.starter.voltage': round(starter, 2),
    'electrical.batteries.starter.current': s.motor ? round(4 + noise(seed, s.t, 12), 1) : null,
    'electrical.batteries.starter.capacity.stateOfCharge': null,
  }
}

export { KNOT }
