import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, urlFor } from '../api/client.ts'
import type { BoatWithStatus, Dashboard } from '../api/schema.gen.ts'
import { SESSION_KEY } from '../app/session.ts'

/** Sections the server pushes after the initial `dashboard` event (see api.yaml, dashboardEvents). */
export const DASHBOARD_SECTIONS = ['status', 'latest', 'weather', 'track', 'trackWeather', 'motoring', 'mooring', 'destination', 'course'] as const
type Section = (typeof DASHBOARD_SECTIONS)[number]

/** Applies one event of the dashboard stream to the cached dashboard. */
export function applyDashboardEvent(current: Dashboard | undefined, event: string, data: unknown): Dashboard | undefined {
  if (event === 'dashboard') return data as Dashboard
  if (!current || !(DASHBOARD_SECTIONS as readonly string[]).includes(event)) return current
  return { ...current, [event as Section]: data } as Dashboard
}

/** `connecting` until the stream is open, `live` while it is, `offline` while waiting to reconnect. */
export type LiveState = 'connecting' | 'live' | 'offline'

export const dashboardKey = (boatId: string) => ['dashboard', boatId] as const

const FIRST_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000

/**
 * The dashboard of a boat, kept current by the server's event stream (Server-Sent Events).
 * The browser reconnects by itself after network hiccups; when the server refuses the stream
 * (logged out, boat gone) it is reopened with a growing delay, and the session and the boat list
 * are checked: an ended login leads to the login page, a deleted boat to "not found".
 */
export function useLiveDashboard(boatId: string) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: dashboardKey(boatId),
    queryFn: ({ signal }) => api('getDashboard', { params: { boatId }, signal }),
    staleTime: Infinity, // the stream keeps it current
  })
  const [live, setLive] = useState<LiveState>('connecting')

  useEffect(() => {
    if (typeof EventSource === 'undefined') return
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
      client.setQueryData<Dashboard>(dashboardKey(boatId), (current) => applyDashboardEvent(current, event, data))
      // the header's online dot follows the live status at once, not only on its next poll
      const status = client.getQueryData<Dashboard>(dashboardKey(boatId))?.status
      if (status) {
        client.setQueryData<BoatWithStatus[]>(['boats'], (boats) =>
          boats?.map((b) => (b.id === boatId && JSON.stringify(b.status) !== JSON.stringify(status) ? { ...b, status } : b)),
        )
      }
    }

    const reconnectLater = () => {
      source?.close()
      if (stopped) return
      setLive('offline')
      clearTimeout(timer)
      timer = setTimeout(connect, delay)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    }

    function connect() {
      if (stopped) return
      setLive('connecting')
      source = new EventSource(urlFor('dashboardEvents', { params: { boatId } }))
      source.addEventListener('open', () => {
        delay = FIRST_RETRY_MS
        setLive('live')
      })
      source.addEventListener('dashboard', update('dashboard'))
      for (const s of DASHBOARD_SECTIONS) source.addEventListener(s, update(s))
      source.addEventListener('end', reconnectLater)
      source.addEventListener('error', () => {
        if (source?.readyState === EventSource.CLOSED) {
          // refused: the session may have ended (→ login page) or the boat may be gone (→ the boat
          // frame shows "not found" and this page, with its reconnecting, goes away)
          void client.invalidateQueries({ queryKey: SESSION_KEY })
          void client.invalidateQueries({ queryKey: ['boats'] })
          reconnectLater()
        } else {
          setLive('connecting') // the browser retries by itself
        }
      })
    }

    connect()
    return () => {
      stopped = true
      clearTimeout(timer)
      source?.close()
    }
  }, [boatId, client])

  return { ...query, live }
}

/** Re-renders every `intervalMs` (for "5 minutes ago" texts). */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}
