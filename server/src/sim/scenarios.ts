import type { LatLon } from '../tracks/geo.ts'
import { voyage, type Leg, type VoyageRecord } from './voyage.ts'

/** Harbours: berths on the water (checked against OpenStreetMap water areas, see ROUTES). */
export const HARBOURS = {
  kiel: { lat: 54.3288, lon: 10.1483 },
  laboe: { lat: 54.4034, lon: 10.2191 },
  holtenau: { lat: 54.3691, lon: 10.1457 },
  rendsburg: { lat: 54.3063, lon: 9.667 },
  marstal: { lat: 54.8546, lon: 10.5219 },
  sonderborg: { lat: 54.9099, lon: 9.7853 },
  bagenkop: { lat: 54.7535, lon: 10.6745 },
  oslo: { lat: 59.903, lon: 10.73 },
} satisfies Record<string, LatLon>

const H = HARBOURS

/**
 * Routes between harbours: waypoints after the start harbour, ending at the destination. They
 * stay on the water, a few hundred metres off the shore (found by a shortest path over
 * OpenStreetMap water areas as OpenFreeMap draws them, then checked every 50 m at zoom 14), so
 * screenshots and demos never show a boat crossing land. The lock at Holtenau is the only
 * exception: the canal route passes its gates.
 */
export const ROUTES: Record<string, { from: LatLon; via: LatLon[] }> = {
  'kiel-laboe': {
    from: H.kiel,
    via: [
      { lat: 54.3365, lon: 10.1604 }, { lat: 54.3891, lon: 10.1971 }, { lat: 54.4028, lon: 10.2169 },
      { lat: 54.4036, lon: 10.2171 }, { lat: 54.4036, lon: 10.2174 }, { lat: 54.4035, lon: 10.2176 }, H.laboe,
    ],
  },
  'laboe-kiel': {
    from: H.laboe,
    via: [
      { lat: 54.4035, lon: 10.2176 }, { lat: 54.4036, lon: 10.2174 }, { lat: 54.4036, lon: 10.2171 },
      { lat: 54.4028, lon: 10.2169 }, { lat: 54.3891, lon: 10.1971 }, { lat: 54.3365, lon: 10.1604 }, H.kiel,
    ],
  },
  'kiel-lighthouse-laboe': {
    from: H.kiel,
    via: [
      { lat: 54.3402, lon: 10.1608 }, { lat: 54.4994, lon: 10.2736 }, { lat: 54.4039, lon: 10.2162 },
      { lat: 54.4037, lon: 10.2164 }, { lat: 54.4036, lon: 10.2167 }, { lat: 54.4036, lon: 10.2169 },
      { lat: 54.4036, lon: 10.2171 }, { lat: 54.4036, lon: 10.2174 }, { lat: 54.4035, lon: 10.2176 }, H.laboe,
    ],
  },
  'laboe-marstal': {
    from: H.laboe,
    via: [
      { lat: 54.4035, lon: 10.2176 }, { lat: 54.4035, lon: 10.2174 }, { lat: 54.4036, lon: 10.2171 },
      { lat: 54.4036, lon: 10.2169 }, { lat: 54.4036, lon: 10.2167 }, { lat: 54.4037, lon: 10.2164 },
      { lat: 54.4039, lon: 10.2162 }, { lat: 54.4992, lon: 10.2736 }, { lat: 54.8493, lon: 10.5394 },
      { lat: 54.8554, lon: 10.5245 }, { lat: 54.8563, lon: 10.5233 }, { lat: 54.8562, lon: 10.5232 },
      H.marstal,
    ],
  },
  'marstal-sonderborg': {
    from: H.marstal,
    via: [
      { lat: 54.8528, lon: 10.5338 }, { lat: 54.8453, lon: 10.5387 }, { lat: 54.8146, lon: 10.4184 },
      { lat: 54.8542, lon: 9.9273 }, { lat: 54.8684, lon: 9.8774 }, { lat: 54.9009, lon: 9.7857 },
      { lat: 54.9079, lon: 9.7816 }, H.sonderborg,
    ],
  },
  'sonderborg-bagenkop': {
    from: H.sonderborg,
    via: [
      { lat: 54.9071, lon: 9.7818 }, { lat: 54.9014, lon: 9.7848 }, { lat: 54.8628, lon: 9.8945 },
      { lat: 54.8508, lon: 9.9528 }, H.bagenkop,
    ],
  },
  'bagenkop-kiel': {
    from: H.bagenkop,
    via: [
      { lat: 54.7533, lon: 10.6661 }, { lat: 54.4994, lon: 10.2735 }, { lat: 54.3284, lon: 10.1516 }, H.kiel,
    ],
  },
  'kiel-holtenau': {
    from: H.kiel,
    via: [
      { lat: 54.3379, lon: 10.1604 }, { lat: 54.3677, lon: 10.151 }, { lat: 54.3688, lon: 10.1457 },
      H.holtenau,
    ],
  },
  'holtenau-rendsburg': {
    from: H.holtenau,
    via: [
      { lat: 54.369, lon: 10.1438 }, { lat: 54.3694, lon: 10.1433 }, { lat: 54.3697, lon: 10.1396 },
      { lat: 54.37, lon: 10.139 }, { lat: 54.3697, lon: 10.1374 }, { lat: 54.3681, lon: 10.1337 },
      { lat: 54.3697, lon: 10.1129 }, { lat: 54.3715, lon: 10.098 }, { lat: 54.3694, lon: 10.0794 },
      { lat: 54.3607, lon: 10.0597 }, { lat: 54.3597, lon: 10.0485 }, { lat: 54.3607, lon: 10.0336 },
      { lat: 54.3604, lon: 10.0224 }, { lat: 54.36, lon: 10.0218 }, { lat: 54.3563, lon: 10.0085 },
      { lat: 54.3476, lon: 9.992 }, { lat: 54.3439, lon: 9.9787 }, { lat: 54.3408, lon: 9.9382 },
      { lat: 54.3439, lon: 9.9211 }, { lat: 54.3622, lon: 9.8615 }, { lat: 54.3635, lon: 9.8476 },
      { lat: 54.3628, lon: 9.8013 }, { lat: 54.3591, lon: 9.7853 }, { lat: 54.3259, lon: 9.7203 },
      { lat: 54.3125, lon: 9.7038 }, { lat: 54.3107, lon: 9.6872 }, { lat: 54.3097, lon: 9.6846 },
      { lat: 54.3094, lon: 9.6766 }, H.rendsburg,
    ],
  },
  'kiel-oslo': {
    from: H.kiel,
    via: [
      { lat: 54.3428, lon: 10.1638 }, { lat: 54.4991, lon: 10.2739 }, { lat: 54.7496, lon: 10.9706 },
      { lat: 54.8496, lon: 10.9489 }, { lat: 55.3295, lon: 10.9901 }, { lat: 55.3386, lon: 10.9936 },
      { lat: 55.3585, lon: 10.9955 }, { lat: 55.7621, lon: 10.8623 }, { lat: 56.0496, lon: 11.2011 },
      { lat: 56.5995, lon: 11.3015 }, { lat: 57.2495, lon: 11.4012 }, { lat: 57.9993, lon: 10.8021 },
      { lat: 58.9995, lon: 10.5502 }, { lat: 59.2252, lon: 10.5915 }, { lat: 59.2273, lon: 10.589 },
      { lat: 59.5426, lon: 10.5834 }, { lat: 59.5754, lon: 10.6259 }, { lat: 59.6598, lon: 10.6156 },
      { lat: 59.6825, lon: 10.608 }, { lat: 59.7426, lon: 10.5735 }, { lat: 59.8278, lon: 10.6043 },
      { lat: 59.8291, lon: 10.6053 }, { lat: 59.8862, lon: 10.6735 }, H.oslo,
    ],
  },
}

export interface Scenario {
  description: string
  /** Default first day, in days before today (UTC). */
  daysAgo: number
  build(firstDay: Date, opts: { interval: number; seed: number }): VoyageRecord[]
}

const DAY = 86_400_000
const at = (day: Date, hour: number, minute = 0) => new Date(day.getTime() + hour * 3_600_000 + minute * 60_000)

/**
 * Builds a voyage from segments that each start where the previous one ended. `stayUntil` fills
 * the time until a clock time (e.g. tomorrow's departure) with stationary snapshots.
 */
/** Routes motored all the way: in the Kiel Canal, sailing is not allowed. */
const MOTOR_ROUTES = new Set<string>(['kiel-holtenau', 'holtenau-rendsburg'])

class Itinerary {
  readonly records: VoyageRecord[] = []
  #pos: LatLon
  #t: number
  readonly #opts: { interval: number; seed: number }

  constructor(start: Date, from: LatLon, opts: { interval: number; seed: number }) {
    this.#pos = from
    this.#t = start.getTime()
    this.#opts = opts
  }

  #add(legs: Leg[]): this {
    const first = this.records.length === 0
    const v = voyage(new Date(this.#t).toISOString(), legs, {
      from: this.#pos,
      interval: this.#opts.interval,
      instruments: { seed: this.#opts.seed },
    })
    // each segment repeats its start snapshot; keep it only for the very first one
    this.records.push(...(first ? v.records : v.records.slice(1)))
    this.#pos = v.end
    this.#t = v.endTs
    return this
  }

  stay(minutes: number, jitter = 0): this {
    return this.#add([{ stay: minutes, ...(jitter ? { jitter } : {}) }])
  }

  stayUntil(time: Date): this {
    const minutes = Math.floor((time.getTime() - this.#t) / 60_000 / this.#opts.interval) * this.#opts.interval
    return minutes > 0 ? this.stay(minutes) : this
  }

  /** Sails a route; under engine for the first and last 15 minutes (harbours), the Kiel Canal all the way (no sailing there). */
  sail(route: keyof typeof ROUTES, knots: number): this {
    const motor = MOTOR_ROUTES.has(route) ? true : { start: 15, end: 15 }
    return this.#add([{ route: ROUTES[route]!.via, knots, motor, polar: true }])
  }
}

export const SCENARIOS: Record<string, Scenario> = {
  'day-trip': {
    description: 'Kiel → Kiel lighthouse → lunch in Laboe → back to Kiel (one day)',
    daysAgo: 1,
    build: (day, o) =>
      new Itinerary(at(day, 6), H.kiel, o)
        .stayUntil(at(day, 9))
        .sail('kiel-lighthouse-laboe', 5.5)
        .stay(120)
        .sail('laboe-kiel', 5)
        .stayUntil(at(day, 20)).records,
  },
  lock: {
    description: 'Kiel → Kiel Canal with a 40-minute wait at the Holtenau lock → Rendsburg (two tracks to merge)',
    daysAgo: 2,
    build: (day, o) =>
      new Itinerary(at(day, 7), H.kiel, o)
        .stayUntil(at(day, 8))
        .sail('kiel-holtenau', 4)
        .stay(40)
        .sail('holtenau-rendsburg', 6)
        .stay(60).records,
  },
  week: {
    description: 'A week of harbour hopping Kiel → Laboe → Marstal (DK) → Sønderborg (DK) → Bagenkop (DK) → Kiel, with rest days',
    daysAgo: 9,
    build: (day, o) => {
      const d = (n: number) => new Date(day.getTime() + n * DAY)
      return new Itinerary(at(day, 12), H.kiel, o)
        .stayUntil(at(d(0), 14))
        .sail('kiel-laboe', 5)
        .stayUntil(at(d(1), 9))
        .sail('laboe-marstal', 6)
        .stayUntil(at(d(3), 9)) // rest day in Marstal
        .sail('marstal-sonderborg', 5.5)
        .stayUntil(at(d(4), 10))
        .sail('sonderborg-bagenkop', 6)
        .stayUntil(at(d(5), 8))
        .sail('bagenkop-kiel', 6.5)
        .stayUntil(at(d(6), 18)).records // rest day in Kiel
    },
  },
  passage: {
    description: 'Kiel → Oslo non-stop through the Great Belt and the Kattegat (about 3 days)',
    daysAgo: 20,
    build: (day, o) =>
      new Itinerary(at(day, 8), H.kiel, o)
        .stay(60)
        .sail('kiel-oslo', 6)
        .stay(120).records,
  },
}

/** Lying at a berth from now on, for `minutes` (live: the boat at home, online and moored). */
export function mooredVoyage(harbour: keyof typeof HARBOURS, start: Date, opts: { interval: number; seed: number; minutes: number }) {
  return new Itinerary(start, HARBOURS[harbour], opts).stay(Math.max(opts.interval, Math.floor(opts.minutes / opts.interval) * opts.interval)).records
}

/** A live voyage starting now: a short stay, the route, a short stay at the destination. */
export function liveVoyage(route: keyof typeof ROUTES, start: Date, opts: { interval: number; seed: number; knots: number }) {
  return new Itinerary(start, ROUTES[route]!.from, opts)
    .stay(2 * opts.interval)
    .sail(route, opts.knots)
    .stay(3 * opts.interval).records
}
