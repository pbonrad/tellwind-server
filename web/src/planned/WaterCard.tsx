import type { MouseEvent } from 'react'
import type { PlannedRoute, RouteDepth, RouteWater } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { formatBoatLength, formatDepth, formatDistance, formatNear } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { depthText } from '../map/OnTheWay.tsx'
import { alwaysAlike, nextEnough, QUARTER, waterAt, windowsOn, type WaterWindow } from './water.ts'

/** A shallow place this close to an end of the route (m) is "near" it; else its distance is given. */
const NEAR_END_M = 3 * 1852

type Says = { kind: 'enough' | 'tight' | 'shallow'; title: string; text: string; /** The next departures with enough, where this one has too little. */ next?: WaterWindow | undefined; /** The departures differ: worth a look at the day. */ differs?: boolean }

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
    const { distance, depth } = water.always
    const length = route.onTheWay?.depths?.stretches.find((s) => s.kind === 'shallow' && distance >= s.distance - 1 && distance <= s.distance + s.length + 1)?.length
    const values = { depth: depthText(depth), draft: draftOf(draft) }
    const what = depth <= 0 || length === undefined ? t('water.always', values) : t('water.alwaysFor', { ...values, length: length < 200 ? formatNear(length) : formatDistance(length) })
    return { kind: 'shallow', title: t('water.shallowAt', { where: placeOf(distance) }), text: `${what} ${t('water.noTideThere')}` }
  }
  if (alwaysAlike(water)) return null
  const at = Date.parse(departAt)
  const kind = waterAt(water, at)
  if (!kind) return null
  const draftText = draftOf(draft)
  if (!water.windows.length) {
    const depth = water.atBest === null ? null : depthText(water.atBest)
    const where = water.decides ? placeOf(water.decides.distance) : ''
    return { kind: 'shallow', title: t('water.never'), text: depth === null ? t('water.draft', { draft: draftText }) : t('water.neverText', { depth, where, draft: draftText }) }
  }
  // the marks of another departure say nothing about this one, while its own are on their way
  const asked = water.passing && Math.abs(Date.parse(water.passing.depart) - at) < QUARTER ? water.passing : null
  const spot = kind === 'enough' ? undefined : shallowest(asked?.stretches, kind)
  const window = kind === 'enough' ? water.windows.find((w) => w.kind === 'enough' && Math.max(at, Date.parse(water.from)) < Date.parse(w.to) + QUARTER) : undefined
  const text = window
    ? leaving(water, window)
    : !spot
      ? t('water.draft', { draft: draftText })
      : kind === 'tight'
        ? t('water.tightText', { depth: depthText(spot.depth), where: placeOf(spot.distance), spare: formatDepth(Math.max(0, Math.floor(spot.depth * 10 + 1e-6) / 10 - draft)) })
        : t(spot.depth <= 0 ? 'water.dryText' : 'water.shallowText', { depth: depthText(spot.depth), length: formatDistance(spot.length), where: placeOf(spot.distance), draft: draftText })
  return { kind, title: t(`water.${kind}`), text, next: kind === 'enough' ? undefined : nextEnough(water, at), differs: true }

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

/** "Enough water 11:45–17:00", with the weekday where it is another day than the departure's. */
export const nextText = (next: WaterWindow, departAt: string) => t('water.next', { when: spanText(next, dayKey(next.from) !== dayKey(departAt)) })

/**
 * Whether there is enough water at the chosen departure, and when there is (0.36.0, owner's decisions 2026-12-25): a bar with
 * that day's departures (enough, just enough, too little) and the next ones with enough water. In place of the box saying that the
 * route is too shallow at the lowest tide. Too shallow where there is no tide: only that, no times. Nothing where the departure makes no difference. By the forecast, not for navigation.
 */
export function WaterCard({
  onChoose,
  ...passage
}: {
  water: RouteWater | undefined
  route: PlannedRoute
  draft: number | null
  reverse: boolean
  departAt: string
  onChoose: (iso: string) => void
}) {
  const says = waterSays(passage)
  if (!says) return null
  const { kind, title, text, next, differs } = says
  return (
    <Card kind={kind} title={title} text={text}>
      {differs ? <DayBar windows={passage.water!.windows} at={Date.parse(passage.departAt)} onChoose={onChoose} /> : null}
      {next ? (
        <button type="button" className="button-small water-next" onClick={() => onChoose(next.from)}>
          {nextText(next, passage.departAt)}
        </button>
      ) : null}
    </Card>
  )
}

/** As the depths beside it, 1.85 m to the centimetre. */
const draftOf = (draft: number) => (Math.abs(draft * 10 - Math.round(draft * 10)) < 1e-6 ? formatDepth(draft) : formatBoatLength(draft))

function Card({ kind, title, text, children }: { kind: 'enough' | 'tight' | 'shallow'; title: string; text: string; children?: React.ReactNode }) {
  return (
    <section className="water-card" data-kind={kind} aria-label={t('water.label')}>
      <div className="water-card-head">
        <Icon name={kind === 'enough' ? 'waves' : 'depth'} size={22} />
        <div aria-live="polite">
          <strong>{title}</strong>
          <span className="muted">{text}</span>
        </div>
      </div>
      {children}
    </section>
  )
}

const shallowest = (list: RouteDepth[] | undefined, kind: RouteDepth['kind']) =>
  list?.filter((s) => s.kind === kind).reduce<RouteDepth | undefined>((least, s) => (!least || s.depth < least.depth ? s : least), undefined)

/** "11:45–17:00", with the weekdays where it is another day. */
function spanText(w: WaterWindow, weekday: boolean): string {
  const across = dayKey(w.from) !== dayKey(w.to)
  return t('departures.window', { from: weekday || across ? formatWeekdayTime(w.from) : formatTime(w.from), to: across ? formatWeekdayTime(w.to) : formatTime(w.to) })
}

/** "if you leave between 11:45 and 17:00"; one end only where the week looked at begins or ends within it. */
function leaving(water: RouteWater, w: WaterWindow): string {
  const across = dayKey(w.from) !== dayKey(w.to)
  const [from, to] = across ? [formatWeekdayTime(w.from), formatWeekdayTime(w.to)] : [formatTime(w.from), formatTime(w.to)]
  if (w.from === water.from) return t('water.leaveBy', { to: across ? to : formatTime(w.to) })
  return w.to === water.to ? t('water.leaveFrom', { from }) : t('water.leaveBetween', { from, to })
}

/**
 * The departures of the day: blue enough, light blue just enough, empty too little, a mark at the chosen one. A tap on a blue
 * part leaves then; for the mouse and touch only, the stepper and the button above and below do the same for everyone.
 */
function DayBar({ windows, at, onChoose }: { windows: WaterWindow[]; at: number; onChoose: (iso: string) => void }) {
  const day = new Date(at)
  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const pick = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (!box.width) return
    const t = midnight + Math.floor((((e.clientX - box.left) / box.width) * 86_400_000) / QUARTER) * QUARTER
    const w = windows.find((x) => t >= Date.parse(x.from) && t <= Date.parse(x.to))
    if (w) onChoose(new Date(t).toISOString())
  }
  return (
    <div className="water-day" aria-hidden="true">
      <div className="water-bar" onClick={pick}>
        <WaterParts day={day} windows={windows} />
        <b style={{ left: `${((at - midnight) / 86_400_000) * 100}%` }} />
      </div>
      <div className="water-hours muted">
        {[0, 6, 12, 18, 24].map((h) => (
          <span key={h} style={{ left: `${(h / 24) * 100}%` }}>
            {String(h).padStart(2, '0')}
          </span>
        ))}
      </div>
    </div>
  )
}

/** The blue parts of one day, over its whole width. */
export function WaterParts({ day, windows }: { day: Date; windows: WaterWindow[] }) {
  return windowsOn(day, windows).map((w) => <i key={w.from} data-kind={w.kind} style={{ left: `${w.from * 100}%`, width: `${(w.to - w.from) * 100}%` }} />)
}
