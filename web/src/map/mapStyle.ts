import type { MessageKey } from '../i18n/index.ts'

/**
 * Map styles (vector maps, no key needed):
 * - nautical: OpenFreeMap's colourful "bright" base map with OpenSeaMap seamarks on top, like openseamap.org
 *   (owner's wish in 0.13; it was the muted positron before)
 * - standard: OpenFreeMap's regular colourful map like openstreetmap.org, no seamarks (for non-sailors)
 * - seamap: Open Waters' sea chart (depths, soundings, seamarks of its own; VersaTiles base map);
 *   "not for navigation", which its menu entry says
 * All are light in light and dark mode. A new style is one more entry in `MAP_STYLES`.
 *
 * Every host here must be allowed in the server's Content-Security-Policy (`APP_CSP` in
 * server/src/web/routes.ts: img-src and connect-src).
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org', 'https://tiles.openwaters.io', 'https://tiles.versatiles.org'] as const

export type MapStyleKey = 'nautical' | 'standard' | 'seamap'

export interface MapStyleDef {
  /** MapLibre style URL. */
  url: string
  /** OpenSeaMap's seamark tiles go on top (styles without seamarks of their own). */
  seamarks: boolean
  /** A click on a seamark opens its details (0.22; where the map shows seamarks: see `seamarks.ts`). */
  seamarkPopups: boolean
  name: MessageKey
  hint: MessageKey
}

/** The maps are always light, whatever the app theme (owner's decision): a map should look like a map. */
export const MAP_STYLES: Record<MapStyleKey, MapStyleDef> = {
  nautical: { url: 'https://tiles.openfreemap.org/styles/bright', seamarks: true, seamarkPopups: true, name: 'map.style.nautical', hint: 'map.style.nauticalHint' },
  standard: { url: 'https://tiles.openfreemap.org/styles/liberty', seamarks: false, seamarkPopups: false, name: 'map.style.standard', hint: 'map.style.standardHint' },
  seamap: { url: 'https://tiles.openwaters.io/seamap/style.json', seamarks: false, seamarkPopups: true, name: 'map.style.seamap', hint: 'map.style.seamapHint' },
}
export const MAP_STYLE_KEYS = Object.keys(MAP_STYLES) as readonly MapStyleKey[]

export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
export const SEAMARK_ATTRIBUTION = '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap</a>'

/**
 * Colours drawn on the map (MapLibre paints with values, not CSS variables); made for the light maps.
 * The pins use the CSS variables `--pin-start` / `--pin-end` (theme.css), which hold `start`/`end`.
 */
export const MAP_COLORS = { track: '#0b5cad', casing: '#ffffff', start: '#12805c', end: '#c2410c', boat: '#0b5cad', motoring: '#60a5fa' }
/**
 * How demanding each stretch of a planned route is (0.18): level 1 … 5, calm to red; = `--level-1` … in theme.css.
 * Level 3 is a clear yellow, apart from the alert amber: it raises no alert, 4 and 5 always do (2026-12-17).
 */
export const LEVEL_COLORS = ['#16a34a', '#65a30d', '#eab308', '#ea580c', '#b91c1c'] as const
