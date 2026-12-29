import type { MouseEvent } from 'react'
import type { PlannedRoute, RouteDepth, RouteWater } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { dayKey, formatTime, formatWeekday, formatWeekdayTime } from '../format/time.ts'
import { formatBoatLength, formatDepth, formatDistance, formatNear } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { depthText } from '../map/OnTheWay.tsx'
import { alwaysAlike, barStart, nextEnough, nextMost, partsOf, QUARTER, waterAt, windowsFrom, windowsOn, type WaterPart, type WaterWindow } from './water.ts'

/** A shallow place this close to an end of the route (m) is "near" it; else its distance is given. */
const NEAR_END_M = 3 * 1852

type Says = { kind: 'enough' | 'tight' | 'shallow'; title: string; /** Empty where there is enough. The card leaves it out where the tide decides (the box opens "On the way" instead), the dashboard shows it. */ text: string; /** The shallowest place at this departure, as in "On the way". */ spot?: string | undefined; /** For the dashboard, which has no bar: the next departures with enough, or with the most there is, where this one has too little: when to leave, and that in words. */ next?: { depart: string; text: string } | undefined; /** The departures differ: worth a look at the day. */ differs?: boolean }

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
  // the marks of another departure say nothing about this one, while its own are on their way
  const asked = water.passing && Math.abs(Date.parse(water.passing.depart) - at) < QUARTER ? water.passing : null
  if (!water.windows.length) {
    const depth = water.atBest === null ? null : depthText(water.atBest)
    const where = water.decides ? placeOf(water.decides.distance) : ''
    // the tides differ: how much there is at this one, too
    const then = shallowest(asked?.stretches, 'shallow')
    const now = then && depthText(then.depth) !== depth ? `${then.depth <= 0 ? t('water.neverDry') : t('water.neverNow', { depth: depthText(then.depth) })} ` : ''
    const most = nextMost(water, at)
    return {
      kind: 'shallow',
      title: t('water.never'),
      text: depth === null ? t('water.draft', { draft: draftText }) : now + t('water.neverText', { depth, where, draft: draftText }),
      spot: then?.id,
      next: most && { depart: most.best, text: t('water.nextMost', { when: spanText(most, dayKey(most.from) !== dayKey(departAt)), depth: depthText(most.depth) }) },
      differs: water.most.length > 0,
    }
  }
  const spot = kind === 'enough' ? undefined : shallowest(asked?.stretches, kind)
  const text =
    kind === 'enough'
      ? ''
      : !spot
        ? t('water.draft', { draft: draftText })
        : kind === 'tight'
          ? t('water.tightText', { depth: depthText(spot.depth), where: placeOf(spot.distance), spare: formatDepth(Math.max(0, Math.floor(spot.depth * 10 + 1e-6) / 10 - draft)) })
          : t(spot.depth <= 0 ? 'water.dryText' : 'water.shallowText', { depth: depthText(spot.depth), length: formatDistance(spot.length), where: placeOf(spot.distance), draft: draftText })
  const enough = kind === 'enough' ? undefined : nextEnough(water, at)
  // just enough now, and never better: nothing to wait for
  const next = enough && enough.kind !== kind ? { depart: enough.from, text: t(enough.kind === 'tight' ? 'water.nextTight' : 'water.next', { when: spanText(enough, dayKey(enough.from) !== dayKey(departAt)) }) } : undefined
  return { kind, title: t(`water.${kind}`), text, spot: spot?.id, next, differs: true }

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

/**
 * Whether there is enough water at the chosen departure, and when there is (0.36.0, owner's decisions 2026-12-25): a bar with
 * the departures of 24 hours from now on (`barStart`; enough, just enough, too little); no times, depth or place in words beside it, the whole box opens the shallowest place in "On the way" instead (owner, 2026-12-27). Too little all week: those with
 * the most water, hatched, as the skipper may know better that it fits (owner, 2026-12-26). In place of the box saying that the
 * route is too shallow at the lowest tide. Too shallow where there is no tide: only that, no times. Nothing where the departure makes no difference. By the forecast, not for navigation.
 */
export function WaterCard({
  onChoose,
  onShow,
  ...passage
}: {
  water: RouteWater | undefined
  route: PlannedRoute
  draft: number | null
  reverse: boolean
  departAt: string
  onChoose: (iso: string) => void
  /** Opens that place in "On the way" and on the map. */
  onShow: (id: string) => void
}) {
  const says = waterSays(passage)
  if (!says) return null
  const { kind, title, text, spot, differs } = says
  // the bar says when, the map and "On the way" where and how deep; in words only what no tide changes
  const words = passage.water!.status === 'ready' && !passage.water!.always ? '' : text
  const open = spot === undefined ? undefined : () => onShow(spot)
  return (
    <Card kind={kind} title={title} text={words} onShow={open}>
      {differs ? <HoursBar start={barStart(passage.water!, Date.parse(passage.departAt))} parts={partsOf(passage.water!)} at={Date.parse(passage.departAt)} onChoose={onChoose} onMiss={passage.water!.windows.length ? undefined : open} /> : null}
    </Card>
  )
}

/** As the depths beside it, 1.85 m to the centimetre. */
const draftOf = (draft: number) => (Math.abs(draft * 10 - Math.round(draft * 10)) < 1e-6 ? formatDepth(draft) : formatBoatLength(draft))

function Card({ kind, title, text, onShow, children }: { kind: 'enough' | 'tight' | 'shallow'; title: string; text: string; onShow?: (() => void) | undefined; children?: React.ReactNode }) {
  return (
    <section className="water-card" data-kind={kind} aria-label={t('water.label')}>
      <div className="water-card-head">
        <Icon name={kind === 'enough' ? 'waves' : 'depth'} size={22} />
        <div aria-live="polite">
          <strong>{title}</strong>
          {text ? <span className="muted">{text}</span> : null}
        </div>
        {onShow ? (
          // its area is the whole box (CSS), the bar lies above it
          <button type="button" className="water-card-open" onClick={onShow} aria-label={t('tabs.way')} title={t('tabs.way')}>
            <Icon name="chevron" size={16} />
          </button>
        ) : null}
      </div>
      {children}
    </section>
  )
}

const shallowest = (list: RouteDepth[] | undefined, kind: RouteDepth['kind']) =>
  list?.filter((s) => s.kind === kind).reduce<RouteDepth | undefined>((least, s) => (!least || s.depth < least.depth ? s : least), undefined)

/** "11:45–17:00", with the weekdays where it is another day. */
function spanText(w: Pick<WaterWindow, 'from' | 'to'>, weekday: boolean): string {
  const across = dayKey(w.from) !== dayKey(w.to)
  return t('departures.window', { from: weekday || across ? formatWeekdayTime(w.from) : formatTime(w.from), to: across ? formatWeekdayTime(w.to) : formatTime(w.to) })
}

/**
 * The departures of 24 hours: blue enough, light blue just enough, hatched the most there is, empty too little, a mark at the chosen one. A tap on such a
 * part leaves then; for the mouse and touch only, the stepper above does the same for everyone.
 */
function HoursBar({ start, parts, at, onChoose, onMiss }: { start: number; parts: WaterPart[]; at: number; onChoose: (iso: string) => void; /** A tap beside the parts: as on the box around it. None on a week with enough water, where it is a near miss. */ onMiss?: (() => void) | undefined }) {
  // the clock's quarters of the day, midnight as the day that begins; by the calendar, as a day may have 23 or 25 hours
  const marks = Array.from({ length: 25 }, (_, h) => h).filter((h) => new Date(start + h * 3_600_000).getHours() % 6 === 0)
  const pick = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (!box.width) return
    const t = start + Math.floor((((e.clientX - box.left) / box.width) * 86_400_000) / QUARTER) * QUARTER
    const w = parts.find((x) => t >= Date.parse(x.from) && t <= Date.parse(x.to))
    if (w) onChoose(new Date(t).toISOString())
    else onMiss?.()
  }
  return (
    <div className="water-day" aria-hidden="true">
      <span className="water-leave muted">{t('water.leave')}</span>
      <div className="water-bar" onClick={pick}>
        <Parts windows={windowsFrom(start, parts)} />
        <b style={{ left: `${(Math.max(0, at - start) / 86_400_000) * 100}%` }} />
      </div>
      <div className="water-hours muted">
        {marks.map((h) => {
          const time = new Date(start + h * 3_600_000)
          return (
            <span key={h} data-end={h === 0 ? 'first' : h === 24 ? 'last' : undefined} style={{ left: `${(h / 24) * 100}%` }}>
              {time.getHours() === 0 ? formatWeekday(time) : String(time.getHours()).padStart(2, '0')}
            </span>
          )
        })}
      </div>
    </div>
  )
}

/** The parts of one day with water, over its whole width. */
export function WaterParts({ day, parts }: { day: Date; parts: WaterPart[] }) {
  return <Parts windows={windowsOn(day, parts)} />
}
function Parts({ windows }: { windows: ReturnType<typeof windowsOn> }) {
  return windows.map((w) => <i key={w.from} data-kind={w.kind} style={{ left: `${w.from * 100}%`, width: `${(w.to - w.from) * 100}%` }} />)
}
