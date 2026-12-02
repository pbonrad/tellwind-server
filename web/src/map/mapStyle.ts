/**
 * Map sources. Vector base maps from OpenFreeMap (no key, no usage limits for reasonable use) in a
 * muted light and a dark style so tracks stand out, plus OpenSeaMap seamarks (buoys, lights).
 *
 * Every host here must be allowed in the server's Content-Security-Policy (`APP_CSP` in
 * server/src/web/routes.ts: img-src and connect-src).
 */
export const MAP_HOSTS = ['https://tiles.openfreemap.org', 'https://tiles.openseamap.org'] as const

export const BASE_STYLES = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
} as const

export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
export const SEAMARK_ATTRIBUTION = '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap</a>'

export type { Scheme } from '../app/theme.ts'
import type { Scheme } from '../app/theme.ts'

/** Colours drawn by the map itself (MapLibre paints with values, not CSS variables). */
export const MAP_COLORS: Record<Scheme, { track: string; casing: string; start: string; end: string; boat: string }> = {
  light: { track: '#0b5cad', casing: '#ffffff', start: '#12805c', end: '#c2410c', boat: '#0b5cad' },
  dark: { track: '#5aa9f0', casing: '#0d1620', start: '#4cc79a', end: '#fb923c', boat: '#7dbcf5' },
}
