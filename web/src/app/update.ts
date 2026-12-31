import type { QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

/**
 * A page left open over an update of the server (above all the app on an iPhone's home screen, which iOS keeps for days)
 * went on with its old code, while the menu showed the server's new version (owner, 2026-12-31). On coming back to the
 * page, the files `index.html` names are compared with those this page was loaded with (their names carry a hash of
 * their content): no version number in a public answer, and it works on share pages, too. Others: the page loads again by itself,
 * or, while something would be lost (`isBusy`), a line offers it (components/UpdateBanner.tsx).
 */

/** Coming back this long ago (ms), somebody is reading or tapping: the page no longer reloads by itself. */
const AT_ONCE_MS = 10_000
/** The first request after waking up often fails: asked once more after this (ms). */
const RETRY_MS = 3_000
/** The files a reload was tried for, so a cache in between that keeps the old page can't make it reload for ever. */
const TRIED_KEY = 'tellwind.updateTried'

/** The build's scripts and styles a page names; '' in development and for anything else than Tellwind's page. */
export function buildOf(doc: Document): string {
  return [...doc.querySelectorAll('script[src^="/assets/"], link[rel="stylesheet"][href^="/assets/"]')]
    .map((el) => el.getAttribute('src') ?? el.getAttribute('href'))
    .sort()
    .join(' ')
}

let waiting = false
const listeners = new Set<() => void>()
function setWaiting(v: boolean) {
  if (v === waiting) return
  waiting = v
  listeners.forEach((l) => l())
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether a new version waits for a reload the user has to choose. */
export const useUpdateWaiting = () => useSyncExternalStore(subscribe, () => waiting, () => false)

/** Fields typed in or changed since the page was loaded; those still on the page may hold something unsaved. */
const touched = new Set<Element>()
function onInput(e: Event) {
  const el = e.target
  // sliders only move a view (map hour, replay); where one edits, the page says `data-unsaved`
  if (el instanceof Element && !(el instanceof HTMLInputElement && el.type === 'range')) touched.add(el)
}

/**
 * Whether a reload would lose something: a changed field, an open dialog, a key shown only once (`.settings-token`), an
 * edit marked `data-unsaved`, a request that saves, or a page that asks before it is closed (a drawn route).
 */
function isBusy(client: QueryClient): boolean {
  for (const el of touched) if (!el.isConnected) touched.delete(el)
  return (
    touched.size > 0 ||
    client.isMutating() > 0 ||
    document.querySelector('dialog[open], .settings-token, [data-unsaved]') !== null ||
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  )
}

async function servedBuild(): Promise<string> {
  const res = await fetch('/', { cache: 'no-cache', credentials: 'same-origin', headers: { Accept: 'text/html' } })
  return res.ok ? buildOf(new DOMParser().parseFromString(await res.text(), 'text/html')) : ''
}

/** Looks for an update whenever the page is shown again; returns how to stop. Called at start, before any part loaded later adds its styles. */
export function watchForUpdates(client: QueryClient, reload: () => void = () => window.location.reload()): () => void {
  const own = buildOf(document)
  if (!own) return () => {}
  let latest = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = async (since: number, run: number, again: boolean) => {
    let served: string
    try {
      served = await servedBuild()
    } catch {
      if (again && run === latest) timer = setTimeout(() => void check(since, run, false), RETRY_MS)
      return
    }
    // '' = not Tellwind's page (a proxy's error or login)
    if (run !== latest || !served || document.visibilityState !== 'visible') return
    if (served === own) return setWaiting(false)
    try {
      if (sessionStorage.getItem(TRIED_KEY) === served) return
      if (Date.now() - since > AT_ONCE_MS || isBusy(client)) return setWaiting(true)
      sessionStorage.setItem(TRIED_KEY, served)
    } catch {
      // without storage nothing would stop a reload that doesn't help: the user decides
      return setWaiting(true)
    }
    reload()
  }
  const onShown = () => {
    clearTimeout(timer)
    const run = ++latest
    if (document.visibilityState === 'visible') void check(Date.now(), run, true)
  }
  document.addEventListener('visibilitychange', onShown)
  document.addEventListener('input', onInput, true)
  return () => {
    latest++
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', onShown)
    document.removeEventListener('input', onInput, true)
    touched.clear()
    setWaiting(false)
  }
}
