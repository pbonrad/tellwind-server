import { Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl, type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useEffect, useRef, useState } from 'react'
import type { MultiLineString, Stats } from '../api/schema.gen.ts'
import { tn, t } from '../i18n/index.ts'
import { boundsOf, StyleMenu } from '../map/BoatMap.tsx'
import { addBorders } from '../map/borders.ts'
import { useMapStyle } from '../map/mapPreference.ts'
import { MAP_COLORS, MAP_STYLES, SEAMARK_ATTRIBUTION, SEAMARK_TILES } from '../map/mapStyle.ts'
import { usePageScroll } from '../map/pageScroll.ts'
import { countryName } from './flags.tsx'

type Place = Stats['places'][number]

const EMPTY = { type: 'Feature' as const, properties: {}, geometry: { type: 'MultiLineString' as const, coordinates: [] as number[][][] } }
const linesFeature = (lines: MultiLineString | null) => (lines ? { ...EMPTY, geometry: lines } : EMPTY)

/** "Marstal, Denmark" (the position's place) or the coordinates rounded. */
export const placeLabel = (p: Place) =>
  p.name ? (p.country ? `${p.name}, ${countryName(p.country)}` : p.name) : `${p.latitude.toFixed(3)}, ${p.longitude.toFixed(3)}`

/**
 * Where the boat has been: a pin per place tracks started or ended at (buttons: focus or click
 * shows the name and how many tracks), and the tracks themselves when `showLines`. Fits all of it.
 */
export function StatsMap({ places, lines, showLines, fitKey }: { places: Place[]; lines: MultiLineString | null; showLines: boolean; fitKey: string }) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const markers = useRef<Marker[]>([])
  const style = useMapStyle('nautical')
  const shown = useRef(style)
  const linesRef = useRef(linesFeature(showLines ? lines : null))
  linesRef.current = linesFeature(showLines ? lines : null)
  const [ready, setReady] = useState(0) // counts style loads: layers are re-added on each

  useEffect(() => {
    if (!container.current) return
    const map = new MapLibreMap({
      container: container.current,
      style: MAP_STYLES[shown.current].style,
      center: [10.15, 54.35],
      zoom: 6,
      attributionControl: { compact: true },
      locale: {
        'CooperativeGesturesHandler.MacHelpText': t('map.scrollMac'),
        'CooperativeGesturesHandler.WindowsHelpText': t('map.scrollWindows'),
        'CooperativeGesturesHandler.MobileHelpText': t('map.scrollTouch'),
      },
      dragRotate: false,
      pitchWithRotate: false,
    })
    map.touchZoomRotate.disableRotation()
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(new ScaleControl({ unit: 'nautical' }), 'bottom-left')
    map.on('style.load', () => {
      addBorders(map, shown.current)
      if (MAP_STYLES[shown.current].seamarks && !map.getSource('seamarks')) {
        map.addSource('seamarks', { type: 'raster', tiles: [SEAMARK_TILES], tileSize: 256, maxzoom: 18, attribution: SEAMARK_ATTRIBUTION })
        map.addLayer({ id: 'seamarks', type: 'raster', source: 'seamarks', minzoom: 9, paint: { 'raster-opacity': 0.9 } })
      }
      if (!map.getSource('lines')) {
        map.addSource('lines', { type: 'geojson', data: linesRef.current })
        map.addLayer({
          id: 'lines',
          type: 'line',
          source: 'lines',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': MAP_COLORS.track, 'line-width': 2, 'line-opacity': 0.75 },
        })
      }
      setReady((n) => n + 1)
    })
    map.once('load', () => {
      container.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
    })
    map.on('error', () => {}) // tiles fail without network: the pins and lines stay
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = undefined
    }
  }, [])

  usePageScroll(mapRef)

  useEffect(() => {
    const map = mapRef.current
    if (!map || shown.current === style) return
    shown.current = style
    map.setStyle(MAP_STYLES[style].style)
  }, [style])

  useEffect(() => {
    ;(mapRef.current?.getSource('lines') as GeoJSONSource | undefined)?.setData(linesFeature(showLines ? lines : null))
  }, [lines, showLines, ready])

  // pins: the more tracks, the bigger (up to 26 px)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    for (const m of markers.current) m.remove()
    const most = Math.max(1, ...places.map((p) => p.tracks))
    markers.current = places.map((p) => {
      const label = `${placeLabel(p)}: ${tn('stats.placeTracks', p.tracks)}`
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'stats-pin'
      el.style.setProperty('--size', `${Math.round(12 + 14 * Math.sqrt(p.tracks / most))}px`)
      el.setAttribute('aria-label', label)
      const popup = new Popup({ offset: 14, closeButton: false, className: 'stats-popup' }).setText(label)
      return new Marker({ element: el }).setLngLat([p.longitude, p.latitude]).setPopup(popup).addTo(map)
    })
  }, [places])

  // show everything once per year (not when the tracks are switched on or off)
  const fitted = useRef<string | undefined>(undefined)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || fitted.current === fitKey) return
    const points = [...places.map((p) => [p.longitude, p.latitude]), ...(lines?.coordinates.flat() ?? [])]
    const bounds = boundsOf(points)
    if (!bounds) return
    const first = fitted.current === undefined
    fitted.current = fitKey
    map.fitBounds(bounds, { padding: 40, maxZoom: 11, animate: !first, duration: first ? 0 : 600 })
  }, [ready, fitKey, places, lines])

  return (
    <div className="boat-map stats-map">
      <div ref={container} className="boat-map-canvas" role="region" aria-label={t('stats.mapLabel')} />
      <StyleMenu style={style} />
    </div>
  )
}
