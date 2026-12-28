import type { Pool } from '../db.ts'
import { distances, part } from '../geo/line.ts'
import { BERTH_M, believed, JOIN_M, SHORTEST_TIGHT_M, SPARE_M, unsureAt, type Beside, type DepthSamples } from '../seascape/along.ts'
import { correctionFor, highWaterRise, isTideless, lowWaterAt, TIDELESS_M } from '../seascape/datum.ts'
import { depthsOf, storedDepths, type DepthDto, type RiseAt } from '../seascape/routes.ts'
import type { Levels } from '../tides/levels.ts'
import { TIDAL_M } from '../tides/gauges.ts'
import { plainClock, type Clock, type Pace } from './pace.ts'

/**
 * When there is enough water along a planned route (0.36.0): every quarter of an hour of the coming week as a departure, and at each
 * shallow place the depth at the lowest tide plus how high the water stands above that when the boat passes, by the passage's clock (planned/pace.ts).
 * Only places that are tight or too shallow at the lowest tide, or could be with an offshore wind, are looked at, by the rules of
 * seascape/along.ts (nothing beside locks, bridges and harbours, nor what is unsure there, nor where it is tight for less than 100 m). Lakes and seas without a tide keep
 * their lowest level: no departure changes them, so they are no part of the windows, and one that is too shallow is told apart (`always`; owner 2026-12-25).
 * Queues at a lock and waiting for the tide are not known. A forecast from old surveys, never for navigation: it does not say that the boat fits.
 */
const MINUTE = 60_000
export const STEP_MS = 15 * MINUTE
export const AHEAD_MS = 7 * 86_400_000
/** The level's curve at a place, close enough to read between. */
const CURVE_MS = 10 * MINUTE
/** Samples so close together (m) are passed at the same time and count as one, the shallowest. */
const BLOCK_M = 250
/** A wind off the land may take the water this far below the lowest tide (cm). */
const BELOW_CM = 100
/** Departures with this much less water (cm) than a tide's best still count as its most, and those half an hour either side of it. */
const NEAR_BEST_CM = 10
const NEAR_BEST_STEPS = 2
/** Two high waters are further apart than this (steps, 5 hours); the two of a double one are not. */
const TIDE_STEPS = 20

export type WaterKind = 'enough' | 'tight' | 'shallow'

export interface WaterWindowDto {
  /** The first and last departure (quarters of an hour) of a run alike. */
  from: string
  to: string
  kind: 'enough' | 'tight'
}

/** Round one high water where there is never even just enough: the departures with the most water. */
export interface MostWaterDto {
  from: string
  to: string
  /** The departure with the most, and the least depth on the way then (m). */
  best: string
  depth: number
  /** The same for every departure (quarters of an hour) from `from` to `to`. */
  depths: number[]
}

export interface RouteWaterDto {
  /** no_tide: no tide gauge near enough to a shallow place; failed: the gauges are out of reach. */
  status: 'ready' | 'pending' | 'no_draft' | 'no_tide' | 'failed'
  reverse: boolean
  speed: number
  /** The current counts in when the boat passes, as in the weather along the route; false: its forecast could not be had. */
  current: boolean
  /** The departures looked at. */
  from: string
  to: string
  windows: WaterWindowDto[]
  /** The shallowest place without a tide that has less than the draft: too shallow whenever the boat leaves. */
  always: { distance: number; position: { latitude: number; longitude: number }; depth: number } | null
  /** The place that decides for the most departures; null where every one has enough. */
  decides: { distance: number; position: { latitude: number; longitude: number }; depth: number } | null
  /** Where no departure has even just enough: the least depth on the way at the best one (m); else null. */
  atBest: number | null
  /** Then the times with the most water, tide by tide (owner, 2026-12-26: the skipper may know better that it fits); none where it falls dry even so. */
  most: MostWaterDto[]
  /** The wind counts up to then; null: the tide alone. */
  windUntil: string | null
  /** The marks at the departure asked for. */
  passing: { depart: string; stretches: DepthDto[]; tooShallow: number } | null
}

export interface WaterChoice {
  speed: number
  reverse: boolean
  /** Sets out this far along the route, in the direction sailed (m). */
  from: number
  depart: Date | null
  now: number
  /** With the current, locks and bridges, for the same speed, direction and `from`; without one the speed all the way. */
  clock?: Clock
}

export type LevelsAt = (lat: number, lon: number, times: number[], sea: boolean) => Promise<Levels>

/** A shallow place: where along the route, its least depth at the lowest tide, and how much more there has to be for enough (cm; below 0: that much to spare). */
interface Spot {
  at: number
  depth: number
  lack: number
  place: Place | null
}
/** How high the water stands above the lowest tide the depths were taken down to (cm), every CURVE_MS from the first time on. */
interface Place {
  lat: number
  lon: number
  sea: boolean
  curve: Float64Array | null
}

const iso = (t: number) => new Date(t).toISOString()

/** When a line has enough water for a draft (m), from its depths. Throws when the gauges cannot be asked. */
export async function waterAlong(samples: DepthSamples, line: number[][], beside: Beside[], draft: number, levelsAt: LevelsAt, choice: WaterChoice): Promise<RouteWaterDto> {
  const { speed, reverse, from, now } = choice
  const { length, depths, uncertainty } = samples
  const need = Math.round(draft * 100)
  const step = depths.length > 1 ? length / (depths.length - 1) : 0
  const along = distances(line)
  const first = Math.ceil(now / STEP_MS) * STEP_MS
  const last = first + AHEAD_MS
  const clock = choice.clock ?? plainClock(length - from, speed)
  // the route's length and its depths' are measured a little differently
  const scale = length > from ? clock.distance / (length - from) : 1
  /** How far from where the boat sets out (m on the clock); below 0 it is past it. */
  const ahead = (at: number) => ((reverse ? length - at : at) - from) * scale

  const counts = believed(samples, draft, beside)
  const unsure = unsureAt(samples, draft, beside)
  const believes = (i: number) => counts(i) && !unsure[i] && i * step >= BERTH_M && length - i * step >= BERTH_M
  const spare = (i: number) => need + SPARE_M * 100 + uncertainty[i]!
  const brief = new Uint8Array(depths.length)
  for (let i = 0, a = -1, b = -1; i <= depths.length; i++) {
    const little = i < depths.length && believes(i) && depths[i]! < spare(i)
    if (a >= 0 && (i === depths.length || (little && (i - b) * step >= JOIN_M))) {
      if ((b - a + 1) * step < SHORTEST_TIGHT_M) brief.fill(1, a, b + 1)
      a = -1
    }
    if (little) [a, b] = [a < 0 ? i : a, i]
  }
  const enoughAt = (i: number) => (brief[i] ? need : spare(i))
  const matters = (i: number) => believes(i) && depths[i]! < spare(i) + BELOW_CM && ahead(i * step) >= 0

  const places = new Map<string, Place>()
  const placeOf = (i: number): Place | null => {
    if (isTideless(uncertainty[i]!)) return null
    const [lon, lat] = part(line, along, i * step, i * step)[0]!
    // a survey from the lowest tide does not say whether it is a lake
    const sea = uncertainty[i]! > 0
    const key = `${lat.toFixed(2)},${lon.toFixed(2)},${sea}`
    let place = places.get(key)
    if (!place) places.set(key, (place = { lat, lon, sea, curve: null }))
    return place
  }
  const spots = new Map<string, Spot>()
  const placed: (Place | null)[] = []
  for (let i = 0; i < depths.length; i++) {
    if (!matters(i)) continue
    const place = (placed[i] = placeOf(i))
    const key = `${Math.floor((i * step) / BLOCK_M)}:${place === null}`
    const spot = spots.get(key)
    const lack = enoughAt(i) - depths[i]!
    if (!spot) spots.set(key, { at: i * step, depth: depths[i]!, lack, place })
    else {
      if (depths[i]! < spot.depth) Object.assign(spot, { at: i * step, depth: depths[i]!, place })
      spot.lack = Math.max(spot.lack, lack)
    }
  }

  const start = Math.min(first, choice.depart?.getTime() ?? first)
  const paces = Array.from({ length: AHEAD_MS / STEP_MS + 1 }, (_, k) => clock.leave(first + k * STEP_MS))
  const asked = choice.depart && { at: choice.depart.getTime(), pace: clock.leave(choice.depart.getTime()) }
  const end = Math.max(...paces.map((p, k) => first + k * STEP_MS + p.seconds * 1000), asked ? asked.at + asked.pace.seconds * 1000 : 0)
  const times = Array.from({ length: Math.ceil((end - start) / CURVE_MS) + 2 }, (_, k) => start + k * CURVE_MS)
  let windUntil: number | null = Infinity
  const unknown = new Set<Place>()
  await Promise.all(
    [...places.values()].map(async (place) => {
      const low = lowWaterAt(place.lat, place.lon)
      if (low && (low.value < TIDELESS_M || 2 * low.value < TIDAL_M)) return
      const levels = low ? await levelsAt(place.lat, place.lon, times, place.sea) : 'unknown'
      if (levels === 'tideless') return
      if (levels === 'unknown') {
        unknown.add(place)
        return
      }
      windUntil = levels.windUntil === null || windUntil === null ? null : Math.min(windUntil, levels.windUntil)
      // what the depth lost for a lowest tide read too high does not count at a known level: that error is in both and cancels out
      const margin = place.sea ? correctionFor(low, false)!.cm - low!.value * 100 : 0
      place.curve = Float64Array.from(levels.levels, (v) => (v + low!.value) * 100 + margin)
    }),
  )
  const riseAt = (place: Place | null, t: number): number => {
    if (!place?.curve) return 0
    const k = (t - start) / CURVE_MS
    const i = Math.floor(k)
    return place.curve[i]! + (place.curve[i + 1]! - place.curve[i]!) * (k - i)
  }
  const answer = { reverse, speed, current: clock.current, from: iso(first), to: iso(last), windows: [], always: null, decides: null, atBest: null, most: [], windUntil: null, passing: null }
  // where the lowest tide is enough an unknown one does no harm
  if ([...spots.values()].some((s) => s.place && unknown.has(s.place) && s.lack > 0)) return { status: 'no_tide', ...answer }

  const still = [...spots.values()].filter((s) => !s.place?.curve && !(s.place && unknown.has(s.place)) && s.depth < need)
  const always = still.reduce<Spot | null>((least, s) => (!least || s.depth < least.depth ? s : least), null)
  const list = [...spots.values()].filter((s) => s.place?.curve).map((s) => ({ ...s, ahead: ahead(s.at) }))
  const windows: WaterWindowDto[] = []
  const deciding = new Map<(typeof list)[number], number>()
  let before: WaterKind = 'shallow'
  const leasts: number[] = []
  for (let depart = first; depart <= last; depart += STEP_MS) {
    const pace = paces[(depart - first) / STEP_MS]!
    let worst: (typeof list)[number] | null = null
    let most = 0
    let kind: WaterKind = 'enough'
    let least = Infinity
    for (const s of list) {
      const rise = riseAt(s.place, depart + pace.at(s.ahead) * 1000)
      least = Math.min(least, s.depth + rise)
      if (s.depth + rise < need) kind = 'shallow'
      else if (rise < s.lack && kind === 'enough') kind = 'tight'
      if (s.lack - rise > most) {
        most = s.lack - rise
        worst = s
      }
    }
    leasts.push(least)
    if (worst) deciding.set(worst, (deciding.get(worst) ?? 0) + 1)
    if (kind !== 'shallow') {
      if (kind === before) windows.at(-1)!.to = iso(depart)
      else windows.push({ from: iso(depart), to: iso(depart), kind })
    }
    before = kind
  }
  const decides = [...deciding].sort((a, b) => b[1] - a[1])[0]?.[0]
  return {
    status: 'ready',
    ...answer,
    windows,
    always: always && placeOfSpot(always),
    decides: decides ? placeOfSpot(decides) : null,
    atBest: windows.length ? null : Math.round(Math.max(...leasts)) / 100,
    most: windows.length ? [] : mostWater(leasts, first),
    windUntil: windUntil === null || windUntil === Infinity ? null : iso(windUntil),
    passing: asked && passingAt(asked),
  }

  function placeOfSpot(s: Spot) {
    return { distance: Math.round(s.at), position: positionOf(line, along, s.at), depth: s.depth / 100 }
  }

  /** The marks as the lowest tide's, with the water as it stands when the boat is there. */
  function passingAt({ at: depart, pace }: { at: number; pace: Pace }): RouteWaterDto['passing'] {
    const then = depths.map((d, i) => (!believes(i) || ahead(i * step) < 0 ? null : matters(i) ? Math.round(d! + riseAt(placed[i]!, depart + pace.at(ahead(i * step)) * 1000)) : d!))
    const { stretches, tooShallow } = depthsOf({ length, depths: then, uncertainty }, line, draft)
    // what is unsure is so at any tide: as at the lowest
    const doubtful = depthsOf(samples, line, draft, beside).stretches.filter((s) => s.kind === 'unsure' && ahead(s.distance) >= 0)
    return { depart: iso(depart), stretches: [...stretches, ...doubtful].sort((a, b) => a.distance - b.distance), tooShallow }
  }
}

/**
 * How high the water comes in the coming week where a line has less than the draft, by the gauges a saved route's departures are judged with: a line
 * being drawn is not called too shallow where that then finds enough (owner, 2026-12-28). The estimate where no gauge is near or none answers.
 */
export async function highestWater(samples: DepthSamples, line: number[][], draft: number, levelsAt: LevelsAt, now = Date.now()): Promise<RiseAt> {
  const { length, depths, uncertainty } = samples
  const need = Math.round(draft * 100)
  const step = depths.length > 1 ? length / (depths.length - 1) : 0
  const along = distances(line)
  const first = Math.ceil(now / CURVE_MS) * CURVE_MS
  const times = Array.from({ length: AHEAD_MS / CURVE_MS + 1 }, (_, k) => first + k * CURVE_MS)
  const keyOf = (lat: number, lon: number, sea: boolean) => `${lat.toFixed(2)},${lon.toFixed(2)},${sea}`
  const highest = new Map<string, Promise<number | null>>()
  const look = async (lat: number, lon: number, sea: boolean): Promise<number | null> => {
    const low = lowWaterAt(lat, lon)
    if (!low || low.value < TIDELESS_M) return null
    if (2 * low.value < TIDAL_M) return 0
    const levels = await levelsAt(lat, lon, times, sea).catch(() => 'unknown' as const)
    if (levels === 'unknown') return null
    if (levels === 'tideless') return 0
    const margin = sea ? correctionFor(low, false)!.cm - low.value * 100 : 0
    return Math.round((Math.max(...levels.levels) + low.value) * 100 + margin)
  }
  depths.forEach((d, i) => {
    if (d === null || d >= need || isTideless(uncertainty[i]!)) return
    const [lon, lat] = part(line, along, i * step, i * step)[0]!
    const sea = uncertainty[i]! > 0
    const key = keyOf(lat, lon, sea)
    if (!highest.has(key)) highest.set(key, look(lat, lon, sea))
  })
  const known = new Map(await Promise.all([...highest].map(async ([key, cm]) => [key, await cm] as const)))
  return (lat, lon, unsure) => (isTideless(unsure) ? 0 : (known.get(keyOf(lat, lon, unsure > 0)) ?? highWaterRise(lat, lon, unsure)))
}

/** The departures round each tide's most water, from the least depth on the way (cm) at every one. */
export function mostWater(leasts: number[], first: number): MostWaterDto[] {
  const out: MostWaterDto[] = []
  let free = 0
  for (let i = 0; i < leasts.length; i++) {
    const most = leasts[i]!
    if (most <= 0) continue
    // the highest for hours either side, the first of equals
    if (leasts.slice(Math.max(0, i - TIDE_STEPS), i).some((d) => d >= most) || leasts.slice(i + 1, i + 1 + TIDE_STEPS).some((d) => d > most)) continue
    // the week begins or ends while the water falls or rises: its high water lies outside
    const inward = i < 4 ? leasts[i + 4] : i > leasts.length - 5 ? leasts[i - 4] : undefined
    if ((i === 0 || i === leasts.length - 1) && inward !== undefined && most - inward > NEAR_BEST_CM) continue
    const near = (k: number) => k >= free && k < leasts.length && leasts[k]! > 0 && (Math.abs(k - i) <= NEAR_BEST_STEPS || most - leasts[k]! <= NEAR_BEST_CM)
    let [a, b] = [i, i]
    while (near(a - 1)) a--
    while (near(b + 1)) b++
    free = b + 1
    const at = (k: number) => iso(first + k * STEP_MS)
    out.push({ from: at(a), to: at(b), best: at(i), depth: Math.round(most) / 100, depths: leasts.slice(a, b + 1).map((d) => Math.round(d) / 100) })
  }
  return out
}

function positionOf(line: number[][], along: number[], at: number) {
  const [lon, lat] = part(line, along, at, at)[0]!
  return { latitude: Number(lat.toFixed(6)), longitude: Number(lon.toFixed(6)) }
}

/** The water at a departure; null: outside the week looked at, nothing is known, or no departure helps (`always`). */
export function waterAt(w: Pick<RouteWaterDto, 'status' | 'from' | 'to' | 'windows' | 'always'>, depart: number): WaterKind | null {
  if (w.status !== 'ready' || w.always || depart < Date.parse(w.from) || depart > Date.parse(w.to)) return null
  return w.windows.find((x) => depart >= Date.parse(x.from) && depart < Date.parse(x.to) + STEP_MS)?.kind ?? 'shallow'
}

/** The least depth on the way (m) at a departure among those with the most water; null at any other. */
export function mostWaterAt(w: Pick<RouteWaterDto, 'most'>, depart: number): number | null {
  const run = w.most.find((x) => depart >= Date.parse(x.from) && depart < Date.parse(x.to) + STEP_MS)
  return run?.depths[Math.floor((depart - Date.parse(run.from)) / STEP_MS)] ?? null
}

/** Always just enough: there is no better departure to wait for. */
export const alwaysTight = (w: Pick<RouteWaterDto, 'status' | 'from' | 'to' | 'windows'>): boolean =>
  w.status === 'ready' && w.windows.length === 1 && w.windows[0]!.kind === 'tight' && w.windows[0]!.from === w.from && w.windows[0]!.to === w.to

/** What the best departures make do with where none has enough: just enough, else the most there is (owner, 2026-12-26); null: enough. */
export const settlesFor = (w: Pick<RouteWaterDto, 'windows' | 'most'>): 'tight' | 'most' | null =>
  w.windows.length ? (w.windows.some((x) => x.kind === 'enough') ? null : 'tight') : w.most.length ? 'most' : null

/** The same of a planned route. */
export async function routeWater(pool: Pool, routeId: string, draft: number | null, levelsAt: LevelsAt, choice: WaterChoice, onError: (err: Error) => void): Promise<RouteWaterDto> {
  const first = Math.ceil(choice.now / STEP_MS) * STEP_MS
  const none = (status: RouteWaterDto['status']): RouteWaterDto => ({ status, reverse: choice.reverse, speed: choice.speed, current: choice.clock?.current ?? false, from: iso(first), to: iso(first + AHEAD_MS), windows: [], always: null, decides: null, atBest: null, most: [], windUntil: null, passing: null })
  const stored = await storedDepths(pool, routeId)
  if (!stored) return none('pending')
  if (draft === null) return none('no_draft')
  try {
    return await waterAlong(stored.samples, stored.line, stored.beside, draft, levelsAt, { ...choice, from: Math.min(choice.from, stored.samples.length) })
  } catch (err) {
    onError(err as Error)
    return none('failed')
  }
}
