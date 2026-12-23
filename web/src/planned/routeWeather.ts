import type { RouteWeatherPoint } from '../api/schema.gen.ts'

/** The choices on the route page (not saved). `depart` null = now. */
export interface RouteWeatherChoice {
  reverse: boolean
  depart: string | null
  /** m/s */
  speed: number
  /** Set out this far along the route (m, in the direction sailed): a boat that stopped on the way (0.28). */
  from?: number
}

/** The query of `getRouteWeather` for a choice. */
export function routeWeatherQuery(c: RouteWeatherChoice): {
  reverse: boolean
  speed: number
  depart?: string
  from?: number
} {
  return {
    reverse: c.reverse,
    speed: Math.round(c.speed * 1e4) / 1e4,
    ...(c.depart ? { depart: c.depart } : {}),
    ...(c.from ? { from: Math.round(c.from) } : {}),
  }
}

/** The forecast stops before the boat gets there: the time of the first point without weather, else null. */
export const forecastStopsAt = (points: RouteWeatherPoint[]): string | null => points.find((p) => p.weather === null)?.ts ?? null
