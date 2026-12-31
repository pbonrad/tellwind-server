import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../components/Icon.tsx'
import type { RouteDeparture, RouteDepartures, RouteWater } from '../api/schema.gen.ts'
import { dayKey, formatTime, formatWeekdayDay, formatWeekdayTime } from '../format/time.ts'
import { format, formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { arrivalText } from './closed.ts'
import { longerText, longerTime } from './current.ts'
import { KNOT, LevelBadge, LIGHT_WIND_KN, percent, SailIndexBadge, sailReasons } from '../weather/WeatherOverview.tsx'
import type { useRouteDepartures } from './queries.ts'
import { depthText } from '../map/OnTheWay.tsx'
import { alwaysAlike, partsOf, settlesFor, type WaterPart } from './water.ts'
import { WaterParts } from './WaterCard.tsx'

const HOUR = 3_600_000

/**
 * The suggestions' filters (owner's decisions 2026-12-19: they depend on the route, so the user chooses): arrive in
 * daylight (on by default) and depart in daylight (off: any hour counts); enough water on the way (0.36.0, on, owner's
 * decision 2026-12-25), only where the water differs by departure; with the current (0.39, on, owner's decision
 * 2026-12-29), only where it makes a difference. Remembered per route in this browser only.
 */
export interface DepartureFilters {
  arrive: boolean
  depart: boolean
  water: boolean
  current: boolean
}

const DEFAULT_FILTERS: DepartureFilters = { arrive: true, depart: false, water: true, current: true }
const filtersKey = (boatId: string, routeId: string) => `tellwind.departureFilters.${boatId}.${routeId}`

export function storedFilters(boatId: string, routeId: string): DepartureFilters {
  try {
    const v = JSON.parse(localStorage.getItem(filtersKey(boatId, routeId)) ?? 'null') as Partial<DepartureFilters> | null
    const or = (key: keyof DepartureFilters) => (typeof v?.[key] === 'boolean' ? v[key] : DEFAULT_FILTERS[key])
    return { arrive: or('arrive'), depart: or('depart'), water: or('water'), current: or('current') }
  } catch {
    return DEFAULT_FILTERS
  }
}

/** The route's filters, for the suggestions and for "Best" in the box above: one choice. */
export function useDepartureFilters(boatId: string, routeId: string) {
  const [filters, setFilters] = useState(() => storedFilters(boatId, routeId))
  const toggle = (key: keyof DepartureFilters) => {
    const next = { ...filters, [key]: !filters[key] }
    setFilters(next)
    storeFilters(boatId, routeId, next)
  }
  return { filters, toggle }
}

/** What the server is asked for by them. */
export const askedBy = (f: DepartureFilters) => ({ daylight: f.arrive, departDaylight: f.depart, enoughWater: f.water, withCurrent: f.current })

function storeFilters(boatId: string, routeId: string, f: DepartureFilters) {
  try {
    if ((Object.keys(DEFAULT_FILTERS) as (keyof DepartureFilters)[]).every((key) => f[key] === DEFAULT_FILTERS[key])) localStorage.removeItem(filtersKey(boatId, routeId))
    else localStorage.setItem(filtersKey(boatId, routeId), JSON.stringify(f))
  } catch {
    // private mode: the choice lasts for this page only
  }
}

/** The filters as the server applied them: `settledFor` where the week has no departure with enough water. */
type AppliedFilters = DepartureFilters & { settledFor: RouteDepartures['settledFor'] }
export const appliedBy = (d: RouteDepartures): AppliedFilters => ({ arrive: d.daylightOnly, depart: d.departDaylight, water: d.enoughWater, current: d.withCurrent, settledFor: d.settledFor })

/** A departure the filters leave out of the suggestions (dimmed in the strip; the forecast's own gaps are hatched). */
export const filteredOut = (d: RouteDeparture, f: AppliedFilters) =>
  (f.current && d.current?.fair === false) ||
  (f.arrive && d.dark !== 'day') ||
  (f.depart && d.departDark) ||
  (f.water && d.water !== null && d.water !== 'enough' && !(f.settledFor === 'tight' && d.water === 'tight') && !(f.settledFor === 'most' && d.mostWater !== null))

/** Just enough or too little water, with the depth where there is never more; null: enough, or not known. */
export function waterNote(d: Pick<RouteDeparture, 'water' | 'mostWater'>): string | null {
  if (d.mostWater !== null) return t('departures.water.most', { depth: depthText(d.mostWater) })
  return d.water === 'tight' || d.water === 'shallow' ? t(`departures.water.${d.water}`) : null
}

/** How much longer by the current than at that tide's best; null: with it, or it makes no difference. */
const currentNote = (d: Pick<RouteDeparture, 'current'>): string | null => (d.current && !d.current.fair ? longerText(d.current.longer) : null)

/** A Sail index under this is marked in the strip, as the server's `LOW_SAIL_INDEX` (kept in step by hand). */
export const LOW_SAIL_INDEX = 0.5

const low = (d: RouteDeparture) => d.covered && d.sailIndex < LOW_SAIL_INDEX

/**
 * The best departures (2026-12-19, owner's decisions): closed at first, a one-line button (owner's wish: it takes too
 * much room otherwise); opened, up to three suggested windows, best first, and a strip with every departure hour of
 * the forecast coloured by the passage's level, a row per day. A tap on either sets the
 * departure. Easy and Light first (the same), then Sustained and harder; within that the Sail index (the share of
 * the way neither upwind nor becalmed) in 10 % steps, then no broken sea (the server ranks them, the level is never
 * changed; owner's decisions 2026-12-20). Two filters, "Depart in daylight" and "Arrive in daylight", leave the others out of the
 * suggestions. By the forecast: for planning, not for navigation.
 */
export function BestDepartures({
  query,
  filters,
  toggle,
  departAt,
  startOpen = false,
  water,
  onChoose,
}: {
  /** The page's: the box above shows the same hours. */
  query: ReturnType<typeof useRouteDepartures>
  /** Unfolded at first: opened with "Plan departure". */
  startOpen?: boolean
  /** The departures with enough water (0.36.0), or with the most where there is never enough: a bar under each day where they differ. */
  water?: RouteWater | undefined
  /** The departure shown (now, chosen or dragged to). */
  departAt: string
  onChoose: (iso: string) => void
} & ReturnType<typeof useDepartureFilters>) {
  const [open, setOpen] = useState(startOpen)
  // how they are ranked, behind an ⓘ (owner's wish: no paragraph of text in the way)
  const [explained, setExplained] = useState(false)
  const id = useId()
  const parts = water?.status === 'ready' && !alwaysAlike(water) ? partsOf(water) : null
  const settled = water && parts ? settlesFor(water) : null
  const data = query.data
  const tidal = data?.departures.some((d) => d.current) ?? false
  return (
    <section className={open ? 'best-departures open' : 'best-departures'} aria-labelledby={`${id}-title`}>
      <div className="best-departures-head">
        <h3 className="best-departures-title">
          <button type="button" id={`${id}-title`} className="best-departures-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
            <Icon name="chevron" size={16} />
            {t('departures.title')}
          </button>
        </h3>
        {open ? (
          <button
            type="button"
            className="icon-button rating-info"
            aria-expanded={explained}
            aria-controls={`${id}-hint`}
            aria-label={t('departures.explain')}
            title={t('departures.explain')}
            onClick={() => setExplained((e) => !e)}
          >
            <Icon name="info" size={18} />
          </button>
        ) : null}
      </div>
      {open ? (
        <div id={id} className="best-departures-body">
          <p id={`${id}-hint`} className="best-departures-hint muted" hidden={!explained}>
            {t('departures.hint', { wind: format('windSpeed', LIGHT_WIND_KN * KNOT, 0) })} {parts ? t(settled === 'most' ? 'departures.mostWaterHint' : 'departures.waterHint') : null} {tidal ? t('departures.currentHint') : null}
          </p>
          {/* the filters as pills right under the title (owner's report: a checkbox on its own line looked lost) */}
          <div className="best-departures-filters" role="group" aria-label={t('departures.filters')}>
            {/* a tick while on, a plus while off, so a pill keeps its size (owner's wish) and the off one looks whole
                (owner's report 2026-12-19: an empty gap felt like something missing) */}
            {parts ? (
              <button type="button" className="filter-pill" aria-pressed={filters.water} onClick={() => toggle('water')}>
                <Icon name={filters.water ? 'check' : 'plus'} size={14} />
                {t(settled === 'most' ? 'departures.mostWater' : settled === 'tight' ? 'departures.tightWater' : 'departures.enoughWater')}
              </button>
            ) : null}
            {tidal ? (
              <button type="button" className="filter-pill" aria-pressed={filters.current} onClick={() => toggle('current')}>
                <Icon name={filters.current ? 'check' : 'plus'} size={14} />
                {t('departures.withCurrent')}
              </button>
            ) : null}
            <button type="button" className="filter-pill" aria-pressed={filters.depart} onClick={() => toggle('depart')}>
              <Icon name={filters.depart ? 'check' : 'plus'} size={14} />
              {t('departures.departDaylight')}
            </button>
            <button type="button" className="filter-pill" aria-pressed={filters.arrive} onClick={() => toggle('arrive')}>
              <Icon name={filters.arrive ? 'check' : 'plus'} size={14} />
              {t('departures.daylight')}
            </button>
          </div>
          {data ? (
            data.departures.length ? (
              <>
                {data.noneWithCurrent ? <p className="muted">{t('departures.noneWithCurrent')}</p> : null}
                {data.best.length ? <Suggestions data={data} departAt={departAt} onChoose={onChoose} /> : <p className="muted">{t('departures.noMatch')}</p>}
                <DepartureStrip departures={data.departures} filters={appliedBy(data)} water={parts} departAt={departAt} onChoose={onChoose} />
              </>
            ) : (
              <p className="muted">{t('departures.none')}</p>
            )
          ) : query.isError ? (
            <p className="muted" role="status">
              {t('departures.unavailable')}
            </p>
          ) : (
            <p className="muted" role="status">
              {t('departures.loading')}
            </p>
          )}
        </div>
      ) : null}
    </section>
  )
}

/** The hour a departure lies in (the strip's cell for it). */
const hourOf = (iso: string) => Math.floor(Date.parse(iso) / HOUR) * HOUR

/** Why not all of the way sails: the miles upwind and with little wind, from half a mile. */
const reasons = (d: RouteDeparture): string[] => (d.covered ? sailReasons(d) : [])

/** "leaves in the dark" (sailor review: night departures count, but say so); null by day. */
export function leaves(d: Pick<RouteDeparture, 'departLight'>): string | null {
  if (d.departLight === 'dark') return t('departures.leavesDark')
  if (d.departLight === 'sunrise') return t('departures.leavesBeforeSunrise')
  return d.departLight === 'sunset' ? t('departures.leavesAfterSunset') : null
}

/** What makes it less than easy, in words: the Sail index, the light at the arrival, a broken sea. */
function notes(d: RouteDeparture): string[] {
  const out: string[] = []
  // the Sail index in place of the miles upwind and becalmed (owner's decisions 2026-12-19/20); the hover says why
  if (d.covered) out.push(t('departures.sailIndex', { share: percent(d.sailIndex) }))
  if (d.dark === 'dark') out.push(t('departures.afterDark'))
  else if (d.dark === 'sunrise') out.push(t('departures.beforeSunrise'))
  else if (d.dark === 'sunset') out.push(t('departures.afterSunset'))
  if (d.broken) out.push(t('departures.broken'))
  const water = waterNote(d)
  if (water) out.push(water)
  const current = currentNote(d)
  if (current) out.push(current)
  return out
}

function Suggestions({ data, departAt, onChoose }: { data: RouteDepartures; departAt: string; onChoose: (iso: string) => void }) {
  const byTime = useMemo(() => new Map(data.departures.map((d) => [d.depart, d])), [data])
  const shown = hourOf(departAt)
  if (data.best.length === 0) return null
  return (
    <ol className="best-departures-list">
      {data.best.map((w) => {
        const best = byTime.get(w.best)
        if (!best) return null
        // the visible text is the button's name (axe: label-content-name-mismatch)
        const inside = shown >= Date.parse(w.from) && shown <= Date.parse(w.to)
        // the end with its weekday where it is another day ("Sat 23:00–Sun 04:00", not "–04:00")
        const across = dayKey(w.to) !== dayKey(w.from)
        const to = across ? formatWeekdayTime(w.to) : formatTime(w.to)
        const when = w.from === w.to ? formatWeekdayTime(w.from) : t('departures.window', { from: formatWeekdayTime(w.from), to })
        // the Sail index beside the level (owner's decision 2026-12-20), not again in the notes
        // how long first: it differs with the tide (owner's decision 2026-12-27: shown, never ranked by); the arrival before
        // the notes on the light, so that it is never the part cut off
        const rest = [
          best.closed ? null : formatDuration((Date.parse(best.arrive) - Date.parse(best.depart)) / 1000),
          arrivalText(best),
          leaves(best),
          ...notes(best).slice(1),
        ].filter(Boolean)
        return (
          <li key={w.best}>
            <button
              type="button"
              className={['best-departure', across && 'across', when.length > 20 && 'long'].filter(Boolean).join(' ')}
              aria-current={inside ? 'true' : undefined}
              onClick={() => onChoose(best.depart)}
            >
              {/* two lines, each kept to one (owner's report: rows that wrapped moved the layout up and down); where
                  it is narrow the Sail index starts the second, so the times are never cut (2026-12-24) */}
              <span className="best-departure-when">{when}</span>
              <LevelBadge level={best.level} />
              <SailIndexBadge value={best} />
              <span className="best-departure-notes muted" title={rest.join(' · ')}>
                {rest.join(' · ')}
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/** A row per local day, a column per local hour; hours before the first departure stay empty. */
function DepartureStrip({
  departures,
  filters,
  water,
  departAt,
  onChoose,
}: {
  departures: RouteDeparture[]
  /** Those the filters leave out are dimmed: never suggested, still a tap away. */
  filters: AppliedFilters
  water: WaterPart[] | null
  departAt: string
  onChoose: (iso: string) => void
}) {
  const days = useMemo(() => {
    const out: Array<{ key: string; first: string; hours: Map<number, RouteDeparture> }> = []
    for (const d of departures) {
      const key = dayKey(d.depart)
      let day = out.at(-1)
      if (day?.key !== key) out.push((day = { key, first: d.depart, hours: new Map() }))
      const h = new Date(d.depart).getHours()
      if (!day.hours.has(h)) day.hours.set(h, d) // the hour a clock goes back: the first
    }
    return out
  }, [departures])
  const shown = hourOf(departAt)
  // the hour under the mouse or keyboard focus, in a card over the strip (owner's wish 2026-12-19: the browser's own
  // tooltip was one small line, late); touch has none, a tap chooses the hour and the passage shows it
  const [tip, setTip] = useState<{ d: RouteDeparture; x: number; y: number; height: number } | null>(null)
  const show = (d: RouteDeparture, el: HTMLElement) => setTip({ d, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop, height: el.offsetHeight })
  const hide = (d: RouteDeparture) => setTip((cur) => (cur?.d === d ? null : cur))
  return (
    <div className="departure-strip" role="group" aria-label={t('departures.strip')} onPointerLeave={() => setTip(null)}>
      <div className="departure-strip-hours" aria-hidden="true">
        <span />
        {[0, 6, 12, 18].map((h) => (
          <span key={h} style={{ gridColumn: `${h + 2} / span 6` }}>
            {String(h).padStart(2, '0')}
          </span>
        ))}
      </div>
      {days.map((day) => {
        return (
          <div key={day.key} className="departure-strip-day">
            <span className="departure-strip-label">{formatWeekdayDay(day.first)}</span>
            {[...day.hours].map(([h, d]) => {
              const chosen = hourOf(d.depart) === shown
              const rest = [
                d.covered || d.closed ? arrivalText(d) : t('departures.notCovered'),
                leaves(d),
                ...notes(d),
                ...reasons(d),
                chosen ? t('departures.chosen') : null,
              ]
                .filter(Boolean)
                .join(', ')
              const label = t('departures.cell', {
                when: formatWeekdayTime(d.depart),
                level: d.level === null ? '–' : `${t('rating.level', { level: d.level })} ${t(`rating.label.${d.level}` as 'rating.label.1')}`,
                rest,
              })
              return (
                <button
                  key={d.depart}
                  type="button"
                  className="departure-cell"
                  style={{ gridColumn: h + 2 }}
                  data-level={d.level ?? undefined}
                  data-covered={d.covered ? undefined : 'false'}
                  data-out={filteredOut(d, filters) ? 'true' : undefined}
                  data-low={low(d) ? 'true' : undefined}
                  aria-pressed={chosen}
                  aria-label={label}
                  onClick={() => onChoose(d.depart)}
                  onPointerEnter={(e) => {
                    if (e.pointerType === 'mouse') show(d, e.currentTarget)
                  }}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) show(d, e.currentTarget)
                  }}
                  onBlur={() => hide(d)}
                />
              )
            })}
            {water ? (
              <span className="departure-water" aria-hidden="true">
                <WaterParts day={new Date(day.first)} parts={water} />
              </span>
            ) : null}
          </div>
        )
      })}
      {tip ? <DepartureTip d={tip.d} x={tip.x} y={tip.y} height={tip.height} out={filteredOut(tip.d, filters)} /> : null}
      <StripKey departures={departures} filters={filters} water={water} />
    </div>
  )
}

/**
 * What the colours and marks mean, only those the strip has (UX review: the grid had no key): the levels, the hours the
 * filters leave out, those the forecast does not reach, and a low Sail index (owner's decision 2026-12-20: a mark, the
 * colour staying the level). The cells say it all to screen readers.
 */
function StripKey({ departures, filters, water }: { departures: RouteDeparture[]; filters: AppliedFilters; water: WaterPart[] | null }) {
  const levels = [1, 2, 3, 4, 5].filter((level) => departures.some((d) => d.level === level))
  const cell = (props: Record<string, string>) => <span className="departure-key-cell" {...props} />
  return (
    <p className="departure-strip-key muted" aria-hidden="true">
      {levels.map((level) => (
        <span key={level}>
          {cell({ 'data-level': String(level) })} {t(`rating.label.${level}` as 'rating.label.1')}
        </span>
      ))}
      {departures.some(low) ? (
        <span>
          <span className="sailing-mark" /> {t('departures.keyLow')}
        </span>
      ) : null}
      {departures.some((d) => filteredOut(d, filters)) ? (
        <span>
          {cell({ 'data-level': String(levels[0] ?? 1), 'data-out': 'true' })} {t('departures.keyOut')}
        </span>
      ) : null}
      {departures.some((d) => !d.covered) ? (
        <span>
          {cell({ 'data-covered': 'false' })} {t('departures.keyBeyond')}
        </span>
      ) : null}
      {(['enough', 'tight', 'most'] as const).map((kind) =>
        water?.some((w) => w.kind === kind) ? (
          <span key={kind}>
            <span className="departure-key-water" data-kind={kind} /> {t(`water.key.${kind}`)}
          </span>
        ) : null,
      )}
    </p>
  )
}

/** From the card to its cell, as in `.departure-tip`. */
const TIP_GAP = 9

/** What is seen of the area an element scrolls in, in the window. */
function scrollArea(el: HTMLElement): { top: number; bottom: number } {
  let top = 0
  let bottom = window.innerHeight
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === 'visible') continue
    const box = p.getBoundingClientRect()
    top = Math.max(top, box.top)
    bottom = Math.min(bottom, box.bottom)
  }
  return { top, bottom }
}

/**
 * One hour of the strip (owner's wish 2026-12-19; set out anew 2026-12-31, it was a heap of lines alike): departure and arrival, then
 * the box's lines with their values (level, Sail index with the miles behind it, water, current), and under a hairline what else holds
 * it back. Over the cell, kept inside the strip. The cell's label says the same to screen readers. Over the box above too (owner's wish
 * 2026-12-31). Under the cell (`height`) where the panel's scroll area would cut it off above. `water` and `current` where the box has a line for them, there also when they are good; else only what is wrong.
 */
export function DepartureTip({ d, x, y, height, out, water = false, current = false }: { d: RouteDeparture; x: number; y: number; height: number; out: boolean; water?: boolean; current?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const strip = el?.offsetParent as HTMLElement | null
    if (!el || !strip) return
    const w = el.offsetWidth
    const left = Math.max(0, Math.min(x - w / 2, strip.clientWidth - w))
    el.style.left = `${left}px`
    // the pointer under its cell, also where the card is held inside the strip at an edge
    el.style.setProperty('--arrow-x', `${Math.max(10, Math.min(x - left, w - 10))}px`)
    const { top, bottom } = scrollArea(strip)
    const at = strip.getBoundingClientRect().top + y
    const needs = el.offsetHeight + TIP_GAP
    const below = at - needs < top && at + height + needs <= bottom
    el.style.top = `${below ? y + height : y}px`
    el.toggleAttribute('data-below', below)
  }, [x, y, height, d])
  const rows: Array<{ label: string; value: ReactNode }> = []
  if (d.level !== null)
    rows.push({
      label: t('departCard.level'),
      value: (
        <>
          <span className="rating-dot departure-tip-level" data-level={d.level} />
          {t(`rating.label.${d.level}` as 'rating.label.1')}
        </>
      ),
    })
  if (d.covered)
    rows.push({
      label: t('departCard.sail'),
      value: (
        <>
          {percent(d.sailIndex)}
          {/* why not all of the way sails (owner's decisions 2026-12-19/20) */}
          <span className="departure-tip-reasons">
            {reasons(d).map((text) => (
              <span key={text}>{text}</span>
            ))}
          </span>
        </>
      ),
    })
  if (d.mostWater !== null) rows.push({ label: t('departCard.water'), value: `${t('departCard.water.shallow')}, ${depthText(d.mostWater)}` })
  else if (d.water && (d.water !== 'enough' || water)) rows.push({ label: t('departCard.water'), value: t(`departCard.water.${d.water}`) })
  if (d.current && (!d.current.fair || current)) rows.push({ label: t('departCard.current'), value: d.current.fair ? t('departures.tipFair') : t('departures.tipLonger', { time: longerTime(d.current.longer) }) })
  const notes: string[] = []
  if (!d.covered) notes.push(t('departures.notCovered'))
  if (d.closed) notes.push(arrivalText(d))
  else if (d.wait >= 60) notes.push(t('closed.waits', { time: formatDuration(d.wait) }))
  const left = leaves(d)
  if (left) notes.push(left)
  if (d.dark === 'dark') notes.push(t('departures.afterDark'))
  else if (d.dark === 'sunrise') notes.push(t('departures.beforeSunrise'))
  else if (d.dark === 'sunset') notes.push(t('departures.afterSunset'))
  if (d.broken) notes.push(t('departures.broken'))
  return (
    <div ref={ref} className="departure-tip" aria-hidden="true">
      <strong className="departure-tip-when">
        {d.covered && !d.closed ? t('departures.tipWhen', { depart: formatWeekdayTime(d.depart), arrive: formatWeekdayTime(d.arrive) }) : formatWeekdayTime(d.depart)}
      </strong>
      {rows.length ? (
        <dl>
          {rows.map((r) => (
            <div key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {notes.length ? (
        <ul>
          {notes.map((text) => (
            <li key={text}>{text.charAt(0).toUpperCase() + text.slice(1)}</li>
          ))}
        </ul>
      ) : null}
      {out ? <p className="muted">{t('departures.tipFiltered')}</p> : null}
    </div>
  )
}
