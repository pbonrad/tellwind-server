import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import type { RouteDeparture, RouteDepartures } from '../api/schema.gen.ts'
import { dayKey, formatDayParts, formatTime, formatWeekdayTime } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { LevelBadge, percent } from '../weather/WeatherOverview.tsx'
import { useRouteDepartures } from './queries.ts'

const HOUR = 3_600_000

/**
 * The suggestions' filters (owner's decisions 2026-12-19: they depend on the route, so the user chooses): arrive in
 * daylight (on by default) and depart in daylight (off: any hour counts). Remembered per route in this browser only.
 */
export interface DepartureFilters {
  arrive: boolean
  depart: boolean
}

const DEFAULT_FILTERS: DepartureFilters = { arrive: true, depart: false }
const filtersKey = (boatId: string, routeId: string) => `tellwind.departureFilters.${boatId}.${routeId}`

function storedFilters(boatId: string, routeId: string): DepartureFilters {
  try {
    const v = JSON.parse(localStorage.getItem(filtersKey(boatId, routeId)) ?? 'null') as Partial<DepartureFilters> | null
    return { arrive: typeof v?.arrive === 'boolean' ? v.arrive : DEFAULT_FILTERS.arrive, depart: typeof v?.depart === 'boolean' ? v.depart : DEFAULT_FILTERS.depart }
  } catch {
    return DEFAULT_FILTERS
  }
}

function storeFilters(boatId: string, routeId: string, f: DepartureFilters) {
  try {
    if (f.arrive === DEFAULT_FILTERS.arrive && f.depart === DEFAULT_FILTERS.depart) localStorage.removeItem(filtersKey(boatId, routeId))
    else localStorage.setItem(filtersKey(boatId, routeId), JSON.stringify(f))
  } catch {
    // private mode: the choice lasts for this page only
  }
}

/** A departure the filters leave out of the suggestions (dimmed in the strip; the forecast's own gaps are hatched). */
const filteredOut = (d: RouteDeparture, f: DepartureFilters) => (f.arrive && d.dark !== 'day') || (f.depart && d.departDark)

/** Distances under this are left out of the notes (a short stretch is no reason to leave later). */
const NOTE_MIN_M = 926

/**
 * The best departures (2026-12-19, owner's decisions): closed at first, a one-line button (owner's wish: it takes too
 * much room otherwise); opened, up to three suggested windows, best first, and a strip with every departure hour of
 * the forecast coloured by the passage's level, a row per day. Asked for only once opened. A tap on either sets the
 * departure. Easy and Light in an ideal sailing wind first, then sailable ones, then a poor sail (upwind or becalmed),
 * then Sustained and harder; then no broken sea, the fewest miles upwind or becalmed (the server ranks them,
 * the level is never changed). Two filters, "Depart in daylight" and "Arrive in daylight", leave the others out of the
 * suggestions. By the forecast: for planning, not for navigation.
 */
export function BestDepartures({
  boatId,
  routeId,
  reverse,
  speed,
  departAt,
  onChoose,
}: {
  boatId: string
  routeId: string
  reverse: boolean
  /** m/s */
  speed: number
  /** The departure shown (now, chosen or dragged to). */
  departAt: string
  onChoose: (iso: string) => void
}) {
  const [open, setOpen] = useState(false)
  // how they are ranked, behind an ⓘ (owner's wish: no paragraph of text in the way)
  const [explained, setExplained] = useState(false)
  const [filters, setFilters] = useState(() => storedFilters(boatId, routeId))
  const id = useId()
  const query = useRouteDepartures(boatId, routeId, { reverse, speed, daylight: filters.arrive, departDaylight: filters.depart }, open)
  const toggle = (key: keyof DepartureFilters) => {
    const next = { ...filters, [key]: !filters[key] }
    setFilters(next)
    storeFilters(boatId, routeId, next)
  }
  const data = query.data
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
            {t('departures.hint')}
          </p>
          {/* the filters as pills right under the title (owner's report: a checkbox on its own line looked lost) */}
          <div className="best-departures-filters" role="group" aria-label={t('departures.filters')}>
            {/* a tick while on, a plus while off, so a pill keeps its size (owner's wish) and the off one looks whole
                (owner's report 2026-12-19: an empty gap felt like something missing) */}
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
                {data.best.length ? <Suggestions data={data} departAt={departAt} onChoose={onChoose} /> : <p className="muted">{t('departures.noMatch')}</p>}
                <DepartureStrip departures={data.departures} filters={{ arrive: data.daylightOnly, depart: data.departDaylight }} departAt={departAt} onChoose={onChoose} />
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

/** How it sails (owner's decisions 2026-12-19: Ideal · Sailable · Poor; lighter or fresher is the level's to show). */
function sailingNote(d: RouteDeparture): string {
  if (d.sailing === 'ideal') return t('departures.ideal')
  if (d.sailing === 'poor') return t('departures.poorSail')
  return t('departures.sailable')
}

/** Why not all of the way is sailed: the miles upwind and with little wind, from `NOTE_MIN_M`. */
function reasons(d: RouteDeparture): string[] {
  if (!d.covered) return []
  return [
    ...(d.upwind >= NOTE_MIN_M ? [t('departures.upwind', { distance: formatDistance(d.upwind) })] : []),
    ...(d.lightWind >= NOTE_MIN_M ? [t('departures.lightWind', { distance: formatDistance(d.lightWind) })] : []),
  ]
}

/** How it sails and what makes it less than easy, in words: the wind, the light at the arrival, a broken sea, miles upwind or becalmed. */
function notes(d: RouteDeparture): string[] {
  const out: string[] = []
  out.push(sailingNote(d))
  // the share sailed in place of the miles upwind and becalmed (owner's decision 2026-12-19); the hover says why
  if (d.covered) out.push(t('departures.sails', { share: percent(d.sails) }))
  if (d.dark === 'dark') out.push(t('departures.afterDark'))
  else if (d.dark === 'sunset') out.push(t('departures.afterSunset'))
  if (d.broken) out.push(t('departures.broken'))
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
        const to = dayKey(w.to) === dayKey(w.from) ? formatTime(w.to) : formatWeekdayTime(w.to)
        const when = w.from === w.to ? formatWeekdayTime(w.from) : t('departures.window', { from: formatWeekdayTime(w.from), to })
        const rest = [t('departures.arrives', { when: formatWeekdayTime(best.arrive) }), ...notes(best)]
        return (
          <li key={w.best}>
            <button
              type="button"
              className="best-departure"
              aria-current={inside ? 'true' : undefined}
              onClick={() => onChoose(best.depart)}
            >
              {/* two lines, each kept to one (owner's report: rows that wrapped moved the layout up and down) */}
              <span className="best-departure-head">
                <span className="best-departure-when">{when}</span>
                <LevelBadge level={best.level} />
              </span>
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
  departAt,
  onChoose,
}: {
  departures: RouteDeparture[]
  /** Those the filters leave out are dimmed: never suggested, still a tap away. */
  filters: DepartureFilters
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
  const [tip, setTip] = useState<{ d: RouteDeparture; x: number; y: number } | null>(null)
  const show = (d: RouteDeparture, el: HTMLElement) => setTip({ d, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop })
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
        const [weekday, date] = formatDayParts(day.first)
        return (
          <div key={day.key} className="departure-strip-day">
            <span className="departure-strip-label" title={`${weekday} ${date}`}>
              {weekday}
            </span>
            {[...day.hours].map(([h, d]) => {
              const chosen = hourOf(d.depart) === shown
              const rest = [
                d.covered ? t('departures.arrives', { when: formatWeekdayTime(d.arrive) }) : t('departures.notCovered'),
                ...notes(d),
                ...reasons(d),
                ...(chosen ? [t('departures.chosen')] : []),
              ].join(', ')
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
                  data-sailing={d.covered && d.sailing !== 'ideal' ? d.sailing : undefined}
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
          </div>
        )
      })}
      {tip ? <DepartureTip d={tip.d} x={tip.x} y={tip.y} out={filteredOut(tip.d, filters)} /> : null}
      {/* what the marks mean (owner's wishes 2026-12-19: how each hour sails, the colour staying the level; only what holds it back marked) */}
      <p className="departure-strip-key muted" aria-hidden="true">
        <span>
          <span className="sailing-mark" data-sailing="sailable" /> {t('departures.sailable')}
        </span>
        <span>
          <span className="sailing-mark" data-sailing="poor" /> {t('departures.poorSail')}
        </span>
        <span>{t('departures.keyIdeal')}</span>
      </p>
    </div>
  )
}

/**
 * One hour of the strip in a few lines (owner's wish 2026-12-19): departure and arrival, the level, then how it sails
 * with the strip's mark and what else holds it back, each on its own line. Over the cell, kept inside the strip. The
 * cell's label says the same to screen readers.
 */
function DepartureTip({ d, x, y, out }: { d: RouteDeparture; x: number; y: number; out: boolean }) {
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
  }, [x, y, d])
  const lines: Array<{ text: string; mark?: 'sailable' | 'poor'; reason?: boolean }> = []
  if (!d.covered) lines.push({ text: t('departures.notCovered') })
  else {
    lines.push({ text: sailingNote(d), mark: d.sailing === 'ideal' ? undefined : d.sailing })
    // the share sailed, then why not all of it (owner's decision 2026-12-19)
    lines.push({ text: t('departures.sailsOfWay', { share: percent(d.sails) }) })
    for (const text of reasons(d)) lines.push({ text, reason: true })
  }
  if (d.dark === 'dark') lines.push({ text: t('departures.afterDark') })
  else if (d.dark === 'sunset') lines.push({ text: t('departures.afterSunset') })
  if (d.broken) lines.push({ text: t('departures.broken') })
  return (
    <div ref={ref} className="departure-tip" style={{ top: y }} aria-hidden="true">
      <strong className="departure-tip-when">
        {d.covered ? t('departures.tipWhen', { depart: formatWeekdayTime(d.depart), arrive: formatWeekdayTime(d.arrive) }) : formatWeekdayTime(d.depart)}
      </strong>
      <LevelBadge level={d.level} />
      <ul>
        {lines.map((l) => (
          <li key={l.text} className={l.reason ? 'departure-tip-reason muted' : undefined}>
            {l.mark ? <span className="sailing-mark" data-sailing={l.mark} /> : null}
            {l.text.charAt(0).toUpperCase() + l.text.slice(1)}
          </li>
        ))}
      </ul>
      {out ? <p className="muted">{t('departures.tipFiltered')}</p> : null}
    </div>
  )
}
