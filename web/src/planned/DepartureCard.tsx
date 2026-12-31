import { useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { PlannedRoute, RouteCurrent, RouteDeparture, RouteDepartures, RouteWater, RouteWeather } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatWeekday, formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { percent, sailIndexText } from '../weather/WeatherOverview.tsx'
import { appliedBy, DepartureTip, filteredOut } from './BestDepartures.tsx'
import { currentSays, startText } from './current.ts'
import { currentShort, currentText } from './PaceFacts.tsx'
import { barStart, partsOf, QUARTER, windowsFrom } from './water.ts'
import { Parts, waterSays } from './WaterCard.tsx'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** The best departure (the server's `rank`) in the 24 hours from `start`; `chosen`: the boat leaves then. Null where none passes the filters. */
export function bestOfDay(departures: RouteDeparture[], start: number, departAt: string): { depart: string; chosen: boolean } | null {
  let best: RouteDeparture | null = null
  for (const d of departures) {
    const time = Date.parse(d.depart)
    if (d.rank === null || time < start || time >= start + DAY) continue
    if (!best || d.rank < best.rank!) best = d
  }
  return best && { depart: best.depart, chosen: Math.abs(Date.parse(best.depart) - Date.parse(departAt)) < 60_000 }
}

interface Row {
  key: string
  label: ReactNode
  bar: ReactNode
  tall?: boolean
  /** What it means for the chosen departure. */
  value: ReactNode
  /** Only what is wrong has a colour. */
  tone?: 'warning' | 'danger' | undefined
}

/**
 * Everything the departure decides, in one box (owner's decisions 2026-12-29 on pictures): the level, the Sail index, the water and
 * the current as a line each over the same 24 hours of departures (`barStart`), what it is at the chosen one at its end, one mark
 * through all of them, and the best departure of these hours. No titles and no icons ("do we really need them?"): only what is wrong has
 * a colour. Water and current only where the departure matters for them, so a lake has two lines.
 *
 * "Best" counts all four: the best hour by the rules and filters of the best departures below (`rank`, the server's), no longer the
 * fastest with the current; none where no hour passes the filters, rather than the least bad. A tap anywhere on the lines leaves
 * then. Water that no departure changes (too shallow without a tide, too little all week) is words above the lines; too little or
 * just enough opens the shallowest place in "On the way". By the forecast: for planning, not for navigation.
 */
export function DepartureCard({
  departures,
  answer,
  water,
  current,
  route,
  draft,
  reverse,
  departAt,
  onChoose,
  onShow,
}: {
  /** Undefined: not known (yet); the lines of the level and the Sail index stay empty. */
  departures: RouteDepartures | undefined
  /** The weather of the chosen departure. */
  answer: Pick<RouteWeather, 'rating' | 'sailIndex' | 'pace'>
  water: RouteWater | undefined
  current?: RouteCurrent | undefined
  route: PlannedRoute
  draft: number | null
  reverse: boolean
  departAt: string
  onChoose: (iso: string) => void
  /** Opens that place in "On the way" and on the map. */
  onShow: (id: string) => void
}) {
  const says = waterSays({ water, route, draft, reverse, departAt })
  const flow = currentSays(current, departAt)
  const at = Date.parse(departAt)
  const hours = departures?.departures ?? []
  const from = (says?.differs ? water?.from : null) ?? (flow ? current?.from : null) ?? hours[0]?.depart ?? new Date(Date.now() + QUARTER).toISOString()
  const start = barStart({ from }, at)
  const best = bestOfDay(hours, start, departAt)
  const shown = hours.flatMap((d) => {
    const hour = (Date.parse(d.depart) - start) / HOUR
    return hour >= 0 && hour < 24 ? [{ d, left: `${(hour / 24) * 100}%` }] : []
  })
  // the hour under the mouse, in the card of the best departures' strip (owner's wish 2026-12-31); touch has none, a tap leaves then
  const [over, setOver] = useState<{ depart: string; x: number; height: number } | null>(null)
  const tip = over && shown.find(({ d }) => d.depart === over.depart)
  const point = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse') return
    const pick = e.currentTarget
    const box = pick.getBoundingClientRect()
    const time = start + ((e.clientX - box.left) / box.width) * DAY
    const hour = shown.find(({ d }) => time >= Date.parse(d.depart) && time < Date.parse(d.depart) + HOUR)
    setOver(hour ? { depart: hour.d.depart, x: pick.offsetLeft + ((Date.parse(hour.d.depart) + HOUR / 2 - start) / DAY) * pick.offsetWidth, height: pick.offsetHeight } : null)
  }
  const { level } = answer.rating
  const { current: pace, currentRough: rough } = answer.pace
  const spot = says?.spot
  const rows: Row[] = [
    {
      key: 'level',
      label: t('departCard.level'),
      bar: shown.map(({ d, left }) => (d.level === null ? null : <i key={d.depart} className="depart-hour" data-level={d.level} data-covered={d.covered ? undefined : 'false'} style={{ left }} />)),
      value: level === null ? '–' : t(`rating.label.${level}` as 'rating.label.1'),
      tone: level === 5 ? 'danger' : undefined,
    },
    {
      key: 'sail',
      label: (
        <>
          <span aria-hidden="true">{t('departCard.sail')}</span>
          <span className="visually-hidden">{t('departures.sailIndexName')}</span>
        </>
      ),
      bar: shown.map(({ d, left }) => (d.covered ? <i key={d.depart} className="depart-sail" style={{ left, height: `${d.sailIndex * 100}%` }} /> : null)),
      tall: true,
      value: answer.sailIndex ? <span title={sailIndexText(answer.sailIndex)}>{percent(answer.sailIndex.sailIndex)}</span> : '–',
    },
    ...(says?.differs
      ? [
          {
            key: 'water',
            label: t('departCard.water'),
            bar: <Parts windows={windowsFrom(start, partsOf(water!))} />,
            value:
              spot === undefined ? (
                t(`departCard.water.${says.kind}`)
              ) : (
                <button type="button" onClick={() => onShow(spot)} title={t('tabs.way')}>
                  {t(`departCard.water.${says.kind}`)}
                  <span className="visually-hidden">, {t('tabs.way')}</span>
                </button>
              ),
            tone: says.kind === 'enough' ? undefined : says.kind === 'tight' ? ('warning' as const) : ('danger' as const),
          },
        ]
      : []),
    ...(flow
      ? [
          {
            key: 'current',
            label: t('departCard.current'),
            bar: <Parts windows={windowsFrom(start, current!.windows.map((w) => ({ kind: 'current' as const, from: w.from, to: w.to })))} />,
            value: (
              <>
                <span aria-hidden="true" title={currentText(pace, rough)}>
                  {currentShort(pace, rough)}
                </span>
                <span className="visually-hidden">
                  {currentText(pace, rough)}, {flow.title}
                </span>
              </>
            ),
            // one that is not good and yet saves is no warning: its line shows the better ones
            tone: !flow.fair && pace > 0 && currentShort(pace) !== currentShort(0) ? ('warning' as const) : undefined,
          },
        ]
      : []),
  ]
  const last = rows.length + 1
  return (
    <section className="depart-card" aria-label={t('departCard.title')}>
      {says && !says.differs ? <WaterNote title={says.title} text={says.text} onOpen={spot === undefined ? undefined : () => onShow(spot)} /> : null}
      <div className="depart-lines">
        {rows.map((r, i) => (
          <div key={r.key} className="depart-line" data-line={r.key}>
            <span className="depart-label" style={{ gridRow: i + 1 }}>
              {r.label}
            </span>
            <span className={r.tall ? 'depart-bar tall' : 'depart-bar'} style={{ gridRow: i + 1 }} aria-hidden="true">
              {r.bar}
            </span>
            <span className="depart-value" data-tone={r.tone} style={{ gridRow: i + 1 }} aria-live="polite">
              {r.value}
            </span>
          </div>
        ))}
        <Pick start={start} at={at} rows={rows.length} over={tip ? { depart: tip.d.depart, left: tip.left } : null} onPoint={point} onLeave={() => setOver(null)} onChoose={onChoose} />
        {tip && departures ? <DepartureTip d={tip.d} x={over.x} y={0} height={over.height} out={filteredOut(tip.d, appliedBy(departures))} water={says?.differs === true} current={flow !== null} /> : null}
        <span className="depart-label" style={{ gridRow: last }} aria-hidden="true">
          {t('water.leave')}
        </span>
        <Hours start={start} row={last} />
        {best ? <Best best={best} departAt={departAt} row={last} onChoose={onChoose} /> : null}
      </div>
      {flow?.lock ? <p className="muted">{flow.lock}</p> : null}
    </section>
  )
}

/** The mark at the chosen departure; a tap anywhere leaves then, a click with the mouse at the hour it shows (`over`). For the mouse and touch only, the stepper above does the same for everyone. */
function Pick({ start, at, rows, over, onPoint, onLeave, onChoose }: { start: number; at: number; rows: number; over: { depart: string; left: string } | null; onPoint: (e: PointerEvent<HTMLElement>) => void; onLeave: () => void; onChoose: (iso: string) => void }) {
  const pick = (e: MouseEvent<HTMLElement>) => {
    if (over) return onChoose(over.depart)
    const box = e.currentTarget.getBoundingClientRect()
    if (!box.width) return
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
    onChoose(new Date(start + Math.min(95, Math.floor(share * 96)) * QUARTER).toISOString())
  }
  return (
    <div className="depart-pick" style={{ gridRow: `1 / span ${rows}` }} onClick={pick} onPointerMove={onPoint} onPointerLeave={onLeave} aria-hidden="true">
      {over ? <i style={{ left: over.left }} /> : null}
      <b style={{ left: `${(Math.max(0, at - start) / DAY) * 100}%` }} />
    </div>
  )
}

/** The clock's quarters of the day, midnight as the day that begins; by the calendar, as a day may have 23 or 25 hours. */
function Hours({ start, row }: { start: number; row: number }) {
  const marks = Array.from({ length: 25 }, (_, h) => h).filter((h) => new Date(start + h * HOUR).getHours() % 6 === 0)
  return (
    <div className="depart-hours" style={{ gridRow: row }} aria-hidden="true">
      {marks.map((h) => {
        const time = new Date(start + h * HOUR)
        return (
          <span key={h} data-end={h === 0 ? 'first' : h === 24 ? 'last' : undefined} style={{ left: `${(h / 24) * 100}%` }}>
            {time.getHours() === 0 ? formatWeekday(time) : String(time.getHours()).padStart(2, '0')}
          </span>
        )
      })}
    </div>
  )
}

function Best({ best, departAt, row, onChoose }: { best: { depart: string; chosen: boolean }; departAt: string; row: number; onChoose: (iso: string) => void }) {
  if (best.chosen) {
    return (
      <span className="depart-value depart-is-best" style={{ gridRow: row }}>
        {t('departCard.isBest')} <Icon name="check" size={14} />
      </span>
    )
  }
  // with the weekday where it is another day: "Best 07:00" beside Thursday 09:00 read like one gone by
  const text = t('departCard.best', { when: startText(best.depart, departAt) })
  const name = t('departCard.leaveBest', { best: text, when: formatWeekdayTime(best.depart) })
  return (
    <button type="button" className="depart-value depart-best" style={{ gridRow: row }} onClick={() => onChoose(best.depart)} aria-label={name} title={name}>
      {text}
    </button>
  )
}

/** Water that no departure changes. */
function WaterNote({ title, text, onOpen }: { title: string; text: string; onOpen: (() => void) | undefined }) {
  return (
    <div className="depart-note">
      {onOpen ? (
        <button type="button" onClick={onOpen} title={t('tabs.way')}>
          {title}
          <span className="visually-hidden">, {t('tabs.way')}</span>
          <Icon name="chevron" size={14} />
        </button>
      ) : (
        <strong>{title}</strong>
      )}
      {text ? <p className="muted">{text}</p> : null}
    </div>
  )
}
