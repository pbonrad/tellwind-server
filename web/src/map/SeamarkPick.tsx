import { Popup, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n/index.ts'
import { NavilyLink } from './NavilyLink.tsx'
import { seamarksAt, showSeamark, type SeamarkEntry } from './seamarks.ts'

/** How far from a seamark a click still counts, in pixels (twice that on touch screens). */
export const SEAMARK_REACH = 8
export const seamarkReach = () => (window.matchMedia?.('(pointer: coarse)').matches ? 2 : 1) * SEAMARK_REACH

/**
 * A click or tap on a seamark opens a pop-up with its details (0.22; see `seamarks.ts`). The pointer turns into a hand
 * over one, and the seamark is outlined (a ring, its line, its area tinted; also while its pop-up is open). What `skip` says (a route's level line) is left to the map; markers and pop-ups are not the map.
 * Like the bridges' pop-ups: × or Escape closes it, a click elsewhere too; no source note (owner's decision: the
 * map's attribution credits Seamap, the route's "On the way" tab says where it comes from and "not for navigation").
 */
export function SeamarkPick({ map, skip }: { map: MapLibreMap; skip?: (x: number, y: number) => boolean }) {
  const skipRef = useRef(skip)
  skipRef.current = skip
  const [opened, setOpened] = useState<{ at: [number, number]; entries: SeamarkEntry[] } | null>(null)
  const [node] = useState(() => document.createElement('div'))
  const popup = useRef<Popup | undefined>(undefined)
  // the seamark the pointer is on (what a click opens), else the one opened: outlined on the map
  const [hovered, setHovered] = useState<SeamarkEntry | null>(null)
  const shown = hovered ?? opened?.entries[0] ?? null
  const shownOsm = shown?.osm?.id ?? null
  const shownKey = shown?.key ?? null
  useEffect(() => {
    showSeamark(map, shownOsm, shownKey)
  }, [map, shownOsm, shownKey])
  useEffect(() => () => showSeamark(map, null), [map])

  useEffect(() => {
    let pointing = false
    const hits = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      if (target instanceof Element && target.closest('.maplibregl-marker, .maplibregl-popup')) return []
      if (skipRef.current?.(e.point.x, e.point.y)) return []
      return seamarksAt(map, e.point.x, e.point.y, seamarkReach())
    }
    const onClick = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      if (target instanceof Element && target.closest('.maplibregl-popup')) return
      const entries = hits(e)
      if (!entries.length) return setOpened(null)
      const p = e.lngLat.wrap()
      setOpened({ at: entries[0]!.position ?? [p.lng, p.lat], entries })
    }
    const onMove = (e: MapMouseEvent) => {
      const found = hits(e)
      const on = found.length > 0
      setHovered((h) => (h?.key === found[0]?.key ? h : (found[0] ?? null)))
      if (on === pointing) return
      pointing = on
      // only our own hand: the line's crosshair is the line's
      if (on) map.getCanvas().style.cursor = 'pointer'
      else if (map.getCanvas().style.cursor === 'pointer') map.getCanvas().style.cursor = ''
    }
    const onOut = () => setHovered(null)
    map.on('click', onClick)
    map.on('mousemove', onMove)
    map.on('mouseout', onOut)
    return () => {
      map.off('click', onClick)
      map.off('mousemove', onMove)
      map.off('mouseout', onOut)
      if (pointing && map.getCanvas().style.cursor === 'pointer') map.getCanvas().style.cursor = ''
    }
  }, [map])

  useEffect(() => {
    if (!opened) {
      popup.current?.remove()
      popup.current = undefined
      return
    }
    if (!popup.current) {
      popup.current = new Popup({ closeButton: true, closeOnClick: false, closeOnMove: false, focusAfterOpen: false, offset: 12, maxWidth: '300px', className: 'pick-popup way-popup seamark-popup' })
        .setDOMContent(node)
        .setLngLat(opened.at)
        .addTo(map)
      popup.current.getElement().querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', t('common.close'))
      popup.current.on('close', () => {
        popup.current = undefined
        setOpened(null)
      })
    } else popup.current.setLngLat(opened.at)
  }, [map, node, opened])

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
      setOpened(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [opened])

  return opened ? createPortal(<SeamarkDetails entries={opened.entries} at={opened.at} />, node) : null
}

/** `at`: where the pop-up is, [longitude, latitude]: the place of a harbour or anchorage mapped as an area. */
export function SeamarkDetails({ entries, at }: { entries: SeamarkEntry[]; at: [number, number] }) {
  return (
    <div className="way-details seamark-details" role="group" aria-label={t('seamark.popup')}>
      {entries.map((e) => (
        <section key={e.key} className="seamark-entry">
          <p className="way-name">
            <strong>{e.title}</strong>
          </p>
          {e.kind ? <p className="way-facts">{e.kind}</p> : null}
          {e.lines.map((line, i) => (
            <p key={i} className="muted way-facts">
              {line}
            </p>
          ))}
          {e.navily ? <NavilyLink longitude={(e.position ?? at)[0]} latitude={(e.position ?? at)[1]} /> : null}
        </section>
      ))}
    </div>
  )
}
