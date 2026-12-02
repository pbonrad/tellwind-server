/**
 * Map sources, all from OpenFreeMap (vector maps, no key) plus OpenSeaMap seamarks. Two map styles:
 * - nautical: muted base map so tracks stand out, with seamarks (buoys, lights, fairways)
 * - standard: a regular colourful map like openstreetmap.org, without seamarks (for non-sailors)
 * nautical follows light/dark; standard is always the light map.
 *
 * Every host here must be allowed in the server's Content-Security-Policy (`APP_CSP` in
 * server/src/web/routes.ts: img-src and connect-src).
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org'] as const

export type MapStyleKey = 'nautical' | 'standard'
export const MAP_STYLE_KEYS: readonly MapStyleKey[] = ['nautical', 'standard']

export const BASE_STYLES: Record<MapStyleKey, Record<'light' | 'dark', string>> = {
  nautical: {
    light: 'https://tiles.openfreemap.org/styles/positron',
    dark: 'https://tiles.openfreemap.org/styles/dark',
  },
  // a regular map looks like one day and night (owner's decision): light in both themes
  standard: {
    light: 'https://tiles.openfreemap.org/styles/liberty',
    dark: 'https://tiles.openfreemap.org/styles/liberty',
  },
}

/** How bright the map itself is: decides the colours of track, pins and boat (not the app theme). */
export const mapTone = (style: MapStyleKey, scheme: 'light' | 'dark'): 'light' | 'dark' =>
  style === 'standard' ? 'light' : scheme

/** Seamarks only belong on the nautical map. */
export const showSeamarks = (style: MapStyleKey) => style === 'nautical'

export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
export const SEAMARK_ATTRIBUTION = '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap</a>'

export type { Scheme } from '../app/theme.ts'
import type { Scheme } from '../app/theme.ts'

/** Colours drawn by the map itself (MapLibre paints with values, not CSS variables). */
export const MAP_COLORS: Record<Scheme, { track: string; casing: string; start: string; end: string; boat: string }> = {
  light: { track: '#0b5cad', casing: '#ffffff', start: '#12805c', end: '#c2410c', boat: '#0b5cad' },
  dark: { track: '#5aa9f0', casing: '#0d1620', start: '#4cc79a', end: '#fb923c', boat: '#7dbcf5' },
}
