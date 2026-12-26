import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Marker, Popup, type Map as MapLibreMap, type MapMouseEvent, type Point } from 'maplibre-gl'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { api, isApiError } from '../api/client.ts'
import type { Position, TideCurve, TideGauge } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { TideCredit } from '../components/WeatherCredit.tsx'
import { formatClock, formatDay, formatTime, formatWeekdayTime } from '../format/time.ts'
import { formatDepth, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { useNowMinute } from '../planned/now.ts'
import type { Rect } from './badgePlacement.ts'
import { DOCK_BELOW_PX } from './PointWeather.tsx'
import { axisTicks, daysLater, heightAt, midnight, nextTurn, placeSymbols } from './tideCurve.ts'

/** From this zoom on; further out they would only cover the map. */
export const GAUGE_MIN_ZOOM = 8.5
/** The areas asked for lie on this grid (°), so that moving the map a little asks for nothing. */
const GRID = 0.5
/** What the server answers at most (°). */
const MOST = { lon: 6, lat: 4 }
const STEP = 600_000
/** Days that can be looked at, from today (the server's 3 back and 62 ahead). */
const FIRST_DAY = -2
const LAST_DAY = 60

export interface TideGaugesOptions {
  boatId: string
  /** The moment shown (a route's departure); none: now. */
  at?: string | null
}

type Box = { west: number; south: number; east: number; north: number }

function boxOf(map: MapLibreMap): Box | null {
  if (map.getZoom() < GAUGE_MIN_ZOOM) return null
  const b = map.getBounds()
  const c = map.getCenter()
  const side = (low: number, high: number, middle: number, most: number, limit: number): [number, number] => {
    const [from, to] = [Math.floor(low / GRID) * GRID, Math.ceil(high / GRID) * GRID]
    const start = to - from > most ? Math.floor((middle - most / 2) / GRID) * GRID : from
    return [Math.max(-limit, start), Math.min(limit, to - from > most ? start + most : to)]
  }
  const [west, east] = side(b.getWest(), b.getEast(), c.lng, MOST.lon, 180)
  const [south, north] = side(b.getSouth(), b.getNorth(), c.lat, MOST.lat, 85)
  return east > west && north > south ? { west, south, east, north } : null
}

/** A water column as full as the tide now, and an arrow for its way; on the map, so in the same colours in dark mode. */
const symbol = (g: TideGauge) => {
  const height = Math.max(1.5, 24 * g.level)
  const arrow = g.trend === 'rising' ? 'M21 26V12M17.5 15.5L21 12l3.5 3.5' : 'M21 12v14M17.5 22.5L21 26l3.5-3.5'
  return `<svg viewBox="0 0 30 38" aria-hidden="true"><rect x="2" y="2" width="26" height="34" rx="6" fill="#fff" stroke="#0b5cad" stroke-width="2"/><rect x="7" y="7" width="7" height="24" rx="2" fill="#dfe6ed"/><rect x="7" y="${31 - height}" width="7" height="${height}" rx="1.5" fill="#257de0"/><path d="${arrow}" fill="none" stroke="#13202c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}

const nameOf = (g: { name: string }) => g.name || t('gauge.kind')

/**
 * The tide gauges on the map (0.36.0, owner's decisions 2026-12-25, after Navionics): a small symbol where there is a tide, a click
 * opens the day's curve. At a route's departure, else now. Owner and crew only.
 */
export function TideGauges({ map, boatId, at = null, pins, relayout, aside, onOpen }: TideGaugesOptions & {
  map: MapLibreMap
  /** Pins and buttons the symbols keep clear of. */
  pins: Position[]
  /** Set to what places the symbols anew: called when the route's wind badges have moved. */
  relayout: RefObject<() => void>
  /** Something else on the map was opened: the panel closes. */
  aside: string | null
  onOpen: (open: boolean) => void
}) {
  // none until the map has moved to what it shows: else its first view, somewhere else, would be asked for
  const [box, setBox] = useState<Box | null>(null)
  const [open, setOpen] = useState<{ gauge: TideGauge; docked: boolean } | null>(null)
  const markers = useRef(new Map<string, { marker: Marker; gauge: TideGauge }>())
  const now = useNowMinute()
  const moment = new Date(Math.floor((at ? Date.parse(at) : now.getTime()) / STEP) * STEP).toISOString()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const moved = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const next = boxOf(map)
        setBox((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
      }, 300)
    }
    moved()
    map.on('moveend', moved)
    return () => {
      clearTimeout(timer)
      map.off('moveend', moved)
    }
  }, [map])

  const { data } = useQuery({
    queryKey: ['tide-gauges', boatId, moment, box],
    queryFn: ({ signal }) => api('getTideGauges', { params: { boatId }, query: { ...box!, at: moment }, signal }),
    enabled: !!box,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    // the map does without them meanwhile
    retry: (failures, err) => isApiError(err) && (err.status === 429 || err.status === 503) && failures < 3,
    retryDelay: 60_000,
  })
  const gauges = box ? data?.gauges : undefined

  const openId = open?.gauge.id ?? null
  const layout = useRef(() => {})
  /** The pop-up goes with its symbol. */
  const popupMoved = useRef(() => {})
  layout.current = () => {
    const px = (p: Position) => map.project([p.longitude, p.latitude])
    const places = placeSymbols([...markers.current.values()].map(({ gauge }) => ({ id: gauge.id, ...pixel(px(gauge.position)) })), pins.map(px), openId, badgeRects(map))
    for (const [id, { marker }] of markers.current) {
      const offset = places.get(id)
      marker.getElement().hidden = !offset
      if (offset) marker.setOffset(offset)
    }
    popupMoved.current()
  }
  /** Where a symbol stands now, beside a pin or at its place. */
  const spotOf = (gauge: TideGauge) => {
    const at = map.project([gauge.position.longitude, gauge.position.latitude])
    const offset = markers.current.get(gauge.id)?.marker.getOffset()
    return offset ? at.add(offset) : at
  }

  // kept from one answer to the next, so that the keyboard's focus stays
  useEffect(() => {
    const known = markers.current
    const wanted = new Set(gauges?.map((g) => g.id))
    for (const [id, { marker }] of known) {
      if (wanted.has(id)) continue
      marker.remove()
      known.delete(id)
    }
    for (const gauge of gauges ?? []) {
      let entry = known.get(gauge.id)
      if (!entry) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'map-gauge'
        el.addEventListener('click', (e) => {
          e.stopPropagation()
          setOpen({ gauge: known.get(gauge.id)!.gauge, docked: map.getContainer().clientWidth < DOCK_BELOW_PX })
        })
        entry = { gauge, marker: new Marker({ element: el, anchor: 'center' }).setLngLat([gauge.position.longitude, gauge.position.latitude]).addTo(map) }
        // under the other markers: the badge of the moment pointed at comes and goes over them
        map.getCanvas().after(el)
        known.set(gauge.id, entry)
      }
      entry.gauge = gauge
      const el = entry.marker.getElement()
      el.innerHTML = symbol(gauge)
      el.title = t(gauge.trend === 'rising' ? 'gauge.markerRising' : 'gauge.markerFalling', { name: nameOf(gauge) })
      el.setAttribute('aria-label', el.title)
    }
    layout.current()
  }, [map, gauges])
  useEffect(() => layout.current(), [pins, openId])
  useEffect(() => {
    relayout.current = () => layout.current()
    return () => {
      relayout.current = () => {}
    }
  }, [relayout])
  useEffect(() => {
    let frame = 0
    const zoomed = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => layout.current())
    }
    const known = markers.current
    map.on('zoom', zoomed)
    return () => {
      cancelAnimationFrame(frame)
      map.off('zoom', zoomed)
      for (const { marker } of known.values()) marker.remove()
      known.clear()
    }
  }, [map])

  // a click elsewhere on the map picks a point there, another pop-up opens: this one closes
  const isOpen = !!open
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  useEffect(() => {
    onOpenRef.current(isOpen)
    if (!isOpen) return
    const close = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      if (!(target instanceof Element && target.closest('.maplibregl-marker, .maplibregl-popup'))) setOpen(null)
    }
    map.on('click', close)
    return () => void map.off('click', close)
  }, [map, isOpen])
  useEffect(() => {
    if (aside) setOpen(null)
  }, [aside])

  if (!open) return null
  const panel = <GaugePanel key={`${open.gauge.id} ${at}`} boatId={boatId} gauge={open.gauge} at={at ? Date.parse(at) : now.getTime()} isNow={!at} onClose={() => setOpen(null)} />
  return (
    <GaugeFrame map={map} spot={() => spotOf(open.gauge)} moved={popupMoved} docked={open.docked} onClose={() => setOpen(null)}>
      {panel}
    </GaugeFrame>
  )
}

/** The route's wind badges as they stand (the map's pixels); none for those hidden. */
function badgeRects(map: MapLibreMap): Rect[] {
  const origin = map.getContainer().getBoundingClientRect()
  return [...map.getContainer().querySelectorAll('.map-topic-marker:not(.covered) .map-topic-badge')].flatMap((el) => {
    const r = el.getBoundingClientRect()
    return r.width ? [{ x0: r.left - origin.left, y0: r.top - origin.top, x1: r.right - origin.left, y1: r.bottom - origin.top }] : []
  })
}

const pixel = (p: { x: number; y: number }) => ({ x: p.x, y: p.y })

/** A pop-up at the gauge; on narrow maps a sheet along the bottom, as for the weather at a point. */
function GaugeFrame({ map, spot, moved, docked, onClose, children }: { map: MapLibreMap; spot: () => Point; moved: RefObject<() => void>; docked: boolean; onClose: () => void; children: ReactNode }) {
  const [node] = useState(() => document.createElement('div'))
  const sheet = useRef<HTMLDivElement>(null)
  const spotRef = useRef(spot)
  spotRef.current = spot
  useEffect(() => {
    if (docked) {
      // the symbol stays in sight above the sheet, where the map reaches that far
      const free = (sheet.current?.getBoundingClientRect().top ?? 0) - map.getContainer().getBoundingClientRect().top - 24
      const { y } = spotRef.current()
      if (y > free && free > 24) map.panBy([0, y - free], { duration: 300 })
      return
    }
    const at = () => map.unproject(spotRef.current())
    const popup = new Popup({ closeButton: false, closeOnClick: false, closeOnMove: false, focusAfterOpen: false, offset: 24, maxWidth: '350px', className: 'pick-popup gauge-popup' })
      .setDOMContent(node)
      .setLngLat(at())
      .addTo(map)
    // whenever the symbols are placed anew
    moved.current = () => void popup.setLngLat(at())
    return () => {
      moved.current = () => {}
      popup.remove()
    }
  }, [map, node, moved, docked])
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // before the full-screen map hears it
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('dialog'))) return
      e.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return docked ? (
    <div ref={sheet} className="pick-sheet gauge-sheet">
      {children}
    </div>
  ) : (
    createPortal(children, node)
  )
}

/** One gauge: the height at the moment shown or pointed at, and its day's curve. */
export function GaugePanel({ boatId, gauge, at, isNow, onClose }: { boatId: string; gauge: TideGauge; at: number; isNow: boolean; onClose: () => void }) {
  const [day, setDay] = useState(0)
  const [pointed, setPointed] = useState<number | null>(null)
  const from = midnight(at, day)
  const to = midnight(at, day + 1)
  const query = useQuery({
    queryKey: ['tide-curve', boatId, gauge.id, from],
    queryFn: ({ signal }) =>
      api('getTideCurve', {
        params: { boatId },
        query: { id: gauge.id, lat: gauge.position.latitude, lon: gauge.position.longitude, from: new Date(from).toISOString(), to: new Date(to).toISOString() },
        signal,
      }),
    staleTime: 30 * 60_000,
    retry: false,
  })
  const curve = query.data
  const moment = pointed ?? daysLater(at, day)
  const height = curve ? heightAt(curve, moment) : null
  const next = curve && nextTurn(curve, moment)
  const today = midnight(Date.now())
  const go = (by: number) => {
    setPointed(null)
    setDay(day + by)
  }
  const says = next ? t(next.kind === 'high' ? 'gauge.rising' : 'gauge.falling', { time: formatClock(next.ts, new Date(moment)) }) : ''
  return (
    <section className="pick gauge" aria-label={t('gauge.label', { name: nameOf(gauge) })}>
      <header className="pick-head">
        <div>
          <p className="gauge-name">{nameOf(gauge)}</p>
          <p className="gauge-kind muted">{t('gauge.kindAt', { when: isNow && !day && pointed === null ? t('gauge.now') : formatWeekdayTime(new Date(moment)) })}</p>
        </div>
        <button type="button" className="icon-button pick-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <p className="gauge-now">
        <strong>{height === null ? '–' : formatDepth(height)}</strong> <span>{says}</span>
      </p>
      <div className="gauge-days">
        <button type="button" className="icon-button" aria-label={t('gauge.dayBefore')} disabled={from <= midnight(today, FIRST_DAY)} onClick={() => go(-1)}>
          <Icon name="back" size={16} />
        </button>
        <span aria-live="polite">{formatDay(new Date(from))}</span>
        <button type="button" className="icon-button" aria-label={t('gauge.dayAfter')} disabled={from >= midnight(today, LAST_DAY)} onClick={() => go(1)}>
          <Icon name="chevron" size={16} />
        </button>
      </div>
      {curve ? (
        <TideChart curve={curve} from={from} to={to} moment={moment} onPoint={setPointed} says={says} />
      ) : (
        <div className="gauge-chart gauge-empty muted" role="status">
          {query.isError ? t('gauge.unavailable') : t('gauge.loading')}
          {query.isError ? (
            <button type="button" className="link-button" onClick={() => void query.refetch()}>
              {t('error.retry')}
            </button>
          ) : null}
        </div>
      )}
      <p className="gauge-note muted">
        {t(curve && !curve.wind ? 'gauge.noteTide' : 'gauge.note')} <TideCredit />
      </p>
    </section>
  )
}

const W = 318
const H = 140
const LEFT = 34
const RIGHT = 314
const TOP = 16
const BOTTOM = 118

function TideChart({ curve, from, to, moment, says, onPoint }: { curve: TideCurve; from: number; to: number; moment: number; says: string; onPoint: (t: number | null) => void }) {
  const clip = useId()
  const svg = useRef<SVGSVGElement>(null)
  const shown = curve.heights.map((v, i) => ({ t: Date.parse(curve.start) + i * curve.stepSeconds * 1000, v: toDisplay('depth', v) }))
  const values = shown.map((p) => p.v)
  const ticks = axisTicks(Math.min(...values), Math.max(...values))
  const [low, high] = [ticks[0]!, ticks.at(-1)!]
  const x = (at: number) => LEFT + ((at - from) / (to - from)) * (RIGHT - LEFT)
  const y = (v: number) => BOTTOM - ((v - low) / (high - low)) * (BOTTOM - TOP)
  const line = shown.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')
  const here = heightAt(curve, moment)
  const clamp = (at: number) => Math.min(to - 60_000, Math.max(from, at))
  const point = (e: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect()
    const px = ((e.clientX - box.left) / box.width) * W
    onPoint(clamp(from + ((px - LEFT) / (RIGHT - LEFT)) * (to - from)))
  }
  const onKey = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP, PageDown: -6 * STEP, PageUp: 6 * STEP }[e.key]
    const to2 = e.key === 'Home' ? from : e.key === 'End' ? to : by === undefined ? null : moment + by
    if (to2 === null) return
    e.preventDefault()
    e.stopPropagation()
    onPoint(clamp(to2))
  }
  const hour = (h: number) => new Date(from).setHours(h)
  return (
    <div
      className="gauge-chart"
      role="slider"
      tabIndex={0}
      aria-label={t('gauge.time')}
      aria-valuemin={0}
      aria-valuemax={Math.round((to - from) / 60_000)}
      aria-valuenow={Math.round((moment - from) / 60_000)}
      aria-valuetext={`${formatTime(new Date(moment))}: ${formatDepth(here)}${says ? `, ${says}` : ''}`}
      onKeyDown={onKey}
      onPointerDown={point}
      onPointerMove={point}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onPoint(null)}
    >
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        <clipPath id={clip}>
          <rect x={LEFT} y={0} width={RIGHT - LEFT} height={H} />
        </clipPath>
        {ticks.map((v) => (
          <g key={v}>
            <line className="gauge-grid" x1={LEFT} x2={RIGHT} y1={y(v)} y2={y(v)} />
            <text x={LEFT - 6} y={y(v) + 4} textAnchor="end">{`${v} ${unitOf('depth')}`}</text>
          </g>
        ))}
        {[0, 6, 12, 18, 24].map((h) => (
          <text key={h} x={x(h === 24 ? to : hour(h))} y={H - 5} textAnchor={h === 24 ? 'end' : 'middle'}>
            {String(h).padStart(2, '0')}
          </text>
        ))}
        <g clipPath={`url(#${clip})`}>
          <polygon className="gauge-area" points={`${x(shown[0]!.t)},${BOTTOM} ${line} ${x(shown.at(-1)!.t)},${BOTTOM}`} />
          <polyline className="gauge-line" points={line} />
        </g>
        {here === null ? null : (
          <>
            <line className="gauge-moment" x1={x(moment)} x2={x(moment)} y1={TOP - 8} y2={BOTTOM} />
            <circle className="gauge-dot" cx={x(moment)} cy={y(toDisplay('depth', here))} r={4} />
          </>
        )}
        {curve.turns
          .filter((turn) => Date.parse(turn.ts) < to)
          .map((turn) => (
            <text
              key={turn.ts}
              className="gauge-turn"
              x={Math.min(RIGHT - 15, Math.max(LEFT + 15, x(Date.parse(turn.ts))))}
              y={y(toDisplay('depth', turn.height)) + (turn.kind === 'high' ? -6 : 15)}
              textAnchor="middle"
            >
              {formatTime(turn.ts)}
            </text>
          ))}
      </svg>
    </div>
  )
}
