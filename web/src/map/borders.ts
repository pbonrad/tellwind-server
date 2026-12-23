import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification, Map as MapLibreMap, SymbolLayerSpecification } from 'maplibre-gl'
import { MAP_COLORS, MAP_STYLES, type MapStyleKey } from './mapStyle.ts'

/**
 * Country borders on every map (owner's decisions 2026-12-20 and 2026-12-23): one quiet dash-dot line on land and at sea.
 * On land from each style's own tiles. At sea it runs where a country's own waters end, with the names along it: where two
 * countries' waters meet, else at their outer limit (12 nm in most places), beyond which are international waters. No line
 * in the middle of the open sea: it only divides fishing and seabed rights, and nobody enters a country there. The lines at
 * sea are the ones the server goes by (`server/src/geo/countries.ts`; built by `scripts/countries/waters.mjs`).
 */

/** The borders at sea show from here (further out they would crowd the coasts), and only then is the limits' file downloaded. */
export const SEA_MIN_ZOOM = 6
const ATTRIBUTION = '<a href="https://www.marineregions.org" target="_blank" rel="noopener">© Flanders Marine Institute (Marine Regions)</a>, CC BY'

const WIDTH: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 4, 1, 12, 2.5]
const CASING_WIDTH: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 4, 2.5, 12, 5.5]
const OPACITY = 0.65

/** On aerial pictures a light line with a faint dark halo: a white one there outshines the track. */
const colors = (style: MapStyleKey) =>
  MAP_STYLES[style].borders.dark
    ? { color: MAP_COLORS.borderOnDark, halo: { color: '#000000', opacity: 0.15 } }
    : { color: MAP_COLORS.border, halo: { color: MAP_COLORS.casing, opacity: 0.4 } }

/**
 * Borders between countries on land. Disputed ones too: OpenFreeMap's tiles mark the whole Dutch border as disputed
 * (the claims in the Ems), so without them it would be missing. The tiles' lines at sea stay out: a border between two
 * countries can't be told from a 12 nm limit there.
 */
const LAND = {
  openmaptiles: { sourceLayer: 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]] },
  'versatiles-shortbread': {
    sourceLayer: 'boundaries',
    filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], true], ['!=', ['get', 'coastline'], true]],
  },
} satisfies Record<string, { sourceLayer: string; filter: ExpressionSpecification }>

export type BorderSource = keyof typeof LAND

type BorderLayer = LineLayerSpecification | SymbolLayerSpecification

/** A border's halo and line, the same everywhere. */
function lines(id: string, style: MapStyleKey, from: Pick<LineLayerSpecification, 'source' | 'source-layer' | 'filter' | 'minzoom'>): BorderLayer[] {
  const { color, halo } = colors(style)
  const layout = { 'line-join': 'round' as const }
  return [
    { id: `${id}-casing`, type: 'line', ...from, layout, paint: { 'line-color': halo.color, 'line-width': CASING_WIDTH, 'line-opacity': halo.opacity } },
    { id, type: 'line', ...from, layout, paint: { 'line-color': color, 'line-width': WIDTH, 'line-opacity': OPACITY, 'line-dasharray': [4, 1.5, 1, 1.5] } },
  ]
}

/** The names along a border at sea, under the style's own names: a town always wins over them. */
function names(id: string, style: MapStyleKey, source: string): BorderLayer {
  const { color, halo } = colors(style)
  return {
    id,
    type: 'symbol',
    source,
    minzoom: SEA_MIN_ZOOM,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 350,
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Italic'], // each map style's font server has it
      'text-size': 11,
      'text-offset': [0, -0.9],
      'text-max-angle': 60,
      // among the sea chart's many marks a name would find no room: it is written over them, and hides none
      ...(MAP_STYLES[style].borders.crowded && { 'text-allow-overlap': true, 'text-ignore-placement': true }),
    },
    paint: { 'text-color': color, 'text-halo-color': halo.color, 'text-halo-width': 1.2 },
  }
}

/** The border layers of a map style: on land, and where two countries' waters meet. */
export function borderLayers(style: MapStyleKey): BorderLayer[] {
  const { source } = MAP_STYLES[style].borders
  return [
    ...lines('border-land', style, { source, 'source-layer': LAND[source].sourceLayer, filter: LAND[source].filter as ExpressionSpecification }),
    ...lines('border-sea', style, { source: 'sea-borders', minzoom: SEA_MIN_ZOOM }),
    names('border-sea-names', style, 'sea-borders'),
  ]
}

/** Where a country's waters end and international waters begin. */
export const limitLayers = (style: MapStyleKey): BorderLayer[] => [
  ...lines('border-limit', style, { source: 'territorial-limits', minzoom: SEA_MIN_ZOOM }),
  names('border-limit-names', style, 'territorial-limits'),
]

/**
 * The layer ours go under: the style's own country borders (they are hidden), else the labels on top. Not simply the
 * first label: the Sea chart writes its depths below the land.
 */
export function borderPlace(layers: readonly Pick<LayerSpecification, 'id' | 'type'>[], own: readonly string[]): string | undefined {
  const first = layers.find((l) => own.includes(l.id))
  if (first) return first.id
  return layers[layers.findLastIndex((l) => l.type !== 'symbol') + 1]?.id
}

/** Draws the borders in place of the style's own; call on `style.load`, before other layers are added. */
export function addBorders(map: MapLibreMap, style: MapStyleKey): void {
  const { source, own } = MAP_STYLES[style].borders
  if (!map.getSource(source) || map.getLayer('border-land')) return
  const before = borderPlace(map.getStyle().layers, own)
  for (const id of own) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none')
  if (!map.getSource('sea-borders')) map.addSource('sea-borders', { type: 'geojson', data: '/sea-borders.json', attribution: ATTRIBUTION })
  for (const layer of borderLayers(style)) map.addLayer(layer, before)

  // a GeoJSON source loads its file as soon as it is added, whatever its layers' minzoom
  const addLimits = () => {
    if (map.getZoom() < SEA_MIN_ZOOM || !map.getLayer('border-land-casing')) return
    map.off('zoomend', addLimits)
    if (map.getSource('territorial-limits')) return
    map.addSource('territorial-limits', { type: 'geojson', data: '/territorial-limits.json', attribution: ATTRIBUTION })
    for (const layer of limitLayers(style)) map.addLayer(layer, 'border-land-casing')
  }
  map.on('zoomend', addLimits)
  addLimits()
}
