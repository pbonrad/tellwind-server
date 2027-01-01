import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Marker, type Map as MapLibreMap } from 'maplibre-gl'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { api } from '../api/client.ts'
import type { CurrentDay, CurrentPlace, Position } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { compass } from '../format/compass.ts'
import { formatClock, formatWeekdayTime } from '../format/time.ts'
import { format, toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { useNowMinute } from '../planned/now.ts'
import type { Rect } from './badgePlacement.ts'
import { alongDay, apartAt, arrowsThatFit, directionOf, flowAt, SLACK, speedOf, tideAt, tideOnly, type Steps } from './currentArrows.ts'
import { keepAsking } from './keepAsking.ts'
import { DayChart, LEFT, PanelDays, PanelFrame, RIGHT, TOP, useClosing, xOf } from './MapPanel.tsx'
import { DOCK_BELOW_PX } from './PointWeather.tsx'
import type { TideGaugesOptions } from './TideGauges.tsx'
import { daysLater, midnight } from './tideCurve.ts'

/** From this zoom on (the server's too). */
export const ARROWS_MIN_ZOOM = 8
/** The server's squares, and the largest area it takes up to zoom 9.5; half of it a zoom further in and so on, to a 16th. */
const SQUARE = { lon: 0.2, lat: 0.1 }
const MOST = { lon: 6, lat: 4 }
const MOST_SCALE = 16

type Area = { west: number; south: number; east: number; north: number; zoom: number }

/** What is seen, in whole squares or parts of them: moving the map a little asks for nothing. */
export function areaOf(map: Pick<MapLibreMap, 'getZoom' | 'getBounds'>): Area | null {
  if (map.getZoom() < ARROWS_MIN_ZOOM) return null
  const zoom = Math.max(9, Math.round(map.getZoom()))
  const scale = Math.min(MOST_SCALE, 2 ** (zoom - 9))
  const b = map.getBounds()
  const side = (low: number, high: number, step: number, most: number, limit: number): [number, number] => {
    const [from, to] = [Math.floor(low / step + 1e-9), Math.ceil(high / step - 1e-9)]
    const over = Math.max(0, to - from - Math.round(most / step))
    const digits = (n: number) => Math.round(n * step * 1e6) / 1e6
    return [Math.max(-limit, digits(from + Math.ceil(over / 2))), Math.min(limit, digits(to - Math.floor(over / 2)))]
  }
  const [west, east] = side(b.getWest(), b.getEast(), (2 * SQUARE.lon) / scale, MOST.lon / scale, 180)
  const [south, north] = side(b.getSouth(), b.getNorth(), (2 * SQUARE.lat) / scale, MOST.lat / scale, 85)
  return east > west && north > south ? { west, south, east, north, zoom } : null
}

/** The model's shore is not the map's: this far around an arrow (m) there is no land, but never further than its own body (px). */
const CLEAR_M = 100
const BODY_PX = 12

/**
 * Whether an arrow there stands on water as the map draws it, body and all. Sea chart: no land of its own there; the others: water
 * is the topmost fill (satellite: `SATELLITE_WATER`, not seen), and bare ground has none at all. So none on those until the
 * water is drawn: asked again once it is (`idle`).
 */
export function onWater(map: Pick<MapLibreMap, 'queryRenderedFeatures' | 'getZoom' | 'getSource' | 'unproject'>, p: { x: number; y: number }): boolean {
  const wet = (x: number, y: number) => {
    const fills = map.queryRenderedFeatures([x, y]).filter((f) => f.layer.type === 'fill')
    if (fills.some((f) => f.source === 'seamap' && f.sourceLayer === 'land')) return false
    return !map.getSource('openmaptiles') || fills.find((f) => f.source === 'openmaptiles')?.sourceLayer === 'water'
  }
  if (!wet(p.x, p.y)) return false
  const metresPerPx = (40_075_017 * Math.cos((map.unproject([p.x, p.y]).lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom())
  const r = Math.min(BODY_PX, CLEAR_M / metresPerPx)
  // closer than a pixel there is nothing to tell apart
  return r < 1 || [0, 1, 2, 3, 4, 5, 6, 7].every((k) => wet(p.x + r * Math.cos((k * Math.PI) / 4), p.y + r * Math.sin((k * Math.PI) / 4)))
}

const ARROW = 'M0-19L11-5H5.5V19H-5.5V-5H-11Z'
let clips = 0

/** In the map's own colours, so the same in dark mode; paler by the tide alone (owner's decision 2026-12-30, dashed before). */
export function symbol(flow: [number, number] | null, strongest: number, tide: boolean): string {
  if (!flow) return ''
  const speed = speedOf(flow)
  if (speed < SLACK) return '<svg viewBox="-24 -24 48 48" aria-hidden="true"><rect x="-9" y="-3" width="18" height="6" rx="3" fill="#0b5cad" stroke="#fff" stroke-width="2"/></svg>'
  const id = `current-${clips++}`
  const direction = directionOf(flow)
  const share = strongest > 0 ? Math.min(1, speed / strongest) : 1
  return (
    `<svg viewBox="-24 -24 48 48" aria-hidden="true"><g transform="rotate(${Math.round((direction * 180) / Math.PI)})">` +
    `<path d="${ARROW}" fill="#fff" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><clipPath id="${id}"><path d="${ARROW}"/></clipPath>` +
    `<rect x="-12" y="${(19 - 38 * share).toFixed(1)}" width="24" height="40" fill="${tide ? '#8fc0f0' : '#257de0'}" clip-path="url(#${id})"/>` +
    `<path d="${ARROW}" fill="none" stroke="#0b5cad" stroke-width="2" stroke-linejoin="round"/></g></svg>`
  )
}

/** The speed beside the arrow, above the tip of one that points sideways. Placed by script: the page's policy takes no style in markup. */
function speedLabel(flow: [number, number]): HTMLElement {
  const el = document.createElement('span')
  const level = Math.abs(Math.sin(directionOf(flow)))
  el.textContent = format('speed', speedOf(flow))
  el.style.left = `${Math.round(39 + level * 8)}px`
  el.style.top = `${level > 0.8 ? 2 : 15}px`
  return el
}

const idOf = (p: { position: Position }) => `${p.position.latitude}/${p.position.longitude}`

/**
 * Arrows where the water runs (after Navionics, owner's decisions 2026-12-27): turned the way it flows and as full as the current is of
 * this tide's strongest, with its speed; a click opens the day. At a route's departure or the moment pointed at, else now; with
 * the wind on at the wind's hour. Owner and crew only.
 */
export function CurrentArrows({ map, boatId, at = null, onLine, relayout, aside, onOpen }: TideGaugesOptions & {
  map: MapLibreMap
  /** Whether a rect lies on one of the map's lines (route, track). */
  onLine: (r: Rect) => boolean
  /** Set to what looks again which arrows fit: called when something else on the map has moved. */
  relayout: RefObject<() => void>
  aside: string | null
  onOpen: (open: boolean) => void
}) {
  const [area, setArea] = useState<Area | null>(null)
  const [open, setOpen] = useState<{ place: CurrentPlace; docked: boolean } | null>(null)
  const markers = useRef(new Map<string, { marker: Marker; place: CurrentPlace }>())
  const now = useNowMinute()
  const moment = at ? Date.parse(at) : now.getTime()
  const day = midnight(moment)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const moved = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const next = areaOf(map)
        setArea((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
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
    queryKey: ['currents', boatId, day, area],
    queryFn: ({ signal }) => api('getCurrents', { params: { boatId }, query: { ...area!, from: new Date(day).toISOString(), to: new Date(midnight(day, 1)).toISOString() }, signal }),
    enabled: !!area,
    staleTime: 30 * 60_000,
    placeholderData: keepPreviousData,
    // the server is still fetching some
    refetchInterval: (query) => (query.state.data?.pending ? 15_000 : false),
    ...keepAsking,
  })
  const shown = area ? data : undefined

  const openId = open ? idOf(open.place) : null
  const layout = useRef(() => {})
  layout.current = () => {
    const container = map.getContainer()
    const origin = container.getBoundingClientRect()
    const others = [...container.querySelectorAll('.maplibregl-marker:not(.map-current):not(.covered), .maplibregl-marker:not(.covered) .map-topic-badge')].flatMap((el): Rect[] => {
      const r = el.getBoundingClientRect()
      return r.width ? [{ x0: r.left - origin.left, y0: r.top - origin.top, x1: r.right - origin.left, y1: r.bottom - origin.top }] : []
    })
    const here = [...markers.current].map(([id, { place }]) => {
      const { x, y } = map.project([place.position.longitude, place.position.latitude])
      return { id, x, y }
    })
    const fit = arrowsThatFit(here, { width: container.clientWidth, height: container.clientHeight }, apartAt(map.getZoom(), container.clientWidth < DOCK_BELOW_PX), others, onLine, openId, (p) => onWater(map, p))
    const left: HTMLElement[] = []
    for (const [id, { marker }] of markers.current) {
      const el = marker.getElement()
      el.hidden = !fit.has(id)
      if (!el.hidden) left.push(el)
    }
    // one stop for the keyboard, the arrow keys go on from there
    const stop = left.find((el) => el === document.activeElement) ?? left[0]
    for (const el of left) el.tabIndex = el === stop ? 0 : -1
  }

  // kept from one answer to the next, so that nothing flickers and the focus stays
  useEffect(() => {
    const known = markers.current
    const wanted = new Set(shown?.places.map(idOf))
    for (const [id, { marker }] of known) {
      if (wanted.has(id)) continue
      marker.remove()
      known.delete(id)
    }
    // in the server's order, the strongest first
    const before = new Map(known)
    known.clear()
    for (const place of shown?.places ?? []) {
      const id = idOf(place)
      let entry = before.get(id)
      if (!entry) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'map-current'
        el.hidden = true
        el.addEventListener('click', (e) => {
          e.stopPropagation()
          setOpen({ place: known.get(id)!.place, docked: map.getContainer().clientWidth < DOCK_BELOW_PX })
        })
        el.addEventListener('keydown', (e) => {
          const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
          if (!by) return
          e.preventDefault()
          e.stopPropagation()
          const all = [...known.values()].map((x) => x.marker.getElement()).filter((x) => !x.hidden)
          const next = all[(all.indexOf(el) + by + all.length) % all.length]!
          el.tabIndex = -1
          next.tabIndex = 0
          next.focus()
        })
        entry = { place, marker: new Marker({ element: el, anchor: 'center' }).setLngLat([place.position.longitude, place.position.latitude]).addTo(map) }
        // under everything else on the map
        map.getCanvas().after(el)
      }
      known.set(id, { ...entry, place })
    }
    layout.current()
  }, [map, shown])
  useEffect(() => {
    for (const { marker, place } of markers.current.values()) {
      const flow = shown ? flowAt(shown, place, moment) : null
      const el = marker.getElement()
      el.innerHTML = symbol(flow, (shown && tideAt(shown, place, moment)?.strongest) ?? 0, tideOnly(place, moment))
      if (flow && speedOf(flow) >= SLACK) el.append(speedLabel(flow))
      // nothing known then
      el.classList.toggle('empty', !flow)
      el.title = !flow || speedOf(flow) < SLACK ? t('current.markerSlack') : t('current.marker', { speed: format('speed', speedOf(flow)), direction: compass(directionOf(flow)) })
      el.setAttribute('aria-label', el.title)
    }
  }, [shown, moment])
  useEffect(() => layout.current(), [openId])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = () => {
      clearTimeout(timer)
      timer = setTimeout(() => layout.current(), 60)
    }
    relayout.current = soon
    const known = markers.current
    map.on('moveend', soon)
    // land and water are known only once their tiles are drawn
    map.on('idle', soon)
    return () => {
      clearTimeout(timer)
      relayout.current = () => {}
      map.off('moveend', soon)
      map.off('idle', soon)
      for (const { marker } of known.values()) marker.remove()
      known.clear()
    }
  }, [map, relayout])

  useClosing(map, !!open, () => setOpen(null), aside, onOpen)
  const moved = useRef(() => {})
  if (!open) return null
  const { place } = open
  return (
    <PanelFrame key={openId} map={map} spot={() => map.project([place.position.longitude, place.position.latitude])} moved={moved} docked={open.docked} onClose={() => setOpen(null)}>
      <CurrentPanel key={at} boatId={boatId} position={place.position} at={moment} isNow={!at || Math.abs(moment - now.getTime()) < 10 * 60_000} onClose={() => setOpen(null)} />
    </PanelFrame>
  )
}

/** One arrow: the current at the moment shown or pointed at, and its day. */
export function CurrentPanel({ boatId, position, at, isNow, onClose }: { boatId: string; position: Position; at: number; isNow: boolean; onClose: () => void }) {
  const [day, setDay] = useState(0)
  const [pointed, setPointed] = useState<number | null>(null)
  const from = midnight(at, day)
  const to = midnight(at, day + 1)
  const query = useQuery({
    queryKey: ['current-day', boatId, position.latitude, position.longitude, from],
    queryFn: ({ signal }) =>
      api('getCurrentAt', { params: { boatId }, query: { lat: position.latitude, lon: position.longitude, from: new Date(from).toISOString(), to: new Date(to).toISOString() }, signal }),
    staleTime: 30 * 60_000,
    retry: false,
  })
  const data = query.data
  const moment = pointed ?? daysLater(at, day)
  const flow = data ? flowAt(data, data.place, moment) : null
  const tide = data && flow ? tideAt(data, data.place, moment) : null
  const slack = flow && speedOf(flow) < SLACK
  const alone = !!data && !!flow && tideOnly(data.place, moment)
  const when = isNow && !day && pointed === null ? t('gauge.now') : formatWeekdayTime(new Date(moment))
  const speed = !flow ? '–' : slack ? t('current.slack') : format('speed', speedOf(flow))
  const to8 = flow && !slack ? t('current.to', { direction: compass(directionOf(flow)) }) : ''
  const known = data?.place.east.some((v) => v !== null)
  return (
    <section className="pick gauge" aria-label={t('current.title')}>
      <header className="pick-head">
        <div>
          <p className="gauge-name">{t('current.title')}</p>
          <p className="gauge-kind muted">{t(alone ? 'current.tideAt' : 'current.forecastAt', { when })}</p>
        </div>
        <button type="button" className="icon-button pick-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <p className="gauge-now">
        <strong>{speed}</strong> <span>{to8}</span>
      </p>
      {/* always two lines, empty or not: the chart under them stays where it is while pointing along the day */}
      <p className="gauge-tide">{tide && !slack ? t('current.strongest', { speed: format('speed', tide.strongest), time: formatClock(new Date(tide.at), new Date(moment)) }) : '\u00a0'}</p>
      <p className="gauge-tide">{tide && !slack && tide.turns !== null ? t('current.turns', { time: formatClock(new Date(tide.turns), new Date(moment)) }) : '\u00a0'}</p>
      <PanelDays
        from={from}
        onGo={(by) => {
          setPointed(null)
          setDay(day + by)
        }}
      />
      {data && known ? (
        <CurrentChart data={data} from={from} to={to} moment={moment} says={[speed, to8].filter(Boolean).join(' ')} onPoint={setPointed} />
      ) : (
        <div className="gauge-chart gauge-empty muted" role="status">
          {query.isError ? t('current.unavailable') : data ? t('current.none') : t('current.loading')}
          {query.isError ? (
            <button type="button" className="link-button" onClick={() => void query.refetch()}>
              {t('error.retry')}
            </button>
          ) : null}
        </div>
      )}
      <p className="gauge-note muted">
        {t(alone ? 'current.noteTide' : 'current.note')}{' '}
        <a href="https://github.com/marcelrv/signalk-router-data" target="_blank" rel="noopener noreferrer">
          {t('current.credit')}
        </a>
      </p>
    </section>
  )
}

const LOWEST = 118
const MIDDLE = (TOP + LOWEST) / 2

/** Above the line the way it runs strongest, below it the other way; dashed by the tide alone. */
function CurrentChart({ data, from, to, moment, says, onPoint }: { data: Steps & Pick<CurrentDay, 'place'>; from: number; to: number; moment: number; says: string; onPoint: (t: number | null) => void }) {
  const { main, values } = alongDay(data, data.place, from, to)
  const all = values.map((p) => ({ t: p.t, v: p.v === null ? null : toDisplay('speed', p.v) }))
  const most = Math.max(...all.map((p) => Math.abs(p.v ?? 0)))
  const top = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20].find((n) => n >= most) ?? Math.ceil(most / 10) * 10
  const x = xOf(from, to)
  const y = (v: number) => MIDDLE - (v / top) * (MIDDLE - TOP)
  // pieces of one kind without gaps; the next one begins where the last ended
  const pieces: { tide: boolean; points: { t: number; v: number }[] }[] = []
  all.forEach(({ t: at, v }, i) => {
    if (v === null) return
    const tide = tideOnly(data.place, at)
    const before = i > 0 ? all[i - 1]!.v : null
    if (before === null || pieces.at(-1)!.tide !== tide) pieces.push({ tide, points: before === null ? [] : [{ t: all[i - 1]!.t, v: before }] })
    pieces.at(-1)!.points.push({ t: at, v })
  })
  const turns = all.flatMap(({ t: at, v }, i) => {
    const before = all[i - 1]
    if (v === null || before?.v == null || before.v * v >= 0) return []
    const time = before.t + ((at - before.t) * before.v) / (before.v - v)
    return [{ time, rising: v > 0 }]
  })
  const flow = flowAt(data, data.place, moment)
  const here = flow && toDisplay('speed', speedOf(flow)) * (Math.cos(directionOf(flow) - main) < 0 ? -1 : 1)
  const unit = unitOf('speed')
  return (
    <DayChart from={from} to={to} moment={moment} says={says} onPoint={onPoint} bottom={LOWEST + 16}>
      {[top, 0, -top].map((v) => (
        <g key={v}>
          <line className="gauge-grid" x1={LEFT} x2={RIGHT} y1={y(v)} y2={y(v)} />
          <text x={LEFT - 6} y={y(v) + 4} textAnchor="end">
            {Math.abs(v)}
          </text>
        </g>
      ))}
      <text x={LEFT} y={TOP - 5}>{`${unit} ${t('current.to', { direction: compass(main) })}`}</text>
      <text x={LEFT} y={LOWEST + 13}>{`${unit} ${t('current.to', { direction: compass(main + Math.PI) })}`}</text>
      {pieces.map(({ tide, points }) => {
        const line = points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')
        return (
          <g key={points[0]!.t}>
            <polygon className="gauge-area" points={`${x(points[0]!.t)},${MIDDLE} ${line} ${x(points.at(-1)!.t)},${MIDDLE}`} />
            <polyline className={tide ? 'gauge-line gauge-tide-only' : 'gauge-line'} points={line} />
          </g>
        )
      })}
      {here === null ? null : (
        <>
          <line className="gauge-moment" x1={x(moment)} x2={x(moment)} y1={TOP} y2={LOWEST} />
          <circle className="gauge-dot" cx={x(moment)} cy={y(here)} r={4} />
        </>
      )}
      {turns
        .filter(({ time }) => here === null || Math.abs(x(time) - x(moment)) > 24)
        .map(({ time, rising }) => (
          <text key={time} className="gauge-turn" x={Math.min(RIGHT - 15, Math.max(LEFT + 15, x(time)))} y={MIDDLE + (rising ? 14 : -6)} textAnchor="middle">
            {formatClock(new Date(time), new Date(time))}
          </text>
        ))}
    </DayChart>
  )
}
