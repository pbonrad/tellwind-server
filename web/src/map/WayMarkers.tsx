import { Marker, Popup, type Map as MapLibreMap, type Offset } from 'maplibre-gl'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Position } from '../api/schema.gen.ts'
import { iconElement, type IconName } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'

/** A bridge, lock or end harbour on a planned route's map (0.22): `alert` = a fixed bridge too low (red), `open` = must open (amber). */
export interface WayMarker {
  id: string
  icon: IconName
  position: Position
  tone: 'alert' | 'open' | 'plain'
  /** What a screen reader and the tooltip say, e.g. "Kornwerderzand bridge: must open". */
  label: string
  /** false: no marker, only its pop-up when opened from the list (the harbours at the route's ends). */
  marker?: boolean
  /** The harbour at this end of the route, or at the destination (0.28): that pin opens its pop-up, above the pin. */
  pin?: 'start' | 'end' | 'destination'
}

/** A pop-up at a pin (anchored at its tip, 30 px tall) keeps clear of it; the others sit 12 px off their marker. */
const PIN_OFFSET: Offset = { top: [0, 4], 'top-left': [0, 4], 'top-right': [0, 4], bottom: [0, -32], 'bottom-left': [0, -32], 'bottom-right': [0, -32], left: [13, -15], right: [-13, -15], center: [0, 0] }

/** Clear of a point's dot, on the side the selected point's bin is not (px). */
const ASIDE: [number, number] = [-20, 20]

export interface WayMarkersOptions {
  items: WayMarker[]
  /** Smaller and fainter (the Weather tab, where its own markers matter more). */
  quiet?: boolean
  /** Beside the line rather than on it: a point being drawn may lie there. */
  aside?: boolean
  /** The item pointed at in the "On the way" list: raised and outlined. */
  highlighted?: string | null
  /** The item whose pop-up is open (a marker clicked, or a row of the list). */
  opened?: string | null
  onOpen: (id: string | null) => void
  /** The pop-up's content (React, rendered into MapLibre's pop-up). */
  details: (id: string) => ReactNode
}

/**
 * Bridges and locks on the route's line, each a small round button with its icon; a click opens a pop-up with the
 * details (owner's decision 2026-12-18). The map's click for the weather at a point skips markers and pop-ups.
 */
export function WayMarkers({ map, items, quiet = false, aside = false, highlighted = null, opened = null, onOpen, details }: WayMarkersOptions & { map: MapLibreMap }) {
  const markers = useRef(new Map<string, Marker>())
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  const [node] = useState(() => document.createElement('div'))
  const popup = useRef<Popup | undefined>(undefined)

  // made anew when the items change (few: a route's bridges and locks)
  useEffect(() => {
    const made = new Map<string, Marker>()
    for (const item of items) {
      if (item.marker === false) continue
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'map-way-marker'
      el.dataset.kind = item.icon
      el.dataset.tone = item.tone
      el.setAttribute('aria-label', item.label)
      el.title = item.label
      el.append(iconElement(item.icon, 14))
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        onOpenRef.current(item.id)
      })
      made.set(item.id, new Marker({ element: el, anchor: 'center', ...(aside ? { offset: ASIDE } : {}) }).setLngLat([item.position.longitude, item.position.latitude]).addTo(map))
    }
    markers.current = made
    return () => {
      for (const m of made.values()) m.remove()
    }
  }, [map, items, aside])

  useEffect(() => {
    for (const [id, m] of markers.current) {
      const el = m.getElement()
      el.classList.toggle('quiet', quiet)
      el.classList.toggle('highlighted', id === highlighted || id === opened)
    }
  }, [items, quiet, highlighted, opened])

  // the pop-up of the opened item; the map moves to it when it is off the screen (opened from the list)
  const item = items.find((i) => i.id === opened)
  useEffect(() => {
    if (!item) {
      popup.current?.remove()
      popup.current = undefined
      return
    }
    const at: [number, number] = [item.position.longitude, item.position.latitude]
    if (!map.getBounds().contains(at)) map.easeTo({ center: at, duration: 400 })
    if (!popup.current) {
      popup.current = new Popup({ closeButton: true, closeOnClick: true, closeOnMove: false, focusAfterOpen: false, offset: 12, maxWidth: '300px', className: 'pick-popup way-popup' })
        .setDOMContent(node)
        .setLngLat(at)
        .addTo(map)
      popup.current.getElement().querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', t('common.close'))
      popup.current.on('close', () => {
        popup.current = undefined
        onOpenRef.current(null)
      })
    } else popup.current.setLngLat(at)
    popup.current.setOffset(item.pin ? PIN_OFFSET : 12)
  }, [map, node, item])

  useEffect(
    () => () => {
      const p = popup.current
      popup.current = undefined
      p?.remove()
    },
    [],
  )

  // Escape closes the pop-up (before the full-screen map hears it)
  useEffect(() => {
    if (!opened) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('dialog'))) return
      e.stopPropagation()
      onOpenRef.current(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [opened])

  return item ? createPortal(details(item.id), node) : null
}
