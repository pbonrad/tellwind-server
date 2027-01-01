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
  let events = { offline: true, online: true, departed: true, arrived: true, batteryLow: true }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method: init?.method ?? 'GET', path, body })
      if (init?.method === 'PUT') events = { ...events, ...body.events }
      return new Response(JSON.stringify({ serverChannels, events }), { status: 200, headers: { 'Content-Type': 'application/json' } })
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
      const list = await screen.findByRole('list', { name: 'Tellwind can tell you when' })
      expect(list.querySelectorAll('li')).toHaveLength(11)
      expect(screen.queryByRole('checkbox')).toBeNull() // nothing looks switched on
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

  it('server channels: each checkbox saves at once', async () => {
    const { calls } = fakeServer(true)
    renderIt(<ServerChannelsCard boat={boat()} />)
    const online = await screen.findByRole('checkbox', { name: /online again/ })
    expect((online as HTMLInputElement).checked).toBe(true)
    await userEvent.click(online)
    await vi.waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeDefined())
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/api/v1/boats/1/notify', body: { events: { online: false } } })
    await vi.waitFor(() => expect((screen.getByRole('checkbox', { name: /online again/ }) as HTMLInputElement).checked).toBe(false))
  })

  it('without NOTIFY_URLS the owner learns how to set them up', async () => {
    fakeServer(false)
    renderIt(<ServerChannelsCard boat={boat()} />)
    expect(await screen.findByText(/NOTIFY_URLS in its .env file/)).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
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
})

describe('weather warnings on the dashboard', () => {
  it('a strip per warning; as a button it opens the Weather tab', async () => {
    const { WeatherWarnings } = await import('../src/dashboard/WeatherWarning.tsx')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            warnings: [
              { kind: 'gusts', from: '2026-06-01T15:00:00Z', to: '2026-06-01T21:00:00Z', peakAt: '2026-06-01T18:00:00Z', gust: 16, direction: 3.9 },
              { kind: 'thunder', from: '2026-06-01T20:00:00Z', to: '2026-06-01T21:00:00Z', peakAt: '2026-06-01T21:00:00Z', gust: null, direction: null },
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
    await userEvent.click(gusts)
    expect(open).toHaveBeenCalled()
  })
})
