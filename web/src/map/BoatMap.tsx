import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type LngLatBoundsLike,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import type { LineString, Position } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { BASE_STYLES, MAP_COLORS, SEAMARK_ATTRIBUTION, SEAMARK_TILES, type Scheme } from './mapStyle.ts'
import { useColorScheme } from './useColorScheme.ts'

// The worker is bundled as a file of its own (/assets/…): served by this server like the app.
setWorkerUrl(workerUrl)

export interface BoatMapProps {
  /** The track to draw (GeoJSON, [lon, lat]). */
  track?: LineString | null
  /** Pins at the track's start and end (end only once the track has ended). */
  start?: Position | null
  end?: Position | null
  /** The boat: position and the direction it points (rad, heading or course). */
  boat?: { position: Position; direction: number | null } | null
  /** Changes when a different track is shown: the map fits it again. */
  fitKey?: string
  className?: string
}

interface LineFeature {
  type: 'Feature'
  properties: Record<string, never>
  geometry: { type: 'LineString'; coordinates: number[][] }
}

const EMPTY_LINE: LineFeature = {
  type: 'Feature',
  properties: {},
  geometry: { type: 'LineString', coordinates: [] },
}

const lineFeature = (track: LineString | null | undefined): LineFeature =>
  track && track.coordinates.length > 1
    ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track.coordinates } }
    : EMPTY_LINE

function boundsOf(points: number[][]): LngLatBoundsLike | undefined {
  if (!points.length) return undefined
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    if (x === undefined || y === undefined) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : undefined
}

/** Our layers on top of the base map (added again after every style change). */
function addOverlay(map: MapLibreMap, scheme: Scheme, track: LineFeature) {
  const colors = MAP_COLORS[scheme]
  if (!map.getSource('seamarks')) {
    map.addSource('seamarks', { type: 'raster', tiles: [SEAMARK_TILES], tileSize: 256, maxzoom: 18, attribution: SEAMARK_ATTRIBUTION })
    map.addLayer({ id: 'seamarks', type: 'raster', source: 'seamarks', minzoom: 9, paint: { 'raster-opacity': 0.9 } })
  }
  if (!map.getSource('track')) {
    map.addSource('track', { type: 'geojson', data: track })
    map.addLayer({
      id: 'track-casing',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.casing, 'line-width': 7, 'line-opacity': 0.85 },
    })
    map.addLayer({
      id: 'track-line',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 3.5 },
    })
  }
}

function pinElement(kind: 'start' | 'end', scheme: Scheme): HTMLElement {
  const el = document.createElement('div')
  el.className = `map-pin map-pin-${kind}`
  el.style.setProperty('--pin', MAP_COLORS[scheme][kind])
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', kind === 'start' ? t('map.start') : t('map.end'))
  return el
}

function boatElement(scheme: Scheme): HTMLElement {
  const el = document.createElement('div')
  el.className = 'map-boat'
  el.style.setProperty('--boat', MAP_COLORS[scheme].boat)
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', t('map.boat'))
  el.innerHTML =
    '<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><path d="M16 3 L25 27 L16 22 L7 27 Z" /></svg>'
  return el
}

/**
 * Map with a track, start/end pins and the boat. Fits the track (and boat) when it first has data
 * and when `fitKey` changes; after the user pans or zooms it stays put until "Show all" is pressed.
 * Without network (at sea) the base map may be missing: the track and boat are still drawn.
 */
export function BoatMap({ track, start, end, boat, fitKey, className }: BoatMapProps) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const markers = useRef<{ start?: Marker; end?: Marker; boat?: Marker }>({})
  const userMoved = useRef(false)
  const fitted = useRef<string | undefined>(undefined)
  const scheme = useColorScheme()
  const schemeRef = useRef(scheme)
  const trackRef = useRef(lineFeature(track))
  trackRef.current = lineFeature(track)
  const [ready, setReady] = useState(false)

  // create once
  useEffect(() => {
    if (!container.current) return
    const map = new MapLibreMap({
      container: container.current,
      style: BASE_STYLES[schemeRef.current],
      center: [10.15, 54.35],
      zoom: 9,
      attributionControl: { compact: true },
      cooperativeGestures: false,
      dragRotate: false,
      pitchWithRotate: false,
    })
    map.touchZoomRotate.disableRotation()
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(new ScaleControl({ unit: 'nautical' }), 'bottom-left')
    map.on('style.load', () => {
      addOverlay(map, schemeRef.current, trackRef.current)
      setReady(true)
    })
    // attribution folded behind its (i) button, so it doesn't cover the map on phones
    map.once('load', () => {
      container.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
    })
    // tiles fail at sea without network: keep the map usable, don't flood the console
    map.on('error', () => {})
    const moved = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) userMoved.current = true
    }
    map.on('dragstart', moved)
    map.on('zoomstart', moved)
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = undefined
      markers.current = {}
    }
  }, [])

  // light/dark
  useEffect(() => {
    const map = mapRef.current
    if (!map || schemeRef.current === scheme) return
    schemeRef.current = scheme
    map.setStyle(BASE_STYLES[scheme])
    for (const m of Object.values(markers.current)) m?.remove()
    markers.current = {}
  }, [scheme])

  // track line
  useEffect(() => {
    const source = mapRef.current?.getSource('track') as GeoJSONSource | undefined
    source?.setData(lineFeature(track))
  }, [track, ready])

  // pins and boat
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const place = (key: 'start' | 'end' | 'boat', position: Position | null | undefined, make: () => HTMLElement, rotation = 0) => {
      const existing = markers.current[key]
      if (!position) {
        existing?.remove()
        delete markers.current[key]
        return
      }
      const lngLat: [number, number] = [position.longitude, position.latitude]
      if (existing) {
        existing.setLngLat(lngLat).setRotation(rotation)
      } else {
        markers.current[key] = new Marker({
          element: make(),
          rotation,
          rotationAlignment: 'map',
          anchor: key === 'boat' ? 'center' : 'bottom',
        })
          .setLngLat(lngLat)
          .addTo(map)
      }
    }
    place('start', start, () => pinElement('start', schemeRef.current))
    place('end', end, () => pinElement('end', schemeRef.current))
    const direction = boat?.direction
    place('boat', boat?.position, () => boatElement(schemeRef.current), direction == null ? 0 : (direction * 180) / Math.PI)
    markers.current.boat?.getElement().classList.toggle('no-direction', direction == null)
  }, [start, end, boat, ready, scheme])

  // fit to the data
  const fit = (animate: boolean) => {
    const map = mapRef.current
    if (!map) return
    const points = [...(track?.coordinates ?? [])]
    if (boat) points.push([boat.position.longitude, boat.position.latitude])
    const bounds = boundsOf(points)
    if (!bounds) return
    const padding = Math.min(60, Math.round(Math.min(map.getContainer().clientWidth, map.getContainer().clientHeight) / 6))
    map.fitBounds(bounds, { padding, maxZoom: 14, animate, duration: animate ? 600 : 0 })
    userMoved.current = false
  }
  const hasData = !!(track?.coordinates.length || boat)
  useEffect(() => {
    const key = fitKey ?? 'default'
    if (!ready || !hasData) return
    if (fitted.current !== key) {
      fitted.current = key
      fit(false)
    } else if (!userMoved.current) {
      fit(true) // follow the boat while the user isn't looking around
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasData, fitKey, track, boat])

  return (
    <div className={`boat-map ${className ?? ''}`}>
      <div ref={container} className="boat-map-canvas" role="region" aria-label={t('map.label')} />
      {hasData ? (
        <button type="button" className="map-fit" onClick={() => fit(true)}>
          {t('map.showAll')}
        </button>
      ) : null}
    </div>
  )
}
