import type { PlannedRoute, RoutePreview } from '../api/schema.gen.ts'
import { shortEndName, trackCountries } from '../dashboard/values.ts'
import { countryName } from '../stats/flags.tsx'

type Named = PlannedRoute | RoutePreview

/** "Lelystad ↔ Stavoren": a route is named by its ends like a track, with a two-way arrow, since it can be sailed either way. */
export const routeTitle = (r: Named): string => `${shortEndName(r.start)} ↔ ${shortEndName(r.end)}`

export const routeCountries = (r: Named): string[] => trackCountries({ start: r.start, end: r.end, ended: true })

/** What stands below the title: the app it came from. */
export const routeOrigin = (r: Named): string => r.creator ?? ''

/** Whether every word of `q` is in the route's places, countries or app. */
export function routeMatches(r: Named, q: string): boolean {
  const text = [r.creator, ...[r.start.place, r.end.place].flatMap((p) => (p ? [p.name, p.state, countryName(p.country)] : []))]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase()
  return q.toLocaleLowerCase().split(/\s+/).every((word) => text.includes(word))
}
