import { Fragment, type MouseEvent } from 'react'
import type { PlannedRoute, RouteCurrent, RouteDepth, RouteWater } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatWeekday } from '../format/time.ts'
import { formatBoatLength, formatDepth, formatDistance, formatNear } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { depthText } from '../map/OnTheWay.tsx'
import { currentSays, startText, type CurrentSays } from './current.ts'
import { alwaysAlike, barStart, nextEnough, nextMost, partsOf, QUARTER, waterAt, windowsFrom, windowsOn, type WaterPart, type WaterWindow } from './water.ts'

/** A shallow place this close to an end of the route (m) is "near" it; else its distance is given. */
const NEAR_END_M = 3 * 1852

type Says = { kind: 'enough' | 'tight' | 'shallow'; title: string; /** Only what no departure changes: elsewhere the bar says when, and "On the way" where and how deep. */ text: string; /** The shallowest place at this departure, as in "On the way". */ spot?: string | undefined; /** For the dashboard, which has no bar: the next departures with enough, or with the most there is, where this one has too little: when to leave, and the one line it shows. */ next?: { depart: string; text: string } | undefined; /** The departures differ: worth a look at the day. */ differs?: boolean }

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

/**
 * Whether there is enough water at the chosen departure, and when there is (0.36.0, owner's decisions 2026-12-25): a bar with
 * the departures of 24 hours from now on (`barStart`; enough, just enough, too little); no times, depth or place in words beside it, the whole box opens the shallowest place in "On the way" instead (owner, 2026-12-27). Too little all week: those with
 * the most water, hatched, as the skipper may know better that it fits (owner, 2026-12-26). In place of the box saying that the
 * route is too shallow at the lowest tide. Too shallow where there is no tide: only that, no times. Nothing where the departure makes no difference. By the forecast, not for navigation.
 *
 * Since 0.39 also whether the current is with the boat (owner's decisions 2026-12-29 on pictures): always one box; a line of words for each
 * of the two that matters, and where both do two bars over the same hours, so that it shows which of them holds the boat back.
 */
export function WaterCard({
  onChoose,
  onShow,
  current,
  ...passage
}: {
  current?: RouteCurrent | undefined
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
  const flow = currentSays(current, passage.departAt)
  if (!says && !flow) return null
  const { water } = passage
  const spot = says?.spot
  const open = spot === undefined ? undefined : () => onShow(spot)
  const at = Date.parse(passage.departAt)
  const bars: Bar[] = [
    ...(says?.differs ? [{ label: t('current.barWater'), parts: partsOf(water!), onMiss: water!.windows.length ? undefined : open }] : []),
    ...(flow ? [{ label: t('current.barCurrent'), parts: current!.windows.map(({ from, to }) => ({ kind: 'current' as const, from, to })) }] : []),
  ]
  return (
    <section className="water-card" data-kind={says?.kind} aria-label={t(!flow ? 'water.label' : says ? 'current.withWater' : 'current.label')}>
      {says ? (
        <div className="water-card-head">
          <Icon name={says.kind === 'enough' ? 'waves' : 'depth'} size={22} />
          <div aria-live="polite">
            <strong>{says.title}</strong>
            {says.text ? <span className="muted">{says.text}</span> : null}
          </div>
          {open ? (
            // its area is the whole box (CSS), the bars lie above it
            <button type="button" className="water-card-open" onClick={open} aria-label={t('tabs.way')} title={t('tabs.way')}>
              <Icon name="chevron" size={16} />
            </button>
          ) : null}
        </div>
      ) : null}
      {flow ? <CurrentLine says={flow} /> : null}
      {bars.length ? <HoursBars start={barStart({ from: says?.differs ? water!.from : current!.from! }, at)} bars={bars} at={at} onChoose={onChoose} /> : null}
    </section>
  )
}

function CurrentLine({ says }: { says: CurrentSays }) {
  return (
    <div className="water-card-head current-line" data-fair={says.fair}>
      <Icon name="flow" size={22} />
      <div aria-live="polite">
        <strong>{says.title}</strong>
        {says.lock ? <span className="muted">{says.lock}</span> : null}
      </div>
    </div>
  )
}

/** As the depths beside it, 1.85 m to the centimetre. */
const draftOf = (draft: number) => (Math.abs(draft * 10 - Math.round(draft * 10)) < 1e-6 ? formatDepth(draft) : formatBoatLength(draft))

const shallowest = (list: RouteDepth[] | undefined, kind: RouteDepth['kind']) =>
  list?.filter((s) => s.kind === kind).reduce<RouteDepth | undefined>((least, s) => (!least || s.depth < least.depth ? s : least), undefined)

interface Bar {
  label: string
  parts: Part[]
  /** A tap beside the parts: as on the box around it. None on a week with enough water, where it is a near miss. */
  onMiss?: (() => void) | undefined
}
type Part = Pick<WaterPart, 'from' | 'to'> & { kind: WaterPart['kind'] | 'current' }

/**
 * The departures of 24 hours: blue enough, light blue just enough, hatched the most there is, empty too little; green with the current; a mark at the chosen one. A tap on such a
 * part leaves then; for the mouse and touch only, the stepper above does the same for everyone. A single bar is called "Leave", two say what they
 * are and "Leave" stands at the hours: they are departures.
 */
function HoursBars({ start, bars, at, onChoose }: { start: number; bars: Bar[]; at: number; onChoose: (iso: string) => void }) {
  // the clock's quarters of the day, midnight as the day that begins; by the calendar, as a day may have 23 or 25 hours
  const marks = Array.from({ length: 25 }, (_, h) => h).filter((h) => new Date(start + h * 3_600_000).getHours() % 6 === 0)
  const pick = (e: MouseEvent<HTMLElement>, { parts, onMiss }: Bar) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (!box.width) return
    const t = start + Math.floor((((e.clientX - box.left) / box.width) * 86_400_000) / QUARTER) * QUARTER
    const w = parts.find((x) => t >= Date.parse(x.from) && t <= Date.parse(x.to))
    if (w) onChoose(new Date(t).toISOString())
    else onMiss?.()
  }
  const two = bars.length > 1
  return (
    <div className="water-day" data-bars={bars.length} aria-hidden="true">
      {bars.map((bar) => (
        <Fragment key={bar.label}>
          <span className="water-leave muted">{two ? bar.label : t('water.leave')}</span>
          <div className="water-bar" onClick={(e) => pick(e, bar)}>
            <Parts windows={windowsFrom(start, bar.parts)} />
            <b style={{ left: `${(Math.max(0, at - start) / 86_400_000) * 100}%` }} />
          </div>
        </Fragment>
      ))}
      {two ? <span className="water-leave muted">{t('water.leave')}</span> : null}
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
function Parts({ windows }: { windows: Array<{ kind: Part['kind']; from: number; to: number }> }) {
  return windows.map((w) => <i key={w.from} data-kind={w.kind} style={{ left: `${w.from * 100}%`, width: `${(w.to - w.from) * 100}%` }} />)
}
