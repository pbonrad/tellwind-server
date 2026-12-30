import type { PlannedRoute, RouteDepth, RouteWater } from '../api/schema.gen.ts'
import { shortEndName } from '../dashboard/values.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { startText } from './current.ts'
import { alwaysAlike, nextEnough, nextMost, partsOf, QUARTER, waterAt, windowsOn, type WaterPart } from './water.ts'

/** A shallow place this close to an end of the route (m) is "near" it; else its distance is given. */
const NEAR_END_M = 3 * 1852

type Says = { kind: 'enough' | 'tight' | 'shallow'; title: string; /** Only without a tide gauge: elsewhere the bar says when, and "On the way" where and how deep. */ text: string; /** The shallowest place at this departure, as in "On the way". */ spot?: string | undefined; /** For the dashboard, which has no bar: the next departures with enough, or with the most there is, where this one has too little: when to leave, and the one line it shows. */ next?: { depart: string; text: string } | undefined; /** The departures differ: worth a look at the day. */ differs?: boolean }

/**
 * The water at a departure in words (0.36.0), for the route's page and the dashboard's "Leaving now". Null where nothing is to
 * be said: not known yet, or enough whenever the boat leaves. `from`: the boat sets out that far along (m, in the direction sailed).
 */
export function waterSays({ water, route, draft, reverse, from = 0, departAt }: { water: RouteWater | undefined; route: PlannedRoute; draft: number | null; reverse: boolean; from?: number; departAt: string }): Says | null {
  if (!water || draft === null) return null
  if (water.status === 'no_tide') {
    const tooShallow = from ? shallowAhead(route, reverse, from) : (route.onTheWay?.depths?.tooShallow ?? 0)
    return tooShallow > 0 ? { kind: 'shallow', title: t('water.lowest'), text: t('water.noTide', { length: formatDistance(tooShallow) }) } : null
  }
  if (water.status !== 'ready') return null
  if (water.always) {
    const { distance } = water.always
    // no departure changes it: how deep and for how long is in "On the way", its line opens it there (owner, 2026-12-29: "too much information on that box")
    const spot = route.onTheWay?.depths?.stretches?.find((s) => s.kind === 'shallow' && distance >= s.distance - 1 && distance <= s.distance + s.length + 1)?.id
    return { kind: 'shallow', title: t('water.shallowAt', { where: placeOf(distance) }), text: '', spot }
  }
  if (alwaysAlike(water)) return null
  const at = Date.parse(departAt)
  const kind = waterAt(water, at)
  if (!kind) return null
  // the marks of another departure say nothing about this one, while its own are on their way
  const asked = water.passing && Math.abs(Date.parse(water.passing.depart) - at) < QUARTER ? water.passing : null
  if (!water.windows.length) {
    const most = nextMost(water, at)
    return {
      kind: 'shallow',
      title: t('water.never'),
      text: '',
      spot: shallowest(asked?.stretches, 'shallow')?.id,
      next: most && { depart: most.best, text: t('water.never') },
      differs: water.most.length > 0,
    }
  }
  const spot = kind === 'enough' ? undefined : shallowest(asked?.stretches, kind)
  const enough = kind === 'enough' ? undefined : nextEnough(water, at)
  // just enough now, and never better: nothing to wait for
  const next = enough && enough.kind !== kind ? { depart: enough.from, text: t(enough.kind === 'tight' ? 'water.nextTight' : 'water.next', { when: startText(enough.from, departAt) }) } : undefined
  return { kind, title: t(`water.${kind}`), text: '', spot: spot?.id, next, differs: true }

  /** "near Schiermonnikoog", or how far on: from the end the boat leaves. */
  function placeOf(distance: number): string {
    const rest = route.distance - distance
    const near = distance < rest ? route.start : route.end
    if (near.place && Math.min(distance, rest) <= NEAR_END_M) return t('water.near', { place: shortEndName(near) })
    const first = reverse ? route.end : route.start
    const sailed = formatDistance(reverse ? rest : distance)
    return first.place ? t('water.after', { distance: sailed, place: shortEndName(first) }) : t('way.fromStart', { distance: sailed })
  }
}

/** How much of the way still ahead is too shallow at the lowest tide (m). */
const shallowAhead = (route: PlannedRoute, reverse: boolean, from: number) =>
  (route.onTheWay?.depths?.stretches ?? [])
    .filter((s) => s.kind === 'shallow')
    .reduce((sum, s) => sum + Math.min(s.length, Math.max(0, (reverse ? route.distance - s.distance : s.distance + s.length) - from)), 0)

const shallowest = (list: RouteDepth[] | undefined, kind: RouteDepth['kind']) =>
  list?.filter((s) => s.kind === kind).reduce<RouteDepth | undefined>((least, s) => (!least || s.depth < least.depth ? s : least), undefined)

/** The parts of one day with water, over its whole width. */
export function WaterParts({ day, parts }: { day: Date; parts: WaterPart[] }) {
  return <Parts windows={windowsOn(day, parts)} />
}
export function Parts({ windows }: { windows: Array<{ kind: WaterPart['kind'] | 'current'; from: number; to: number }> }) {
  return windows.map((w) => <i key={w.from} data-kind={w.kind} style={{ left: `${w.from * 100}%`, width: `${(w.to - w.from) * 100}%` }} />)
}
