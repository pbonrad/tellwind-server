import { Popup, type GeoJSONSource, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Position } from '../api/schema.gen.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { SHIP_OLD_MS, type Ship } from '../onboard/signalk.ts'
import { distanceBetween } from './geometry.ts'

/** Ships lying still show from this zoom on: a full harbour would cover the map. Those at anchor always do. */
export const BERTH_ZOOM = 13
/** The line ahead of a ship: where it is in this time (s). */
const AHEAD_S = 6 * 60
const REACH = 10
const LAYERS = ['ships-berth', 'ships-sea']

type Feature = { type: 'Feature'; properties: Record<string, string | number | boolean>; geometry: { type: 'Point'; coordinates: number[] } | { type: 'LineString'; coordinates: number[][] } }

/** Each ship as a point, and with a course a line as far as it gets in six minutes. */
export function shipFeatures(ships: Ship[]): { type: 'FeatureCollection'; features: Feature[] } {
  const features: Feature[] = []
  for (const s of ships) {
    const { latitude, longitude } = s.position
    const old = s.age > SHIP_OLD_MS
    features.push({
      type: 'Feature',
      properties: { id: s.id, icon: s.direction === null ? 'ship-round' : 'ship', turn: ((s.direction ?? 0) * 180) / Math.PI, old, berth: s.lying === 'moored' || s.lying === 'still' },
      geometry: { type: 'Point', coordinates: [longitude, latitude] },
    })
    if (s.course === null || !s.speed) continue
    const d = (s.speed * AHEAD_S) / 111_120
    features.push({
      type: 'Feature',
      properties: { old },
      geometry: { type: 'LineString', coordinates: [[longitude, latitude], [longitude + (d * Math.sin(s.course)) / Math.cos((latitude * Math.PI) / 180), latitude + d * Math.cos(s.course)]] },
    })
  }
  return { type: 'FeatureCollection', features }
}

/** A grey triangle, never taken for the own boat or a buoy; a circle where nobody knows where the bow points. */
function picture(round: boolean): ImageData | null {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const c = canvas.getContext('2d')
  if (!c) return null
  c.beginPath()
  if (round) c.arc(24, 24, 11, 0, 2 * Math.PI)
  else {
    c.moveTo(24, 4)
    c.lineTo(36, 40)
    c.lineTo(12, 40)
    c.closePath()
  }
  c.fillStyle = '#94a3b8'
  c.strokeStyle = '#1e293b'
  c.lineWidth = 3
  c.lineJoin = 'round'
  c.fill()
  c.stroke()
  return c.getImageData(0, 0, size, size)
}

function addLayers(map: MapLibreMap, data: ReturnType<typeof shipFeatures>) {
  for (const [name, round] of [['ship', false], ['ship-round', true]] as const) {
    const image = map.hasImage(name) ? null : picture(round)
    if (image) map.addImage(name, image, { pixelRatio: 2 })
  }
  map.addSource('ships', { type: 'geojson', data })
  const faded = ['case', ['get', 'old'], 0.45, 1] as ['case', ['get', string], number, number]
  map.addLayer({ id: 'ships-ahead', type: 'line', source: 'ships', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#334155', 'line-width': 1.5, 'line-opacity': faded } })
  for (const berth of [true, false]) {
    map.addLayer({
      id: berth ? 'ships-berth' : 'ships-sea',
      type: 'symbol',
      source: 'ships',
      ...(berth ? { minzoom: BERTH_ZOOM } : {}),
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'berth'], berth]],
      layout: { 'icon-image': ['get', 'icon'], 'icon-rotate': ['get', 'turn'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-opacity': faded },
    })
  }
}

/** The ship under a click or the pointer: the nearest within a few pixels. */
export function shipAt(map: MapLibreMap, x: number, y: number): string | null {
  const layers = LAYERS.filter((l) => map.getLayer(l))
  if (!layers.length) return null
  const reach = (window.matchMedia?.('(pointer: coarse)').matches ? 2 : 1) * REACH
  let best: { id: string; d: number } | null = null
  for (const f of map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers })) {
    if (f.geometry.type !== 'Point') continue
    const p = map.project(f.geometry.coordinates as [number, number])
    const d = Math.hypot(p.x - x, p.y - y)
    if (!best || d < best.d) best = { id: String(f.properties.id), d }
  }
  return best?.id ?? null
}

/**
 * The ships around the boat from its own AIS receiver (live on board, 2027-01-02): owner and crew on board only, never on
 * share pages, never sent to the server. For seeing who is around: no collision alarm, and each says how old its position is.
 */
export function Ships({ map, ships, from }: { map: MapLibreMap; ships: Ship[]; /** The own boat, for the distance. */ from: Position | null }) {
  const data = useRef(shipFeatures(ships))
  const [opened, setOpened] = useState<string | null>(null)
  const [node] = useState(() => document.createElement('div'))
  const popup = useRef<Popup | undefined>(undefined)
  const ship = opened ? ships.find((s) => s.id === opened) : undefined

  useEffect(() => {
    data.current = shipFeatures(ships)
    ;(map.getSource('ships') as GeoJSONSource | undefined)?.setData(data.current)
  }, [map, ships])

  useEffect(() => {
    // another map style drops all layers; the track's are back first
    const add = () => {
      if (map.getSource('track') && !map.getSource('ships')) addLayers(map, data.current)
    }
    add()
    map.on('style.load', add)
    return () => {
      map.off('style.load', add)
      for (const l of [...LAYERS, 'ships-ahead']) if (map.getLayer(l)) map.removeLayer(l)
      if (map.getSource('ships')) map.removeSource('ships')
    }
  }, [map])

  useEffect(() => {
    let pointing = false
    const at = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      return target instanceof Element && target.closest('.maplibregl-marker, .maplibregl-popup') ? null : shipAt(map, e.point.x, e.point.y)
    }
    const onClick = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      if (target instanceof Element && target.closest('.maplibregl-popup')) return
      setOpened(at(e))
    }
    const onMove = (e: MapMouseEvent) => {
      const on = at(e) !== null
      if (on) map.getCanvas().style.cursor = 'pointer'
      else if (pointing && map.getCanvas().style.cursor === 'pointer') map.getCanvas().style.cursor = ''
      pointing = on
    }
    map.on('click', onClick)
    map.on('mousemove', onMove)
    return () => {
      map.off('click', onClick)
      map.off('mousemove', onMove)
      if (pointing && map.getCanvas().style.cursor === 'pointer') map.getCanvas().style.cursor = ''
    }
  }, [map])

  const lng = ship?.position.longitude
  const lat = ship?.position.latitude
  useEffect(() => {
    if (lng === undefined || lat === undefined) {
      popup.current?.remove()
      popup.current = undefined
      setOpened(null)
      return
    }
    if (popup.current) return void popup.current.setLngLat([lng, lat])
    popup.current = new Popup({ closeButton: true, closeOnClick: false, closeOnMove: false, focusAfterOpen: false, offset: 14, maxWidth: '280px', className: 'pick-popup way-popup' })
      .setDOMContent(node)
      .setLngLat([lng, lat])
      .addTo(map)
    popup.current.getElement().querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', t('common.close'))
    popup.current.on('close', () => {
      popup.current = undefined
      setOpened(null)
    })
  }, [map, node, lng, lat])
  useEffect(
    () => () => {
      const p = popup.current
      popup.current = undefined
      p?.remove()
    },
    [],
  )
  // Escape closes it, before the full-screen map hears it
  useEffect(() => {
    if (!opened) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpened(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [opened])

  return ship ? createPortal(<ShipDetails ship={ship} from={from} />, node) : null
}

export function ShipDetails({ ship, from }: { ship: Ship; from: Position | null }) {
  const seconds = Math.round(ship.age / 1000)
  const where = from ? t('ships.away', { distance: format('distance', distanceBetween(from.latitude, from.longitude, ship.position.latitude, ship.position.longitude)) }) : null
  const moves = ship.lying
    ? t(`ships.${ship.lying}`)
    : [ship.speed === null ? null : format('speed', ship.speed), ship.course === null ? null : t('ships.course', { course: format('bearing', ship.course) })].filter(Boolean).join(' · ')
  return (
    <div className="way-details" role="group" aria-label={t('ships.details')}>
      <p>
        <strong>{ship.name ?? t('ships.unnamed')}</strong>
      </p>
      <p className="muted">{[ship.type, where].filter(Boolean).join(' · ')}</p>
      <p>{moves}</p>
      <p className="muted">{t('ships.age', { age: seconds < 60 ? t('ships.seconds', { n: seconds }) : t('ships.minutes', { n: Math.round(seconds / 60) }) })}</p>
    </div>
  )
}
