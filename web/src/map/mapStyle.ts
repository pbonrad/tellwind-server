import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl'
import type { MessageKey } from '../i18n/index.ts'
import type { BorderSource } from './borders.ts'

/**
 * Map styles (vector maps, no key needed):
 * - nautical: OpenFreeMap's colourful "bright" base map with OpenSeaMap seamarks on top, like openseamap.org
 *   (owner's wish in 0.13; it was the muted positron before)
 * - standard: OpenFreeMap's regular colourful map like openstreetmap.org, no seamarks (for non-sailors)
 * - seamap: Open Waters' sea chart (depths, soundings, seamarks of its own; VersaTiles base map);
 *   "not for navigation", which its menu entry says
 * - satellite: Esri World Imagery (no key) with OpenFreeMap's place, water and road names and OpenSeaMap seamarks on
 *   top (owner's decision 2026-12-19; Google declined: its Map Tiles API needs a billing key and limits overlays)
 * All are light in light and dark mode. A new style is one more entry in `MAP_STYLES`.
 *
 * Every host here must be allowed in the server's Content-Security-Policy (`APP_CSP` in
 * server/src/web/routes.ts: img-src and connect-src).
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org', 'https://tiles.openwaters.io', 'https://tiles.versatiles.org', 'https://server.arcgisonline.com'] as const

export type MapStyleKey = 'nautical' | 'standard' | 'seamap' | 'satellite'

export interface MapStyleDef {
  /** MapLibre style: a URL, or a style built here (satellite). */
  style: string | StyleSpecification
  /** OpenSeaMap's seamark tiles go on top (styles without seamarks of their own). */
  seamarks: boolean
  /** A click on a seamark opens its details (0.22; where the map shows seamarks: see `seamarks.ts`). */
  seamarkPopups: boolean
  /** Where the country borders on land come from, and the style's own layers for them, which ours replace (`borders.ts`); `dark`: drawn on dark pictures; `crowded`: full of marks. */
  borders: { source: BorderSource; own: readonly string[]; dark?: boolean; crowded?: boolean }
  name: MessageKey
  hint: MessageKey
}

/** A name in Latin letters, the local script below it (as OpenFreeMap's liberty does). */
const NAME: ExpressionSpecification = ['case', ['has', 'name:nonlatin'], ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']], ['coalesce', ['get', 'name_en'], ['get', 'name']]]

/** White text with a dark halo: readable on aerial pictures. */
function label(id: string, sourceLayer: string, filter: ExpressionSpecification, size: number | ExpressionSpecification, opts: { minzoom?: number; maxzoom?: number; font?: string; line?: boolean } = {}): LayerSpecification {
  return {
    id,
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': sourceLayer,
    filter,
    ...(opts.minzoom !== undefined && { minzoom: opts.minzoom }),
    ...(opts.maxzoom !== undefined && { maxzoom: opts.maxzoom }),
    layout: {
      'text-field': NAME,
      'text-font': [opts.font ?? 'Noto Sans Regular'],
      'text-size': size,
      ...(opts.line && { 'symbol-placement': 'line' as const }),
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0, 0, 0, 0.75)', 'text-halo-width': 1.4 },
  }
}

const isPoint: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false]
const isLine: ExpressionSpecification = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false]

/** Where the water is on the aerial pictures: drawn unseen, for the current arrows (CurrentArrows.tsx). */
export const SATELLITE_WATER = 'satellite-water'

/** Esri's aerial pictures with names on top (a hybrid map); the seamarks are added like on Nautical. */
export const SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    satellite: {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '<a href="https://www.esri.com" target="_blank" rel="noopener">Powered by Esri</a> | Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    },
    openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  layers: [
    { id: 'satellite', type: 'raster', source: 'satellite' },
    { id: SATELLITE_WATER, type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-opacity': 0 } },
    label('road-name', 'transportation_name', ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary', 'trunk'], true, false], 12, { minzoom: 13, line: true }),
    label('water-name-line', 'water_name', isLine, 13, { font: 'Noto Sans Italic', line: true }),
    label('water-name', 'water_name', isPoint, ['interpolate', ['linear'], ['zoom'], 0, 10, 8, 14], { font: 'Noto Sans Italic' }),
    label('place-village', 'place', ['match', ['get', 'class'], ['village', 'hamlet', 'suburb'], true, false], ['interpolate', ['linear'], ['zoom'], 9, 11, 14, 13], { minzoom: 10 }),
    label('place-town', 'place', ['==', ['get', 'class'], 'town'], ['interpolate', ['linear'], ['zoom'], 7, 12, 11, 14], { minzoom: 6 }),
    label('place-city', 'place', ['==', ['get', 'class'], 'city'], ['interpolate', ['linear'], ['zoom'], 4, 11, 7, 13, 11, 18], { minzoom: 3 }),
    label('place-country', 'place', ['==', ['get', 'class'], 'country'], ['interpolate', ['linear'], ['zoom'], 2, 9, 6, 15], { maxzoom: 8, font: 'Noto Sans Bold' }),
  ],
}

/** OpenFreeMap's layers for country borders: grey and faint, the Dutch one dotted (tagged as disputed). */
const OPENFREEMAP_BORDERS = { source: 'openmaptiles', own: ['boundary_2', 'boundary_disputed'] } as const

/** The maps are always light, whatever the app theme (owner's decision): a map should look like a map. */
export const MAP_STYLES: Record<MapStyleKey, MapStyleDef> = {
  nautical: { style: 'https://tiles.openfreemap.org/styles/bright', seamarks: true, seamarkPopups: true, borders: OPENFREEMAP_BORDERS, name: 'map.style.nautical', hint: 'map.style.nauticalHint' },
  standard: { style: 'https://tiles.openfreemap.org/styles/liberty', seamarks: false, seamarkPopups: false, borders: OPENFREEMAP_BORDERS, name: 'map.style.standard', hint: 'map.style.standardHint' },
  seamap: {
    style: 'https://tiles.openwaters.io/seamap/style.json',
    seamarks: false,
    seamarkPopups: true,
    borders: {
      source: 'versatiles-shortbread',
      own: ['boundary-country:outline', 'boundary-country-disputed:outline', 'boundary-country', 'boundary-country-disputed'],
      crowded: true,
    },
    name: 'map.style.seamap',
    hint: 'map.style.seamapHint',
  },
  satellite: { style: SATELLITE_STYLE, seamarks: true, seamarkPopups: true, borders: { source: 'openmaptiles', own: [], dark: true }, name: 'map.style.satellite', hint: 'map.style.satelliteHint' },
}
export const MAP_STYLE_KEYS = Object.keys(MAP_STYLES) as readonly MapStyleKey[]

export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
export const SEAMARK_ATTRIBUTION = '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap</a>'

/**
 * Colours drawn on the map (MapLibre paints with values, not CSS variables); made for the light maps.
 * The pins use the CSS variables `--pin-start` / `--pin-end` (theme.css), which hold `start`/`end`.
 */
export const MAP_COLORS = { track: '#0b5cad', casing: '#ffffff', start: '#12805c', end: '#c2410c', boat: '#0b5cad', motoring: '#60a5fa', border: '#7a5c8f', borderOnDark: '#cdb4dd' }
/** A planned route where the water is tight or too shallow (0.33); too shallow is dashed as well. */
export const DEPTH_COLORS = { tight: '#ea580c', shallow: '#dc2626' } as const
/**
 * How demanding each stretch of a planned route is (0.18): level 1 … 5, calm to red; = `--level-1` … in theme.css.
 * Level 3 is a clear yellow, apart from the alert amber: it raises no alert, 4 and 5 always do (2026-12-17).
 */
export const LEVEL_COLORS = ['#16a34a', '#65a30d', '#eab308', '#ea580c', '#b91c1c'] as const
