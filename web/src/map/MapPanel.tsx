import { Popup, type Map as MapLibreMap, type MapMouseEvent, type Point } from 'maplibre-gl'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../components/Icon.tsx'
import { formatDay, formatTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { midnight } from './tideCurve.ts'

/** What the panels of a tide gauge and of a current arrow share: the frame on the map, stepping through the days, a day's chart. */

/** Days that can be looked at, from today (the server's 3 back and 62 ahead). */
const FIRST_DAY = -2
const LAST_DAY = 60
const STEP = 600_000

/** A pop-up at its symbol; on narrow maps a sheet along the bottom, as for the weather at a point. */
export function PanelFrame({ map, spot, moved, docked, onClose, children }: { map: MapLibreMap; spot: () => Point; moved: RefObject<() => void>; docked: boolean; onClose: () => void; children: ReactNode }) {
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

/** Closes the panel on a click elsewhere on the map (which picks a point there) and when something else (`aside`) opens. */
export function useClosing(map: MapLibreMap, isOpen: boolean, onClose: () => void, aside: string | null, onOpen: (open: boolean) => void): void {
  const calls = useRef({ onClose, onOpen })
  calls.current = { onClose, onOpen }
  useEffect(() => {
    calls.current.onOpen(isOpen)
    if (!isOpen) return
    const close = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      if (!(target instanceof Element && target.closest('.maplibregl-marker, .maplibregl-popup'))) calls.current.onClose()
    }
    map.on('click', close)
    return () => void map.off('click', close)
  }, [map, isOpen])
  useEffect(() => {
    if (aside) calls.current.onClose()
  }, [aside])
  // taken off the map while open (switched off, drawing begins): no panel is open any more
  useEffect(() => () => calls.current.onOpen(false), [])
}

/** The day shown, with the one before and after; `from`: its midnight. */
export function PanelDays({ from, onGo }: { from: number; onGo: (by: number) => void }) {
  const today = midnight(Date.now())
  return (
    <div className="gauge-days">
      <button type="button" className="icon-button" aria-label={t('gauge.dayBefore')} disabled={from <= midnight(today, FIRST_DAY)} onClick={() => onGo(-1)}>
        <Icon name="back" size={16} />
      </button>
      <span aria-live="polite">{formatDay(new Date(from))}</span>
      <button type="button" className="icon-button" aria-label={t('gauge.dayAfter')} disabled={from >= midnight(today, LAST_DAY)} onClick={() => onGo(1)}>
        <Icon name="chevron" size={16} />
      </button>
    </div>
  )
}

const W = 318
export const LEFT = 34
export const RIGHT = 314
export const TOP = 16
export const BOTTOM = 118

/** Where a time of the day lies on its chart. */
export const xOf = (from: number, to: number) => (at: number) => LEFT + ((at - from) / (to - from)) * (RIGHT - LEFT)

/** A day's chart: point at it, or step with the keys, to read another time. `says`: what it is then; `bottom`: where the hours begin. */
export function DayChart({ from, to, moment, says, onPoint, bottom = BOTTOM, children }: { from: number; to: number; moment: number; says: string; onPoint: (t: number | null) => void; bottom?: number; children: ReactNode }) {
  const svg = useRef<SVGSVGElement>(null)
  const H = bottom + 22
  const x = xOf(from, to)
  const clamp = (at: number) => Math.min(to - 60_000, Math.max(from, at))
  const point = (e: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect()
    const px = ((e.clientX - box.left) / box.width) * W
    onPoint(clamp(from + ((px - LEFT) / (RIGHT - LEFT)) * (to - from)))
  }
  const onKey = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP, PageDown: -6 * STEP, PageUp: 6 * STEP }[e.key]
    const next = e.key === 'Home' ? from : e.key === 'End' ? to : by === undefined ? null : moment + by
    if (next === null) return
    e.preventDefault()
    e.stopPropagation()
    onPoint(clamp(next))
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
      aria-valuetext={`${formatTime(new Date(moment))}: ${says}`}
      onKeyDown={onKey}
      onPointerDown={point}
      onPointerMove={point}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onPoint(null)}
    >
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        {[0, 6, 12, 18, 24].map((h) => (
          <text key={h} x={x(h === 24 ? to : hour(h))} y={H - 5} textAnchor={h === 24 ? 'end' : 'middle'}>
            {String(h).padStart(2, '0')}
          </text>
        ))}
        {children}
      </svg>
    </div>
  )
}
