import { useState } from 'react'
import type { PlannedRoute, RouteWater, UserBoat } from '../api/schema.gen.ts'
import { fromLocalInput, toLocalInput } from '../format/time.ts'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { useNowMinute } from './now.ts'
import { useRouteWater } from './queries.ts'
import type { RouteWeatherChoice } from './routeWeather.ts'
import { QUARTER } from './water.ts'

/** The water is worked out for departures this far ahead (ms); a little less than the server's week, so that none is refused. */
const WATER_AHEAD_MS = 7 * 86_400_000 - 60_000

/**
 * The passage looked at on a route's page: its direction and departure. Kept by the page, not by its Weather tab, so that
 * "On the way" shows the depths for the same departure (0.36.0) and a look at another tab does not lose it.
 */
export interface PassageChoice {
  reverse: boolean
  setReverse: (change: (reverse: boolean) => boolean) => void
  /** '' = now. */
  departText: string
  setDepartText: (text: string) => void
}

export function usePassageChoice(startReverse = false, startPlan: { depart: string | null } | null = null): PassageChoice {
  const [reverse, setReverse] = useState(startReverse)
  // one suggested earlier may have passed
  const [departText, setDepartText] = useState(() => (startPlan?.depart && Date.parse(startPlan.depart) > Date.now() ? toLocalInput(startPlan.depart) : ''))
  return { reverse, setReverse, departText, setDepartText }
}

/** What the route's weather is asked for with that passage: the same for both tabs, so they share one answer. */
export const passageQuery = (boat: Pick<UserBoat, 'planningSpeed'>, { reverse, departText }: Pick<PassageChoice, 'reverse' | 'departText'>): RouteWeatherChoice => ({
  reverse,
  depart: (departText && fromLocalInput(departText)) || null,
  speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED,
})

/** "Now" by the quarter of an hour, the server's own step. */
export const quarterOf = (now: Date) => new Date(Math.floor(now.getTime() / QUARTER) * QUARTER).toISOString()

/** The water along the route for that passage (0.36.0); `settled`: it is known, or known not to be. */
export function usePassageWater(boat: UserBoat, route: PlannedRoute | undefined, choice: PassageChoice): { water: RouteWater | undefined; settled: boolean } {
  const now = useNowMinute()
  const chosen = choice.departText ? fromLocalInput(choice.departText) : undefined
  const depart = chosen ?? quarterOf(now)
  const asked = useDebounced(depart, 300)
  const ready = route?.onTheWay?.depths?.status === 'ready'
  const query = useRouteWater(
    boat.id,
    route?.id ?? '',
    { reverse: choice.reverse, speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED, depart: Date.parse(asked) - now.getTime() < WATER_AHEAD_MS ? asked : null },
    ready,
  )
  return { water: ready ? query.data : undefined, settled: !ready || !query.isPending }
}
