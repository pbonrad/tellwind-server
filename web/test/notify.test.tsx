import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../src/app/session.ts'
import { NotificationsCard, ServerChannelsCard } from '../src/settings/NotificationsCard.tsx'
import type { BoatWithStatus } from '../src/api/schema.gen.ts'
import { NO_DETAILS } from './boat.ts'
import { MemoryRouter } from 'react-router'
import { NotifyBell } from '../src/notify/NotifyBell.tsx'

const boat = (): BoatWithStatus => ({
  id: '1',
  name: 'Blue Haven',
  signalkId: 'urn:mrn:signalk:uuid:1',
  source: 'signalk',
  role: 'owner',
  owner: 'skipper',
  engine: null,
  ...NO_DETAILS,
  status: { state: 'moored', online: true, activity: 'moored', lastSeenAt: null, lastRecordAt: null },
})

function fakeServer(serverChannels: boolean) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  let switches = { passages: true, boat: true }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method: init?.method ?? 'GET', path, body })
      if (init?.method === 'PUT') switches = { ...switches, ...body.switches }
      return new Response(JSON.stringify({ serverChannels, switches }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  return { calls }
}

const renderIt = (ui: React.ReactNode) => render(<QueryClientProvider client={createQueryClient()}>{ui}</QueryClientProvider>)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('notifications settings', () => {
  it('a browser without Web Push says so', () => {
    fakeServer(false)
    renderIt(<NotificationsCard boat={boat()} />)
    expect(screen.getByText('This browser cannot show notifications.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull()
  })

  it('before turning on: what one can be told about; a failure in plain words, never the browser\'s (UX review U18)', async () => {
    fakeServer(false)
    let answer: NotificationPermission = 'granted'
    let failure = new DOMException('Registration failed - permission denied', 'NotAllowedError')
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async () => { throw failure } } }
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => answer })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => reg, ready: Promise.resolve(reg), getRegistration: async () => reg } })
    const fetched = vi.fn(async () => new Response(JSON.stringify({ publicKey: 'AAAA' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetched)
    try {
      renderIt(<NotificationsCard boat={boat()} />)
      const list = await screen.findByRole('list', { name: 'Tellwind can tell you about' })
      expect(list.querySelectorAll('li')).toHaveLength(2)
      expect(screen.queryByRole('switch')).toBeNull() // nothing looks switched on
      const turnOn = async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
        return screen.findByRole('alert')
      }
      expect(await turnOn()).toHaveTextContent(/^This browser blocks Tellwind's notifications/)
      failure = new DOMException('Registration failed - push service error', 'AbortError')
      await vi.waitFor(async () => expect(await turnOn()).toHaveTextContent(/could not reach its notification service/))
      answer = 'default' // the question closed
      await vi.waitFor(async () => expect(await turnOn()).toHaveTextContent('Not turned on yet: when the browser asks, choose "Allow".'))
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker
    }
  })

  it('the bell in the top bar opens the notifications of this device, with a way to Settings', async () => {
    fakeServer(false)
    renderIt(
      <MemoryRouter>
        <NotifyBell boatId="1" />
      </MemoryRouter>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Get notifications' }))
    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeTruthy()
    expect(screen.getByText('This browser cannot show notifications.')).toBeTruthy()
    expect(screen.getByRole('link', { name: /in Settings/ }).getAttribute('href')).toBe('/settings?tab=notifications')
  })

  /** A browser that is subscribed already; what this device gets, as the server keeps it. */
  function subscribed(stored: string[] | null) {
    const calls: Array<{ method: string; path: string; body: any }> = []
    const sub = { endpoint: 'https://push.example/a', options: { applicationServerKey: new Uint8Array(3).buffer }, toJSON: () => ({ endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => true }
    const reg = { pushManager: { getSubscription: async () => sub, subscribe: async () => sub } }
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => reg, ready: Promise.resolve(reg), getRegistration: async () => reg } })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      const shared = path.includes('/shared/')
      const json = (status: number, answer: unknown) => new Response(JSON.stringify(answer), { status, headers: { 'Content-Type': 'application/json' } })
      if (path.endsWith('/push/key')) return json(200, { publicKey: 'AAAA' })
      if (method !== 'GET') calls.push({ method, path, body })
      if (method === 'DELETE') stored = null
      if (method === 'PUT') stored = body.switches ?? []
      if (!stored) return method === 'DELETE' ? new Response(null, { status: 204 }) : json(404, { error: 'not_found', message: 'none' })
      return shared ? new Response(null, { status: 204 }) : json(200, { switches: stored })
    })
    return calls
  }
  afterEach(() => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
  })

  it('this device: two switches; both off is off', async () => {
    const calls = subscribed(['passages', 'boat'])
    renderIt(<NotificationsCard boat={boat()} />)
    expect(await screen.findAllByRole('switch')).toHaveLength(2)
    await userEvent.click(screen.getByRole('switch', { name: /^Passages/ }))
    await vi.waitFor(() => expect(screen.getByRole('switch', { name: /^Passages/ })).not.toBeChecked())
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { switches: ['boat'] } })
    await userEvent.click(screen.getByRole('switch', { name: /^Boat and warnings/ }))
    expect(await screen.findByRole('button', { name: 'Turn on notifications' })).toBeTruthy()
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE' })
    await userEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
    await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { switches: ['passages', 'boat'] } }))
  })

  it('a visitor turns them on or off, without a choice', async () => {
    const { ShareNotify } = await import('../src/shares/ShareNotify.tsx')
    const calls = subscribed(null)
    renderIt(<ShareNotify token="tok" boatName="Blue Haven" />)
    await userEvent.click(screen.getByRole('button', { name: 'Get notifications' }))
    await userEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Turn on notifications' })).toBeTruthy()
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'DELETE'])
    expect(Object.keys(calls[0]!.body)).toEqual(['subscription'])
  })

  it('server channels: each switch saves at once', async () => {
    const { calls } = fakeServer(true)
    renderIt(<ServerChannelsCard boat={boat()} />)
    const passages = await screen.findByRole('switch', { name: /^Passages/ })
    expect(passages).toBeChecked()
    await userEvent.click(passages)
    await vi.waitFor(() => expect(screen.getByRole('switch', { name: /^Passages/ })).not.toBeChecked())
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/api/v1/boats/1/notify', body: { switches: { passages: false } } })
  })

  it('without NOTIFY_URLS the owner learns how to set them up', async () => {
    fakeServer(false)
    renderIt(<ServerChannelsCard boat={boat()} />)
    expect(await screen.findByText(/NOTIFY_URLS in its .env file/)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('share page bell', () => {
  it('opens a dialog naming the boat; without Web Push it says so and offers no button', async () => {
    const { ShareNotify } = await import('../src/shares/ShareNotify.tsx')
    fakeServer(false)
    renderIt(<ShareNotify token="tok" boatName="Blue Haven" />)
    await userEvent.click(screen.getByRole('button', { name: 'Get notifications' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText(/when Blue Haven leaves, arrives, changes its destination or enters another country/)).toBeTruthy()
    expect(screen.getByText('This browser cannot show notifications.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull()
  })

  it('a shared track has left already: nothing promised about leaving', async () => {
    const { ShareNotify } = await import('../src/shares/ShareNotify.tsx')
    fakeServer(false)
    renderIt(<ShareNotify token="tok" boatName="Blue Haven" track />)
    await userEvent.click(screen.getByRole('button', { name: 'Get notifications' }))
    expect(screen.getByText(/when Blue Haven changes its destination, enters another country or arrives/)).toBeTruthy()
    expect(screen.queryByText(/leaves/)).toBeNull()
  })
})

describe('weather warnings on the dashboard', () => {
  it('a strip per warning; as a button it opens the Weather tab', async () => {
    const { WeatherWarnings } = await import('../src/dashboard/WeatherWarning.tsx')
    const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            warnings: [
              { kind: 'gusts', from: inHours(1), to: inHours(7), peakAt: inHours(4), gust: 16, direction: 3.9 },
              { kind: 'thunder', from: inHours(6), to: inHours(7), peakAt: inHours(7), gust: null, direction: null },
              { kind: 'gusts', from: inHours(-7), to: inHours(-1), peakAt: inHours(-4), gust: 20, direction: 3.9 }, // over: a forecast kept without internet
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
    const open = vi.fn()
    renderIt(<WeatherWarnings boatId="1" position={{ latitude: 54.3, longitude: 10.1 }} onOpen={open} />)
    const gusts = await screen.findByRole('button', { name: /Gusts at the boat to 31 kn SW, .+–.+, strongest / })
    expect(screen.getByRole('button', { name: /Thunderstorms at the boat, .+–.+/ })).toBeTruthy()
    expect(screen.getAllByRole('button')).toHaveLength(2)
    await userEvent.click(gusts)
    expect(open).toHaveBeenCalled()
  })
})
