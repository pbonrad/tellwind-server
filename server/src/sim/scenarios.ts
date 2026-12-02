import type { LatLon } from '../tracks/geo.ts'
import { voyage, type Leg, type VoyageRecord } from './voyage.ts'

/** Harbours (approximate positions on the water). */
export const HARBOURS = {
  kiel: { lat: 54.329, lon: 10.148 },
  laboe: { lat: 54.405, lon: 10.222 },
  holtenau: { lat: 54.3705, lon: 10.148 },
  rendsburg: { lat: 54.3, lon: 9.67 },
  marstal: { lat: 54.853, lon: 10.519 },
  sonderborg: { lat: 54.9105, lon: 9.79 },
  bagenkop: { lat: 54.7535, lon: 10.6745 },
  oslo: { lat: 59.903, lon: 10.73 },
} satisfies Record<string, LatLon>

const H = HARBOURS
const KIEL_LIGHTHOUSE = { lat: 54.4995, lon: 10.2735 }

/** Routes between harbours: waypoints after the start harbour, ending at the destination. */
export const ROUTES: Record<string, { from: LatLon; via: LatLon[] }> = {
  'kiel-laboe': { from: H.kiel, via: [{ lat: 54.355, lon: 10.17 }, H.laboe] },
  'laboe-kiel': { from: H.laboe, via: [{ lat: 54.355, lon: 10.17 }, H.kiel] },
  'kiel-lighthouse-laboe': {
    from: H.kiel,
    via: [{ lat: 54.355, lon: 10.17 }, { lat: 54.42, lon: 10.22 }, KIEL_LIGHTHOUSE, { lat: 54.44, lon: 10.25 }, H.laboe],
  },
  'laboe-marstal': {
    from: H.laboe,
    via: [{ lat: 54.45, lon: 10.25 }, KIEL_LIGHTHOUSE, { lat: 54.65, lon: 10.4 }, { lat: 54.8, lon: 10.48 }, H.marstal],
  },
  'marstal-sonderborg': {
    from: H.marstal,
    via: [{ lat: 54.84, lon: 10.45 }, { lat: 54.8, lon: 10.2 }, { lat: 54.83, lon: 9.98 }, { lat: 54.88, lon: 9.85 }, H.sonderborg],
  },
  'sonderborg-bagenkop': {
    from: H.sonderborg,
    via: [{ lat: 54.86, lon: 9.86 }, { lat: 54.78, lon: 10.1 }, { lat: 54.7, lon: 10.45 }, H.bagenkop],
  },
  'bagenkop-kiel': {
    from: H.bagenkop,
    via: [{ lat: 54.68, lon: 10.55 }, KIEL_LIGHTHOUSE, { lat: 54.42, lon: 10.22 }, { lat: 54.36, lon: 10.17 }, H.kiel],
  },
  'kiel-holtenau': { from: H.kiel, via: [{ lat: 54.35, lon: 10.16 }, H.holtenau] },
  'holtenau-rendsburg': {
    from: H.holtenau,
    via: [{ lat: 54.36, lon: 10.1 }, { lat: 54.34, lon: 10.0 }, { lat: 54.33, lon: 9.9 }, { lat: 54.31, lon: 9.78 }, H.rendsburg],
  },
  'kiel-oslo': {
    from: H.kiel,
    via: [
      { lat: 54.36, lon: 10.17 }, KIEL_LIGHTHOUSE, { lat: 54.7, lon: 10.75 }, { lat: 55.3, lon: 10.95 },
      { lat: 55.85, lon: 11.05 }, { lat: 56.4, lon: 11.4 }, { lat: 57.3, lon: 11.2 }, { lat: 58.0, lon: 10.8 },
      { lat: 58.6, lon: 10.6 }, { lat: 59.3, lon: 10.55 }, { lat: 59.7, lon: 10.6 }, H.oslo,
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

  sail(route: keyof typeof ROUTES, knots: number): this {
    return this.#add([{ route: ROUTES[route]!.via, knots }])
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

/** A live voyage starting now: a short stay, the route, a short stay at the destination. */
export function liveVoyage(route: keyof typeof ROUTES, start: Date, opts: { interval: number; seed: number; knots: number }) {
  return new Itinerary(start, ROUTES[route]!.from, opts)
    .stay(2 * opts.interval)
    .sail(route, opts.knots)
    .stay(3 * opts.interval).records
}
