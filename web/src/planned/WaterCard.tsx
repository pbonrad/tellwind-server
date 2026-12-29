import { Fragment, type MouseEvent } from 'react'
import type { PlannedRoute, RouteCurrent, RouteDepth, RouteWater } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatWeekday } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { bestCurrent, currentSays, startText, type CurrentSays } from './current.ts'
import { currentText } from './PaceFacts.tsx'
import { alwaysAlike, barStart, nextEnough, nextMost, partsOf, QUARTER, waterAt, windowsFrom, windowsOn, type WaterPart, type WaterWindow } from './water.ts'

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

/**
 * Whether there is enough water at the chosen departure, and when there is (0.36.0, owner's decisions 2026-12-25): a bar with
 * the departures of 24 hours from now on (`barStart`; enough, just enough, too little); no times, depth or place in words beside it, the line opens the shallowest place in "On the way" instead (owner, 2026-12-27; only the line, not the whole box, since 2026-12-29). Too little all week: those with
 * the most water, hatched, as the skipper may know better that it fits (owner, 2026-12-26). In place of the box saying that the
 * route is too shallow at the lowest tide. Too shallow where there is no tide: only that, no times. Nothing where the departure makes no difference. By the forecast, not for navigation.
 *
 * Since 0.39 also whether the current is with the boat (owner's decisions 2026-12-29 on pictures): always one box; a line of words for each
 * of the two that matters, and where both do two bars over the same hours, so that it shows which of them holds the boat back.
 * Beside the current's words the best departure for it as a button (owner, 2026-12-29), also while the chosen one is a good one.
 * The current's words are what it does to this passage, compared with none (owner, same day: "then you have all together"), no longer a second number under
 * the arrival; the arrow's colour says whether the departure is a good one. A tap anywhere on a bar leaves then (owner, same day: only its parts was strange).
 */
export function WaterCard({
  onChoose,
  onShow,
  current,
  pace,
  ...passage
}: {
  current?: RouteCurrent | undefined
  /** s the current adds to this passage; below 0: saves. */
  pace: number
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
  const start = barStart({ from: says?.differs || !flow ? water!.from : current!.from! }, at)
  const best = flow ? bestCurrent(current, water, passage.departAt, start) : null
  const bars: Bar[] = [
    ...(says?.differs ? [{ label: t('current.barWater'), parts: partsOf(water!) }] : []),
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
            // its area is the whole line (CSS)
            <button type="button" className="water-card-open" onClick={open} aria-label={t('tabs.way')} title={t('tabs.way')}>
              <Icon name="chevron" size={16} />
            </button>
          ) : null}
        </div>
      ) : null}
      {flow ? <CurrentLine says={flow} pace={pace} best={best} departAt={passage.departAt} onChoose={onChoose} /> : null}
      {bars.length ? <HoursBars start={start} bars={bars} at={at} onChoose={onChoose} /> : null}
    </section>
  )
}

function CurrentLine({ says, pace, best, departAt, onChoose }: { says: CurrentSays; pace: number; best: ReturnType<typeof bestCurrent>; departAt: string; onChoose: (iso: string) => void }) {
  const when = best && startText(best.depart, departAt)
  return (
    <div className="water-card-head current-line" data-fair={says.fair}>
      <Icon name="flow" size={22} />
      <div aria-live="polite">
        <strong>{currentText(pace)}</strong>
        {/* what the arrow's colour says */}
        <span className="visually-hidden">{says.title}</span>
        {says.lock ? <span className="muted">{says.lock}</span> : null}
      </div>
      {best?.chosen ? (
        <span className="current-is-best">
          {t('current.isBest')} <Icon name="check" size={14} />
        </span>
      ) : best && when ? (
        <button type="button" className="current-best" onClick={() => onChoose(best.depart)} aria-label={t('current.leaveBest', { when })} title={t('current.leaveBest', { when })}>
          {t('current.best', { when })}
        </button>
      ) : null}
    </div>
  )
}

const shallowest = (list: RouteDepth[] | undefined, kind: RouteDepth['kind']) =>
  list?.filter((s) => s.kind === kind).reduce<RouteDepth | undefined>((least, s) => (!least || s.depth < least.depth ? s : least), undefined)

interface Bar {
  label: string
  parts: Part[]
}
type Part = Pick<WaterPart, 'from' | 'to'> & { kind: WaterPart['kind'] | 'current' }

/**
 * The departures of 24 hours: blue enough, light blue just enough, hatched the most there is, empty too little; green with the current; a mark at the chosen one. A tap anywhere
 * leaves then; for the mouse and touch only, the stepper above does the same for everyone. A single bar is called "Leave", two say what they
 * are and "Leave" stands at the hours: they are departures.
 */
function HoursBars({ start, bars, at, onChoose }: { start: number; bars: Bar[]; at: number; onChoose: (iso: string) => void }) {
  // the clock's quarters of the day, midnight as the day that begins; by the calendar, as a day may have 23 or 25 hours
  const marks = Array.from({ length: 25 }, (_, h) => h).filter((h) => new Date(start + h * 3_600_000).getHours() % 6 === 0)
  const pick = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (!box.width) return
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
    onChoose(new Date(start + Math.min(95, Math.floor(share * 96)) * QUARTER).toISOString())
  }
  const two = bars.length > 1
  return (
    <div className="water-day" data-bars={bars.length} aria-hidden="true">
      {bars.map((bar) => (
        <Fragment key={bar.label}>
          <span className="water-leave muted">{two ? bar.label : t('water.leave')}</span>
          <div className="water-bar" onClick={pick}>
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
