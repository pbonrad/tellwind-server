/**
 * Map sources, all from OpenFreeMap (vector maps, no key) plus OpenSeaMap seamarks. Two map styles:
 * - nautical: muted base map so tracks stand out, with seamarks (buoys, lights, fairways)
 * - standard: a regular colourful map like openstreetmap.org, without seamarks (for non-sailors)
 * Both are light in light and dark mode.
 *
 * Every host here must be allowed in the server's Content-Security-Policy (`APP_CSP` in
 * server/src/web/routes.ts: img-src and connect-src).
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org'] as const

export type MapStyleKey = 'nautical' | 'standard'
export const MAP_STYLE_KEYS: readonly MapStyleKey[] = ['nautical', 'standard']

/** Both maps are always light, whatever the app theme (owner's decision): a map should look like a map. */
export const BASE_STYLES: Record<MapStyleKey, string> = {
  nautical: 'https://tiles.openfreemap.org/styles/positron',
  standard: 'https://tiles.openfreemap.org/styles/liberty',
}

/** Seamarks only belong on the nautical map. */
export const showSeamarks = (style: MapStyleKey) => style === 'nautical'

export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
export const SEAMARK_ATTRIBUTION = '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap</a>'

/**
 * Colours drawn on the map (MapLibre paints with values, not CSS variables); made for the light maps.
 * The pins use the CSS variables `--pin-start` / `--pin-end` (theme.css), which hold `start`/`end`.
 */
export const MAP_COLORS = { track: '#0b5cad', casing: '#ffffff', start: '#12805c', end: '#c2410c', boat: '#0b5cad', motoring: '#b45309' }
