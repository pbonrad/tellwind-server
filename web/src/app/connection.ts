import { useSyncExternalStore } from 'react'

/**
 * Whether the app can talk to the server: `offline` (the device says so), `unreachable` (requests
 * fail: no route to the server, or it answers 5xx, e.g. while restarting) or `ok`. Fed by the
 * browser's online/offline events and by every API request (`api` in api/client.ts), from the first
 * failed attempt on, not only after the query's retries.
 */
export type Connection = 'ok' | 'offline' | 'unreachable'

let reachable = true
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** A request reached the server (any answer below 500) or not (network error, 5xx). */
export function noteReachable(ok: boolean): void {
  if (ok !== reachable) {
    reachable = ok
    emit()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const snapshot = (): Connection => (!navigator.onLine ? 'offline' : reachable ? 'ok' : 'unreachable')

export function useConnection(): Connection {
  return useSyncExternalStore(subscribe, snapshot, () => 'ok')
}
