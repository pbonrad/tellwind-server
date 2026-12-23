import { applyUnits, UNIT_PRESETS } from '../format/units.ts'
import { useShareUnits } from './shareUnits.ts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, isApiError, urlFor } from '../api/client.ts'
import type { SharedView } from '../api/schema.gen.ts'
import type { LiveState } from '../live/useLiveDashboard.ts'

/** Fields the server pushes after the initial `shared` event (see api.yaml, sharedEvents). */
export const SHARED_SECTIONS = ['trip', 'summary', 'tracks', 'track', 'status', 'latest', 'weather', 'trackDetails', 'mooring', 'destination', 'plan', 'live', 'motoring'] as const
type Section = (typeof SHARED_SECTIONS)[number]

/** Applies one event of the share stream to the cached view. */
export function applySharedEvent(current: SharedView | undefined, event: string, data: unknown): SharedView | undefined {
  if (event === 'shared') return data as SharedView
  if (!current || !(SHARED_SECTIONS as readonly string[]).includes(event)) return current
  return { ...current, [event as Section]: data } as SharedView
}

export const sharedKey = (token: string) => ['shared', token] as const

const FIRST_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000

/**
 * A shared trip or track. Loaded once; while it is live (trip on, boat under way on the track)
 * the server's event stream keeps it current. At its end the server sends a final update and
 * `end`, and the page stays as it is. A refused stream (link deleted or expired, or the trip just
 * ended) reloads the view: the page then shows "not found" or the finished trip.
 */
export function useSharedView(token: string, { stream = true }: { stream?: boolean } = {}) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: sharedKey(token),
    queryFn: ({ signal }) => api('getShared', { params: { token }, signal }),
    staleTime: Infinity,
    retry: (count, error) => count < 2 && !isApiError(error, 404), // gone stays gone
  })
  // the visitor's units (top bar menu), applied while rendering, before any value is formatted
  applyUnits(UNIT_PRESETS[useShareUnits()])
  const liveView = stream && query.data?.live === true // a track's page needs only the title and names
  const [live, setLive] = useState<LiveState>('connecting')

  useEffect(() => {
    if (!liveView || typeof EventSource === 'undefined') return
    let source: EventSource | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let delay = FIRST_RETRY_MS
    let stopped = false

    const update = (event: string) => (e: MessageEvent<string>) => {
      let data: unknown
      try {
        data = JSON.parse(e.data)
      } catch {
        return
      }
      client.setQueryData<SharedView>(sharedKey(token), (current) => applySharedEvent(current, event, data))
    }

    function connect() {
      if (stopped) return
      setLive('connecting')
      source = new EventSource(urlFor('sharedEvents', { params: { token } }))
      source.addEventListener('open', () => {
        delay = FIRST_RETRY_MS
        setLive('live')
      })
      source.addEventListener('shared', update('shared'))
      for (const s of SHARED_SECTIONS) source.addEventListener(s, update(s))
      // the final update came before it: nothing more to follow (`live` is false by now)
      source.addEventListener('end', () => {
        stopped = true
        source?.close()
      })
      source.addEventListener('error', () => {
        if (source?.readyState !== EventSource.CLOSED) {
          setLive('connecting') // the browser retries by itself
          return
        }
        // refused (404 gone, 409 no longer live) or the server went away: look again, later retry
        source.close()
        setLive('offline')
        void client.invalidateQueries({ queryKey: sharedKey(token) })
        clearTimeout(timer)
        timer = setTimeout(connect, delay)
        delay = Math.min(delay * 2, MAX_RETRY_MS)
      })
    }

    connect()
    return () => {
      stopped = true
      clearTimeout(timer)
      source?.close()
    }
  }, [token, liveView, client])

  return { ...query, live }
}
