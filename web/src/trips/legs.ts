import type { LegEnd, LineString, MultiLineString, PlannedRoute, SharedDestination, SharedLeg, Trip, TripLeg, TripLegsInput } from '../api/schema.gen.ts'
import { shortEndName } from '../dashboard/values.ts'
import { distanceBetween } from '../map/geometry.ts'

/** One entry of a trip's list of routes: a route in the direction it is to be sailed. */
export type LegChoice = TripLegsInput['legs'][number]

/** A planned leg on the owner's pages, or as a share link shows it. */
export type AnyLeg = TripLeg | SharedLeg

export const legTitle = (leg: { from: LegEnd; to: LegEnd }): string => `${shortEndName(leg.from)} → ${shortEndName(leg.to)}`

/** What the server takes: the trip's legs as they are. */
export const choicesOf = (legs: TripLeg[]): LegChoice[] => legs.map(({ routeId, reverse }) => ({ routeId, reverse }))

/** Ends this close (m) are the same harbour (the server's largest arrival radius). */
const SAME_HARBOUR = 1852
export const sameHarbour = (a: Pick<LegEnd, 'position'>, b: Pick<LegEnd, 'position'>) =>
  distanceBetween(a.position.latitude, a.position.longitude, b.position.latitude, b.position.longitude) <= SAME_HARBOUR

export interface LegOption extends LegChoice {
  from: LegEnd
  to: LegEnd
  distance: number
  route: PlannedRoute
  /** Goes on from where the leg before ends. */
  fits: boolean
}

/**
 * Every route in both directions, those that go on from where the leg before ends first, the others after them,
 * in the routes' own order.
 */
export function legOptions(routes: PlannedRoute[], after: LegEnd | null): LegOption[] {
  return routes
    .flatMap((route) =>
      [false, true].map((reverse) => {
        const [from, to] = reverse ? [route.end, route.start] : [route.start, route.end]
        const fits = !!after && sameHarbour(after, from)
        return { routeId: route.id, reverse, from, to, distance: route.distance, route, fits }
      }),
    )
    .sort((a, b) => Number(b.fits) - Number(a.fits))
}

/**
 * How many legs are behind the boat: up to the last one sailed. In the plan's list their tracks stand in their place
 * (owner's wish 2026-12-23: one list in sailing order, which ends as the tracks of any past trip).
 */
export const legsBehind = (legs: AnyLeg[]): number => legs.findLastIndex((l) => l.state === 'sailed') + 1

/** The tracks (oldest first) that stand for the legs behind; the one under way is told by the leg being sailed. */
export const tracksBehind = <T extends { ended: boolean }>(tracks: T[], legs: AnyLeg[]): T[] =>
  legs.some((l) => l.state === 'underway') ? tracks.filter((tr) => tr.ended) : tracks

const DAY = 86_400_000
/** The next leg's weather: from a week before the trip starts, as far as the forecast reaches, until it ends (owner's decision 2026-12-23). */
export const weatherDue = (trip: Pick<Trip, 'start' | 'end'>, now = Date.now()): boolean =>
  Date.parse(trip.start) - now <= 7 * DAY && Date.parse(trip.end) > now

/**
 * The legs still to be sailed, dashed on the map. With a destination (under way) its own line stands for the leg being sailed.
 * Null when there is nothing ahead.
 */
export function wayPlanned(legs: AnyLeg[], destination: SharedDestination | null = null): { position?: SharedDestination['position']; home?: boolean; line: MultiLineString | LineString | null } | null {
  const left = legs.filter((l) => l.state === 'open' || ((l.state === 'next' || l.state === 'underway') && !destination?.line))
  if (!left.length) return destination
  const coordinates = [...(destination?.line ? [destination.line.coordinates] : []), ...left.map((l) => l.geometry.coordinates)]
  return { ...(destination ? { position: destination.position, home: destination.home } : {}), line: { type: 'MultiLineString', coordinates } }
}
