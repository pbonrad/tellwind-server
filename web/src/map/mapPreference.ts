import { useSyncExternalStore } from 'react'
import { MAP_STYLE_KEYS, type MapStyleKey } from './mapStyle.ts'

/**
 * The map style chosen in this browser (nautical / standard). Until one is chosen, each map uses
 * its own default: nautical in the owner's app, standard on public share pages (non-sailors).
 */
const STORAGE_KEY = 'tellwind.mapStyle'
const listeners = new Set<() => void>()

function read(): MapStyleKey | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return (MAP_STYLE_KEYS as readonly string[]).includes(v ?? '') ? (v as MapStyleKey) : null
  } catch {
    return null
  }
}

let chosen: MapStyleKey | null = read()

export function setMapStyle(style: MapStyleKey): void {
  chosen = style
  try {
    localStorage.setItem(STORAGE_KEY, style)
  } catch {
    // storage disabled: lasts until the page is left
  }
  for (const l of listeners) l()
}

/** Re-reads storage (tests). */
export function reloadMapStyle(): void {
  chosen = read()
  for (const l of listeners) l()
}

const DRAW_KEY = 'tellwind.drawMapStyle'

/** The style while drawing a route: the Sea chart, which alone shows depths, until another is picked there; apart from the other maps' choice. */
export function drawMapStyle(): MapStyleKey {
  try {
    const v = localStorage.getItem(DRAW_KEY)
    if ((MAP_STYLE_KEYS as readonly string[]).includes(v ?? '')) return v as MapStyleKey
  } catch {
    // storage disabled
  }
  return 'seamap'
}

export function setDrawMapStyle(style: MapStyleKey): void {
  try {
    localStorage.setItem(DRAW_KEY, style)
  } catch {
    // storage disabled: lasts until the page is left
  }
}

const TIDES_KEY = 'tellwind.mapTides'

function readTides(): boolean {
  try {
    return localStorage.getItem(TIDES_KEY) !== 'off'
  } catch {
    return true
  }
}

let tides = readTides()

/** The tide gauges and current arrows on the map: shown until switched off in this browser (they may cover seamarks). */
export function setMapTides(value: boolean): void {
  tides = value
  try {
    localStorage.setItem(TIDES_KEY, value ? 'on' : 'off')
  } catch {
    // storage disabled: lasts until the page is left
  }
  for (const l of listeners) l()
}

/** Re-reads storage (tests). */
export function reloadMapTides(): void {
  tides = readTides()
  for (const l of listeners) l()
}

export function useMapTides(): boolean {
  return useSyncExternalStore(subscribe, () => tides, () => true)
}

const SHIPS_KEY = 'tellwind.mapShips'

function readShips(): boolean {
  try {
    return localStorage.getItem(SHIPS_KEY) !== 'off'
  } catch {
    return true
  }
}

let ships = readShips()

/** The ships around the boat (live on board): shown until switched off in this browser. */
export function setMapShips(value: boolean): void {
  ships = value
  try {
    localStorage.setItem(SHIPS_KEY, value ? 'on' : 'off')
  } catch {
    // storage disabled: lasts until the page is left
  }
  for (const l of listeners) l()
}

export function useMapShips(): boolean {
  return useSyncExternalStore(subscribe, () => ships, () => true)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The style to show: the user's choice, else `fallback`. */
export function useMapStyle(fallback: MapStyleKey): MapStyleKey {
  return useSyncExternalStore(subscribe, () => chosen ?? fallback, () => fallback)
}
