import type { PlannedRoute, RoutePreview } from '../api/schema.gen.ts'
import { shortEndName, trackCountries } from '../dashboard/values.ts'
import { countryName } from '../stats/flags.tsx'

type Named = PlannedRoute | RoutePreview

/** "Lelystad → Stavoren"; the route's own name when neither end is known. */
export const routeTitle = (r: Named): string =>
  !r.start.place && !r.end.place && r.name ? r.name : `${shortEndName(r.start)} → ${shortEndName(r.end)}`

export const routeCountries = (r: Named): string[] => trackCountries({ start: r.start, end: r.end, ended: true })

/** What stands below the title: the route's own name (unless it is the title) and the app it came from. */
export const routeOrigin = (r: Named): string =>
  [r.name && r.name !== routeTitle(r) ? r.name : null, r.creator].filter(Boolean).join(' · ')

/** Whether every word of `q` is in the route's places, countries, name or app. */
export function routeMatches(r: Named, q: string): boolean {
  const text = [r.name, r.creator, ...[r.start.place, r.end.place].flatMap((p) => (p ? [p.name, p.state, countryName(p.country)] : []))]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase()
  return q.toLocaleLowerCase().split(/\s+/).every((word) => text.includes(word))
}
