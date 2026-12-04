import { useSyncExternalStore } from 'react'
import { UNIT_PRESETS, type UnitPreset } from '../format/units.ts'

/**
 * The units visitors of share pages see: one of the ready-made sets, chosen in the share page's
 * top bar and remembered in this browser. Nautical until one is chosen. Visitors have no account,
 * so nothing is sent to the server; logged-in pages use the user's own units instead.
 */
const STORAGE_KEY = 'tellwind.shareUnits'
export const SHARE_UNIT_PRESETS = Object.keys(UNIT_PRESETS) as UnitPreset[]
const listeners = new Set<() => void>()

function read(): UnitPreset {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return (SHARE_UNIT_PRESETS as string[]).includes(v ?? '') ? (v as UnitPreset) : 'nautical'
  } catch {
    return 'nautical'
  }
}

let chosen: UnitPreset = read()

export function setShareUnits(preset: UnitPreset): void {
  chosen = preset
  try {
    localStorage.setItem(STORAGE_KEY, preset)
  } catch {
    // storage disabled: lasts until the page is left
  }
  for (const l of listeners) l()
}

/** Re-reads storage (tests). */
export function reloadShareUnits(): void {
  chosen = read()
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useShareUnits(): UnitPreset {
  return useSyncExternalStore(subscribe, () => chosen, () => 'nautical')
}
