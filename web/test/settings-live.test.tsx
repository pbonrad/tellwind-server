import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { NO_DETAILS } from './boat.ts'

const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }

/** Minimal stand-in for the browser's EventSource: the test sends the server's events. */
class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static instances: FakeEventSource[] = []
  readyState = 0
  listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>()
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.readyState = FakeEventSource.CLOSED
  }
  send(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }))
  }
}

const status = (lastSeenAt: string | null) => ({ state: lastSeenAt ? 'moored' : 'offline', lastSeenAt, lastRecordAt: lastSeenAt })

function fakeServer() {
  const calls: string[] = []
  let boat = BOAT
  let lastUsedAt: string | null = null
  const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://localhost').pathname
      calls.push(p)
      if (p === '/api/v1/session') return json({ user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json({ boats: [{ ...boat, status: status(lastUsedAt) }] })
      if (p === '/api/v1/boats/1') return json(boat)
      if (p === '/api/v1/boats/1/api-key') {
        return json({ apiKey: { id: '9', prefix: 'tw_abcd', createdAt: '2026-06-12T08:00:00Z', lastUsedAt, client: null }, activeKeys: 1 })
      }
      if (p === '/api/v1/boats/1/dashboard') return json({ boat, status: status(lastUsedAt), latest: null, weather: null, track: null })
      return json({ error: 'not_found' }, 404)
    }),
  )
  return {
    calls,
    /** The plugin's first upload: the boat gets its Signal K id, the key a "last used". */
    firstUpload(at: string) {
      boat = { ...BOAT, signalkId: 'urn:mrn:signalk:uuid:1' }
      lastUsedAt = at
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  FakeEventSource.instances = []
})

describe('settings refresh by themselves', () => {
  it('an upload reported by the live stream shows the Signal K id without reloading', async () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const server = fakeServer()
    const router = createMemoryRouter(routes, { initialEntries: ['/settings?tab=connections'] })
    const client = createQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText('Not linked yet', { exact: false })).toBeInTheDocument()
    const stream = FakeEventSource.instances.find((s) => s.url.endsWith('/api/v1/boats/1/events'))!
    expect(stream).toBeDefined()
    await vi.waitFor(() => expect(server.calls).toContain('/api/v1/boats/1/dashboard'))
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    // TanStack Query tells the page in a timer: let it render this state before the upload changes it,
    // or (slow CI) both arrive as one and the page never sees a change
    await act(async () => {
      stream.send('dashboard', { boat: BOAT, status: status(null), latest: null, weather: null, track: null })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const keyCalls = () => server.calls.filter((p) => p === '/api/v1/boats/1/api-key').length
    const before = keyCalls()

    server.firstUpload('2026-06-12T09:00:15Z')
    await act(async () => stream.send('status', status('2026-06-12T09:00:15Z')))
    expect(await screen.findByText('urn:mrn:signalk:uuid:1')).toBeInTheDocument()
    await vi.waitFor(() => expect(keyCalls()).toBeGreaterThan(before))
  })
})
