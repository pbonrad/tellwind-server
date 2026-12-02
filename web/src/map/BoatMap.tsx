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
import { useEffect, useId, useRef, useState } from 'react'
import type { LineString, Position } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { t, type MessageKey } from '../i18n/index.ts'
import { setMapStyle, useMapStyle } from './mapPreference.ts'
import { BASE_STYLES, MAP_COLORS, MAP_STYLE_KEYS, SEAMARK_ATTRIBUTION, SEAMARK_TILES, showSeamarks, mapTone, type MapStyleKey, type Scheme } from './mapStyle.ts'
import { useColorScheme } from '../app/theme.ts'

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
  /** Map style until the user picks one (remembered per browser): nautical in the app, standard on share pages. */
  defaultStyle?: MapStyleKey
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
function addOverlay(map: MapLibreMap, scheme: Scheme, track: LineFeature, seamarks: boolean) {
  const colors = MAP_COLORS[scheme]
  if (seamarks && !map.getSource('seamarks')) {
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
 * How the map moves with new data:
 * - `fit`: shows the whole track and the boat (start; "Show all")
 * - `follow`: keeps the boat in the centre at the user's zoom ("Follow boat", or zooming)
 * - `free`: stays where the user dragged it
 */
export type FollowMode = 'fit' | 'follow' | 'free'
export type FollowEvent = 'drag' | 'zoom' | 'followButton' | 'showAll'

/** The next mode after something the user did. Zooming keeps following; only dragging stops it. */
export function nextFollowMode(mode: FollowMode, event: FollowEvent, hasBoat: boolean): FollowMode {
  switch (event) {
    case 'drag':
      return 'free'
    case 'zoom':
      return mode === 'free' || !hasBoat ? mode : 'follow'
    case 'followButton':
      return hasBoat ? 'follow' : mode
    case 'showAll':
      return 'fit'
  }
}

/**
 * Map with a track, start/end pins and the boat. It shows the whole track first; zooming keeps the
 * boat in the centre, dragging lets the user look around; "Follow boat" and "Show all" go back.
 * Without network (at sea) the base map may be missing: the track and boat are still drawn.
 */
export function BoatMap({ track, start, end, boat, fitKey, className, defaultStyle = 'nautical' }: BoatMapProps) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const markers = useRef<{ start?: Marker; end?: Marker; boat?: Marker }>({})
  const [mode, setModeState] = useState<FollowMode>('fit')
  const modeRef = useRef<FollowMode>('fit')
  const boatRef = useRef(boat)
  boatRef.current = boat
  const fitted = useRef<string | undefined>(undefined)
  const scheme = useColorScheme()
  const mapStyle = useMapStyle(defaultStyle)
  /** The base map shown, and how bright it is (colours of our overlay follow the map, not the theme). */
  const styleUrl = BASE_STYLES[mapStyle][scheme]
  const tone = mapTone(mapStyle, scheme)
  const shown = useRef({ url: styleUrl, tone, style: mapStyle })
  const trackRef = useRef(lineFeature(track))
  trackRef.current = lineFeature(track)
  const [ready, setReady] = useState(false)

  // create once
  useEffect(() => {
    if (!container.current) return
    const map = new MapLibreMap({
      container: container.current,
      style: shown.current.url,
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
      addOverlay(map, shown.current.tone, trackRef.current, showSeamarks(shown.current.style))
      setReady(true)
    })
    // attribution folded behind its (i) button, so it doesn't cover the map on phones
    map.once('load', () => {
      container.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
    })
    // tiles fail at sea without network: keep the map usable, don't flood the console
    map.on('error', () => {})
    // only the user's gestures change the mode (our own fitBounds/easeTo have no originalEvent)
    map.on('dragstart', (e) => {
      if (e.originalEvent) changeMode('drag')
    })
    map.on('zoomstart', (e) => {
      if (e.originalEvent) changeMode('zoom')
    })
    // double-click zooms around the click point: back to the boat afterwards
    map.on('zoomend', (e) => {
      const b = boatRef.current
      if (e.originalEvent && modeRef.current === 'follow' && b) {
        map.easeTo({ center: [b.position.longitude, b.position.latitude], duration: 300 })
      }
    })
    mapRef.current = map
    applyZoomAround(map, modeRef.current)
    return () => {
      map.remove()
      mapRef.current = undefined
      markers.current = {}
    }
  }, [])

  // light/dark, nautical/standard: a new base map, our layers are added again on style.load
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const before = shown.current
    shown.current = { url: styleUrl, tone, style: mapStyle }
    if (before.url === styleUrl && before.tone === tone && before.style === mapStyle) return // e.g. dark mode on the standard map
    map.setStyle(styleUrl)
    for (const m of Object.values(markers.current)) m?.remove()
    markers.current = {}
  }, [styleUrl, tone, mapStyle])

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
    place('start', start, () => pinElement('start', shown.current.tone))
    place('end', end, () => pinElement('end', shown.current.tone))
    const direction = boat?.direction
    place('boat', boat?.position, () => boatElement(shown.current.tone), direction == null ? 0 : (direction * 180) / Math.PI)
    markers.current.boat?.getElement().classList.toggle('no-direction', direction == null)
  }, [start, end, boat, ready, styleUrl, tone])

  /** While following, scroll and pinch zoom around the centre (the boat) instead of the pointer. */
  function applyZoomAround(map: MapLibreMap, m: FollowMode) {
    const around = m === 'free' ? undefined : 'center'
    map.scrollZoom.enable(around ? { around } : undefined)
    map.touchZoomRotate.enable(around ? { around } : undefined)
    map.touchZoomRotate.disableRotation()
  }

  function changeMode(event: FollowEvent) {
    const next = nextFollowMode(modeRef.current, event, !!boatRef.current)
    if (next === modeRef.current) return
    modeRef.current = next
    setModeState(next)
    if (mapRef.current) applyZoomAround(mapRef.current, next)
  }

  const center = (animate: boolean) => {
    const map = mapRef.current
    if (!map || !boat) return
    map.easeTo({ center: [boat.position.longitude, boat.position.latitude], duration: animate ? 600 : 0 })
  }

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
  }
  const hasData = !!(track?.coordinates.length || boat)
  useEffect(() => {
    const key = fitKey ?? 'default'
    if (!ready || !hasData) return
    const first = fitted.current === undefined
    fitted.current = key
    if (first) fit(false)
    else if (modeRef.current === 'fit') fit(true)
    else if (modeRef.current === 'follow') center(true)
    // free: stays where the user put it, also when a new track starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasData, fitKey, track, boat])

  return (
    <div className={`boat-map ${className ?? ''}`}>
      <div ref={container} className="boat-map-canvas" role="region" aria-label={t('map.label')} />
      {hasData ? (
        <div className="map-buttons">
          {boat ? (
            <button
              type="button"
              className="map-button"
              aria-pressed={mode === 'follow'}
              onClick={() => {
                changeMode('followButton')
                center(true)
              }}
            >
              <Icon name="target" size={16} />
              {t('map.follow')}
            </button>
          ) : null}
          <button
            type="button"
            className="map-button"
            aria-pressed={mode === 'fit'}
            onClick={() => {
              changeMode('showAll')
              fit(true)
            }}
          >
            <Icon name="expand" size={16} />
            {t('map.showAll')}
          </button>
        </div>
      ) : null}
      <StyleMenu style={mapStyle} />
    </div>
  )
}

const STYLE_LABEL: Record<MapStyleKey, { name: MessageKey; hint: MessageKey }> = {
  nautical: { name: 'map.style.nautical', hint: 'map.style.nauticalHint' },
  standard: { name: 'map.style.standard', hint: 'map.style.standardHint' },
}

/** "Map" button with the two map styles; the choice is remembered in this browser. */
function StyleMenu({ style }: { style: MapStyleKey }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className="map-style" ref={root}>
      <button
        type="button"
        className="map-button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        aria-label={`${t('map.style.label')}: ${t(STYLE_LABEL[style].name)}`}
      >
        <Icon name="layers" size={16} />
        <span className="map-style-name">{t(STYLE_LABEL[style].name)}</span>
      </button>
      {open ? (
        <div className="map-style-menu" id={id} role="group" aria-label={t('map.style.label')}>
          {MAP_STYLE_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === style}
              onClick={() => {
                setMapStyle(key)
                setOpen(false)
              }}
            >
              <span className="map-style-option">{t(STYLE_LABEL[key].name)}</span>
              <span className="map-style-hint">{t(STYLE_LABEL[key].hint)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
