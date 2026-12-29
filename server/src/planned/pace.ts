import { KNOT } from '../tracks/params.ts'
import type { Window } from '../registers/hours.ts'
import type { ForecastSeries } from '../weather/provider.ts'
import type { RoutePoint } from './weather.ts'

/**
 * The passage's clock (owner's decisions 2026-12-27): when the boat is where along a planned route, with the current and the time
 * locks and bridges take. The weather, the best departures and the water along a route share one, so they never tell different times.
 * The planning speed is the speed through the water; the wind does not change it (owner's decision of 2026-12-17). Without a current
 * (lakes, canals, past the forecast) the plain speed. Compared with 35 sailed tracks: half the error on the way where there is a
 * tide, no better arrival time (wind and boat speed matter more), so times stay "about". For planning, not for navigation. Pure.
 */

/** The current is looked at anew this often along the way (m) … */
const STEP_M = 926
/** … and at least this often (s): a turning tide counts where the boat is slow. */
const STEP_S = 600
/** Slower than this over ground (m/s) the current is as good as stronger than the boat: it goes on at this speed, and `against` says so. */
export const LEAST_SPEED = 0.5 * KNOT
/**
 * As long as the course stays within this (rad) the boat steers one heading and lets the tide set it to one side and back: only
 * the net drift costs speed (staying on the line made Lymington–Cherbourg 1 h longer than anybody sails it). In a winding
 * channel each reach is such a stretch of its own, so there the boat holds the line.
 */
const SAME_COURSE = (20 * Math.PI) / 180
const HOUR = 3_600_000

/** A lock or an opening bridge on the way: the boat gets there, and goes on `seconds` later. */
export interface Stop {
  /** From where the boat sets out, in the direction sailed (m). */
  along: number
  kind: 'lock' | 'bridge'
  seconds: number
  /** The bridges and locks it stands for (`OnTheWayDto` ids). */
  ids: string[]
  /** When each of them is worked, those whose times are known (0.37). */
  hours?: { id: string; windows: Window[] }[]
}

/**
 * Longer than this (s) the boat does not wait for an opening (owner's decision 2026-12-27): the time is not counted, and the passage
 * is said to end there.
 */
export const MOST_WAIT_S = 2 * 3600

/** How a boat finds a lock or bridge when it gets there. */
export interface Found {
  /** s until all of it is worked, 0 without a need to wait. */
  wait: number
  /** Not worked, and not before a wait too long to count; `until` (ms) null: not within a year. */
  closed: { until: number | null } | null
  /** The one that keeps it waiting or is closed. */
  heldBy: string | null
  /** Those worked only when called. */
  onCall: string[]
}

/** At `ms`. A lock and the bridges at it are passed when all of them are worked. */
export function findAt(stop: Pick<Stop, 'hours'>, ms: number): Found {
  const hours = stop.hours ?? []
  const next = (windows: Window[], t: number) => windows.find((w) => w.to > t)
  let at = ms
  let heldBy: string | null = null
  // one may close while the boat waits for the other: until none moves it on
  for (let round = 0; round < 20; round++) {
    const before = at
    for (const { id, windows } of hours) {
      const w = next(windows, at)
      if (!w) return { wait: 0, closed: { until: null }, heldBy: id, onCall: [] }
      if (w.from <= at) continue
      at = w.from
      heldBy = id
    }
    if (at === before) break
  }
  const onCall = hours.filter(({ windows }) => next(windows, at)?.call).map((h) => h.id)
  const wait = Math.round((at - ms) / 1000)
  return wait > MOST_WAIT_S ? { wait: 0, closed: { until: at }, heldBy, onCall: [] } : { wait, closed: null, heldBy, onCall: [...new Set(onCall)] }
}

export type PassedStop = Stop & Found

export interface Pace {
  /** From the departure to the arrival, stops included. */
  seconds: number
  /** Seconds after the departure the boat gets to a place (m from where it set out); at a lock or bridge: before it. */
  at(along: number): number
  /** Where it is so long after the departure (m); while it waits at a lock, there. */
  alongAt(seconds: number): number
  /** What the current adds to the time under way (s; below 0: saves). */
  current: number
  /** The share of the way whose current is known, 0..1. */
  known: number
  /** The share of the way whose current is only the ocean model's (`WaterCurrent.ocean`), 0..1. */
  ocean: number
  /** Where the current is as strong as the boat or stronger (m): from the first such place to the last; null: nowhere. */
  against: { from: number; to: number } | null
  stops: PassedStop[]
}

export interface Clock {
  /** m, from where the boat sets out to the route's end. */
  distance: number
  /** Whether it was given a forecast of the currents at all. */
  current: boolean
  leave(depart: number): Pace
}

export interface ClockOptions {
  /** m/s through the water */
  speed: number
  reverse: boolean
  /** Sets out this far along the route, in the direction sailed (m). */
  from?: number
  stops?: Stop[]
}

/** The currents of a series as [east, north] (m/s) by point and hour, NaN where unknown; every departure reads them. */
const flows = new WeakMap<ForecastSeries, Flows[]>()
interface Flows {
  at: Float64Array
  /** 1 where it is the ocean model's, by hour. */
  ocean: Uint8Array
}
function flowsOf(series: ForecastSeries): Flows[] {
  let known = flows.get(series)
  if (!known) {
    known = series.points.map((hours) => {
      const out = new Float64Array(series.times.length * 2).fill(NaN)
      const ocean = new Uint8Array(series.times.length)
      hours.forEach((h, k) => {
        const { drift, set, ocean: model } = h?.waterCurrent ?? {}
        if (drift == null || set == null) return
        out[2 * k] = drift * Math.sin(set)
        out[2 * k + 1] = drift * Math.cos(set)
        if (model) ocean[k] = 1
      })
      return { at: out, ocean }
    })
    flows.set(series, known)
  }
  return known
}

interface Cell {
  from: number
  to: number
  course: number
  /** The route points either side and how far between them. */
  a: number
  b: number
  f: number
  /** The locks and bridges at its end. */
  stops: number[]
}

const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

/** `points` as `routePoints` gives them; `series` in their order, null: without the current. */
export function routeClock(points: RoutePoint[], series: ForecastSeries | null, opts: ClockOptions): Clock {
  const length = points.at(-1)?.along ?? 0
  const from = Math.min(Math.max(0, opts.from ?? 0), length)
  const distance = length - from
  const { speed } = opts
  const stops = (opts.stops ?? []).filter((s) => s.along > 0 && s.along <= distance).sort((a, b) => a.along - b.along)
  const flow = series?.times.length ? flowsOf(series) : null
  if (!stops.length && !flow?.some((f) => f.at.some((v) => !Number.isNaN(v)))) return plainClock(distance, speed, flow !== null)

  const way = points
    .map((p, i) => ({ i, along: (opts.reverse ? length - p.along : p.along) - from, course: opts.reverse ? p.bearing + Math.PI : p.bearing }))
    .sort((a, b) => a.along - b.along)
  const cells: Cell[] = []
  for (let k = 1; k < way.length; k++) {
    const [a, b] = [way[k - 1]!, way[k]!]
    const [start, end] = [Math.max(0, a.along), b.along]
    if (end <= start) continue
    const parts = Math.max(2, Math.ceil((end - start) / STEP_M))
    const edges = [...Array.from({ length: parts }, (_, j) => start + ((end - start) * (j + 1)) / parts), ...stops.map((s) => s.along).filter((s) => s > start && s < end)]
    edges.sort((x, y) => x - y)
    let at = start
    for (const to of new Set(edges)) {
      const f = ((at + to) / 2 - a.along) / (b.along - a.along)
      cells.push({ from: at, to, course: (f < 0.5 ? a : b).course, a: a.i, b: b.i, f, stops: stops.flatMap((s, i) => (s.along > at && s.along <= to ? [i] : [])) })
      at = to
    }
  }
  // the first cell of each stretch sailed with one heading
  const starts = cells.length ? [0] : []
  let heading = cells[0]?.course ?? 0
  cells.forEach((c, i) => {
    if (i && turned(c.course, heading) > SAME_COURSE) {
      starts.push(i)
      heading = c.course
    }
  })

  const first = series?.times[0]?.getTime() ?? 0
  const hours = series?.times.length ?? 0
  /** The current at a time (ms) between two hours and two points; the one that is known where the other is not. */
  const found: [number, number] = [0, 0]
  let foundOcean = false
  const flowAt = (c: Cell, t: number): boolean => {
    if (!flow) return false
    const x = (t - first) / HOUR
    const k = Math.floor(x)
    if (x < 0 || x > hours - 1) return false
    const g = x - k
    let [weight, east, north] = [0, 0, 0]
    foundOcean = false
    for (const [i, w] of [[c.a, 1 - c.f], [c.b, c.f]] as const) {
      if (!flow[i]) continue
      const { at, ocean } = flow[i]
      for (const [h, v] of [[k, 1 - g], [k + 1, g]] as const) {
        const share = w * v
        if (share <= 0 || h >= hours || Number.isNaN(at[2 * h]!)) continue
        weight += share
        if (ocean[h]) foundOcean = true
        east += share * at[2 * h]!
        north += share * at[2 * h + 1]!
      }
    }
    if (weight <= 0) return false
    found[0] = east / weight
    found[1] = north / weight
    return true
  }

  return {
    distance,
    current: flow !== null,
    leave(depart) {
      const alongs = [0]
      const times = [0]
      let known = 0
      let ocean = 0
      const there: Found[] = []
      let against: Pace['against'] = null
      /** Sails cells i … j-1 from `start` (s) with a net sideways drift of `net`; kept only the last time round. */
      const sail = (i: number, j: number, start: number, net: number, keep: boolean) => {
        const through = Math.sqrt(Math.max(0, speed * speed - net * net))
        let [t, sideways, sailing] = [start, 0, 0]
        for (let n = i; n < j; n++) {
          const c = cells[n]!
          let left = c.to - c.from
          while (left > 1e-6) {
            // half a step on: at its beginning a turning tide would always come too late
            const flowing = flowAt(c, depart + (t + Math.min(STEP_S, left / speed) / 2) * 1000)
            const [e, no] = flowing ? found : [0, 0]
            const over = through + e * Math.sin(c.course) + no * Math.cos(c.course)
            const ground = Math.max(LEAST_SPEED, over)
            const dt = Math.min(STEP_S, left / ground)
            const d = Math.min(left, ground * dt)
            sideways += (e * Math.cos(c.course) - no * Math.sin(c.course)) * dt
            sailing += dt
            t += dt
            left -= d
            if (!keep) continue
            if (flowing) known += d
            if (flowing && foundOcean) ocean += d
            if (over < LEAST_SPEED) against = { from: against?.from ?? c.to - left - d, to: c.to - left }
            alongs.push(left > 1e-6 ? c.to - left : c.to)
            times.push(t)
          }
          if (c.stops.length) {
            for (const i of c.stops) {
              there[i] = findAt(stops[i]!, depart + t * 1000)
              t += there[i]!.wait + stops[i]!.seconds
            }
            if (keep) {
              alongs.push(c.to)
              times.push(t)
            }
          }
        }
        return { t, net: sailing ? sideways / sailing : 0 }
      }
      let t = 0
      starts.forEach((i, k) => {
        const j = starts[k + 1] ?? cells.length
        let net = 0
        for (let round = 0; round < 3; round++) ({ net } = sail(i, j, t, net, false))
        t = sail(i, j, t, net, true).t
      })
      const passed = stops.map((s, i): PassedStop => ({ ...s, ...(there[i] ?? findAt(s, depart + t * 1000)) }))
      const waiting = passed.reduce((sum, s) => sum + s.seconds + s.wait, 0)
      const read = (xs: number[], ys: number[], x: number) => {
        if (x <= 0) return 0
        let [lo, hi] = [0, xs.length - 1]
        if (x > xs[hi]!) return ys[hi]!
        // the first that is not before x: at a lock the boat's arrival there
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (xs[mid]! < x) lo = mid + 1
          else hi = mid
        }
        if (lo === 0) return ys[0]!
        const span = xs[lo]! - xs[lo - 1]!
        return ys[lo - 1]! + (span > 0 ? (x - xs[lo - 1]!) / span : 1) * (ys[lo]! - ys[lo - 1]!)
      }
      return {
        seconds: t,
        at: (along) => read(alongs, times, along),
        alongAt: (seconds) => read(times, alongs, seconds),
        current: t - waiting - distance / speed,
        known: distance > 0 ? Math.min(1, known / distance) : 0,
        ocean: distance > 0 ? Math.min(1, ocean / distance) : 0,
        against,
        stops: passed,
      }
    },
  }
}

/** The first place on the way that is not worked before a wait too long to count; null: none. */
export const closedAt = (p: Pick<Pace, 'stops'>): PassedStop | null => p.stops.find((s) => s.closed) ?? null

/** At one speed, with the locks and bridges `stops` (m from where the boat sets out), leaving at `depart` (ms). */
export const steadyPace = (distance: number, speed: number, stops: Stop[], depart: number): Pace =>
  routeClock([0, distance].map((along) => ({ lat: 0, lon: 0, along, bearing: 0 })), null, { speed, reverse: false, stops }).leave(depart)

/** One speed all the way. */
export function plainClock(distance: number, speed: number, current = false): Clock {
  const pace: Pace = {
    seconds: distance / speed,
    at: (along) => along / speed,
    alongAt: (seconds) => seconds * speed,
    current: 0,
    known: 0,
    ocean: 0,
    against: null,
    stops: [],
  }
  return { distance, current, leave: () => pace }
}
