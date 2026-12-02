import { useSyncExternalStore } from 'react'

/**
 * Light or dark. Follows the device until the user picks one with the switch in the menu bar;
 * that choice is remembered in this browser. The resolved scheme is set as
 * `<html data-theme="light|dark">`, which the CSS (theme.css) and the map use.
 */

export type Scheme = 'light' | 'dark'
export type ThemePreference = Scheme | 'system'

const STORAGE_KEY = 'tellwind.theme'
const THEME_COLORS: Record<Scheme, string> = { light: '#ffffff', dark: '#152230' } // = --surface (top bar)

const media = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : undefined

function readPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

let preference: ThemePreference = readPreference()
const listeners = new Set<() => void>()

export const systemScheme = (): Scheme => (media()?.matches ? 'dark' : 'light')
export const currentScheme = (): Scheme => (preference === 'system' ? systemScheme() : preference)
export const currentPreference = (): ThemePreference => preference

/** Writes the scheme to the document (attribute, `color-scheme`, browser toolbar colour). */
export function applyTheme(): void {
  if (typeof document === 'undefined') return
  const scheme = currentScheme()
  const root = document.documentElement
  root.dataset.theme = scheme
  root.style.colorScheme = scheme
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.removeAttribute('media')
    meta.content = THEME_COLORS[scheme]
  }
}

function changed() {
  applyTheme()
  for (const l of listeners) l()
}

export function setThemePreference(value: ThemePreference): void {
  preference = value
  try {
    if (value === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // storage disabled: the choice lasts until the page is closed
  }
  changed()
}

/** The menu bar switch: the other scheme than the one shown now. */
export const toggleTheme = () => setThemePreference(currentScheme() === 'dark' ? 'light' : 'dark')

/** Re-reads storage (tests) and follows device changes while no choice is stored. */
export function initTheme(): () => void {
  preference = readPreference()
  const m = media()
  const onSystemChange = () => {
    if (preference === 'system') changed()
  }
  m?.addEventListener('change', onSystemChange)
  changed()
  return () => m?.removeEventListener('change', onSystemChange)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The scheme shown now; re-renders when it changes. */
export function useColorScheme(): Scheme {
  return useSyncExternalStore(subscribe, currentScheme, () => 'light')
}
