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
  svendborg: { lat: 55.0565, lon: 10.617 },
  nyborg: { lat: 55.3061, lon: 10.7883 },
  kerteminde: { lat: 55.4515, lon: 10.668 },
  bogense: { lat: 55.5692, lon: 10.0793 },
  middelfart: { lat: 55.493, lon: 9.729 },
  assens: { lat: 55.2715, lon: 9.883 },
  faaborg: { lat: 55.093, lon: 10.235 },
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
  // round the island of Funen, one after the other (scenario `funen`)
  'svendborg-nyborg': {
    from: H.svendborg,
    via: [
      { lat: 55.0552, lon: 10.6387 }, { lat: 55.0363, lon: 10.6514 }, { lat: 55.0316, lon: 10.6647 },
      { lat: 55.0276, lon: 10.6719 }, { lat: 55.0299, lon: 10.7603 }, { lat: 55.0639, lon: 10.7767 },
      { lat: 55.1021, lon: 10.8026 }, { lat: 55.1399, lon: 10.8302 },
      { lat: 55.19, lon: 10.8345 }, { lat: 55.24, lon: 10.8315 }, { lat: 55.2847, lon: 10.8198 },
      { lat: 55.3046, lon: 10.7902 }, { lat: 55.3052, lon: 10.7883 }, H.nyborg,
    ],
  },
  'nyborg-kerteminde': {
    from: H.nyborg,
    via: [
      { lat: 55.3052, lon: 10.7883 }, { lat: 55.3046, lon: 10.7902 }, { lat: 55.2832, lon: 10.8269 },
      { lat: 55.2849, lon: 10.875 }, { lat: 55.3132, lon: 10.8665 }, { lat: 55.3466, lon: 10.8626 },
      { lat: 55.38, lon: 10.8601 }, { lat: 55.4041, lon: 10.8055 }, { lat: 55.4283, lon: 10.7373 },
      H.kerteminde,
    ],
  },
  'kerteminde-bogense': {
    from: H.kerteminde,
    via: [
      { lat: 55.4684, lon: 10.7177 }, { lat: 55.4846, lon: 10.7787 }, { lat: 55.4999, lon: 10.8404 },
      { lat: 55.5467, lon: 10.7745 }, { lat: 55.5964, lon: 10.6885 }, { lat: 55.6449, lon: 10.6002 },
      { lat: 55.6498, lon: 10.4757 }, { lat: 55.6638, lon: 10.3325 }, { lat: 55.6799, lon: 10.19 },
      { lat: 55.6482, lon: 10.1521 }, { lat: 55.609, lon: 10.1148 }, H.bogense,
    ],
  },
  'bogense-middelfart': {
    from: H.bogense,
    via: [
      { lat: 55.5692, lon: 10.0798 }, { lat: 55.572, lon: 10.0736 }, { lat: 55.5632, lon: 9.9923 },
      { lat: 55.5584, lon: 9.8963 }, { lat: 55.555, lon: 9.8001 }, { lat: 55.5427, lon: 9.7535 },
      { lat: 55.5161, lon: 9.7406 }, { lat: 55.5197, lon: 9.6793 }, { lat: 55.5101, lon: 9.6748 },
      { lat: 55.4921, lon: 9.7053 }, H.middelfart,
    ],
  },
  'middelfart-assens': {
    from: H.middelfart,
    via: [
      { lat: 55.4678, lon: 9.7135 }, { lat: 55.4297, lon: 9.7239 }, { lat: 55.3849, lon: 9.728 },
      { lat: 55.34, lon: 9.7301 }, { lat: 55.3248, lon: 9.7495 }, { lat: 55.3085, lon: 9.7751 },
      { lat: 55.2926, lon: 9.8014 }, H.assens,
    ],
  },
  'assens-faaborg': {
    from: H.assens,
    via: [
      { lat: 55.2658, lon: 9.8762 }, { lat: 55.2486, lon: 9.8634 }, { lat: 55.2049, lon: 9.8897 },
      { lat: 55.1526, lon: 9.9111 }, { lat: 55.1, lon: 9.9301 }, { lat: 55.0867, lon: 9.9886 },
      { lat: 55.0753, lon: 10.0591 }, { lat: 55.0649, lon: 10.1301 }, { lat: 55.0664, lon: 10.1856 },
      { lat: 55.0577, lon: 10.2093 }, { lat: 55.0649, lon: 10.2208 }, { lat: 55.0808, lon: 10.2326 },
      H.faaborg,
    ],
  },
  'faaborg-svendborg': {
    from: H.faaborg,
    via: [
      { lat: 55.0812, lon: 10.2642 }, { lat: 55.0657, lon: 10.2955 }, { lat: 55.0496, lon: 10.3261 },
      { lat: 55.0483, lon: 10.3605 }, { lat: 55.0401, lon: 10.3864 }, { lat: 55.0323, lon: 10.4181 },
      { lat: 55.025, lon: 10.4501 },
      { lat: 55.027, lon: 10.5473 }, { lat: 55.0424, lon: 10.5855 }, { lat: 55.053, lon: 10.6171 },
      H.svendborg,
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
  funen: {
    description: 'Once round the island of Funen (DK) in a week, from Svendborg and back, seven day sails',
    daysAgo: 7,
    build: (day, o) => {
      const trip = new Itinerary(at(day, 7), H.svendborg, o)
      const legs = ['svendborg-nyborg', 'nyborg-kerteminde', 'kerteminde-bogense', 'bogense-middelfart', 'middelfart-assens', 'assens-faaborg', 'faaborg-svendborg']
      legs.forEach((leg, i) => trip.stayUntil(at(new Date(day.getTime() + i * DAY), 8)).sail(leg, 5.5))
      return trip.stayUntil(at(new Date(day.getTime() + (legs.length - 1) * DAY), 20)).records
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
