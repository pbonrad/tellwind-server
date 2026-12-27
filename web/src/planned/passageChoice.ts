import { useRef, useState, type RefObject } from 'react'
import { ApiError } from '../api/client.ts'
import type { PlannedRoute, RouteWater, UserBoat } from '../api/schema.gen.ts'
import { fromLocalInput, toLocalInput } from '../format/time.ts'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import { useDebounced } from '../tracks/TracksPage.tsx'
import { useNowMinute } from './now.ts'
import { useRouteWater, useRouteWeather } from './queries.ts'
import type { RouteWeatherChoice } from './routeWeather.ts'
import { QUARTER } from './water.ts'

/** The water is worked out for departures this far ahead (ms); a little less than the server's week, so that none is refused. */
const WATER_AHEAD_MS = 7 * 86_400_000 - 60_000

/**
 * The passage looked at on a route's page: its direction and departure. Kept by the page, not by its Weather tab, so that
 * "On the way" shows the depths for the same departure (0.36.0) and a look at another tab does not lose it; its row is above the
 * tabs (DepartureRow.tsx).
 */
export interface PassageChoice {
  reverse: boolean
  setReverse: (change: (reverse: boolean) => boolean) => void
  /** '' = now. */
  departText: string
  setDepartText: (text: string) => void
  /**
   * The hours the weather's charts are being dragged by (2026-12-19); null when they aren't. A drag back to where it began (or to
   * now) is still a drag: the scale stays held until it is let go (owner's report).
   */
  drag: number | null
  setDrag: (hours: number | null) => void
  /** The departure's row, pinned while the page scrolls. */
  row: RefObject<HTMLDivElement | null>
}

export function usePassageChoice(startReverse = false, startPlan: { depart: string | null } | null = null): PassageChoice {
  const [reverse, setReverse] = useState(startReverse)
  // one suggested earlier may have passed
  const [departText, setDepartText] = useState(() => (startPlan?.depart && Date.parse(startPlan.depart) > Date.now() ? toLocalInput(startPlan.depart) : ''))
  const [drag, setDrag] = useState<number | null>(null)
  const row = useRef<HTMLDivElement>(null)
  return { reverse, setReverse, departText, setDepartText, drag, setDrag, row }
}

/** What the route's weather is asked for with that passage: the same for both tabs, so they share one answer. */
export const passageQuery = (boat: Pick<UserBoat, 'planningSpeed'>, { reverse, departText }: Pick<PassageChoice, 'reverse' | 'departText'>): RouteWeatherChoice => ({
  reverse,
  depart: (departText && fromLocalInput(departText)) || null,
  speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED,
})

/** The forecast's end where the departure lies past it (`beyond_forecast`); else null. */
export function beyondForecast(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'beyond_forecast') return null
  const end = error.details.forecastEnd
  return typeof end === 'string' ? end : null
}

/**
 * The departure as it is shown and asked for: the same for its row above the tabs, the weather and "On the way" (they share one
 * answer). How far it can go is the forecast's end, which comes with the weather.
 */
export function useDeparture(boat: UserBoat, route: PlannedRoute, passage: PassageChoice) {
  const { departText, setDepartText, drag } = passage
  const now = useNowMinute()
  const dragging = drag !== null
  const departAt = departText ? (fromLocalInput(departText) ?? now.toISOString()) : now.toISOString()
  // while dragging, the departure under the pointer (written as the stepper would set it, so letting go asks nothing new)
  const dragged = Date.parse(departAt) + (drag ?? 0) * HOUR
  const set = passageQuery(boat, passage)
  const choice: RouteWeatherChoice = dragging ? { ...set, depart: dragged <= Date.now() ? null : (fromLocalInput(toLocalInput(new Date(dragged))) ?? null) } : set
  // a string, so the same choice is the same value (an object would be new on every render); while dragging the
  // departure under the pointer is asked for once it rests for the same moment (owner's wish: the curves fill in)
  const asked = useDebounced(JSON.stringify(choice), 300)
  const query = useRouteWeather(boat.id, route.id, JSON.parse(asked) as RouteWeatherChoice)
  // past the forecast the server says how far it reaches (0.18.1, sailor review S1): the page says so, and the
  // stepper and the date field stop there
  const beyondEnd = beyondForecast(query.error)
  const forecastEnd = query.data?.forecastEnd ?? beyondEnd ?? undefined
  return {
    query,
    choice,
    departAt,
    /** With the drag. */
    previewAt: dragging ? new Date(Math.max(Date.now(), dragged)).toISOString() : departAt,
    previewChosen: dragging ? dragged > Date.now() : departText !== '',
    /** The answer shown is for another departure or direction. */
    pending: query.isPlaceholderData || asked !== JSON.stringify(choice),
    beyondEnd,
    forecastEnd,
    laterOk: !forecastEnd || Date.parse(departAt) + HOUR <= Date.parse(forecastEnd),
    // −1 h / +1 h (owner's wish: leaving earlier or later is the question; the date field is fiddly on phones):
    // never before now (back to "now" instead), never past the forecast's end
    shift: (hours: number) => {
      const next = Date.parse(departAt) + hours * HOUR
      setDepartText(next <= Date.now() ? '' : toLocalInput(new Date(next)))
    },
  }
}
const HOUR = 3_600_000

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
