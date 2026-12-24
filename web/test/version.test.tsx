import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { knownClient } from '../src/components/Version.tsx'
import { NO_DETAILS } from './boat.ts'

const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1', source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }

function fakeServer() {
  const json = (status: number, body?: unknown) => new Response(JSON.stringify(body ?? null), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' }, version: '0.7.0' })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...BOAT, status: { state: 'offline', lastSeenAt: null, lastRecordAt: null } }] })
      if (p === '/api/v1/boats/1/api-key')
        return json(200, { apiKey: { prefix: 'tw_abc', createdAt: '2026-12-01T10:00:00Z', lastUsedAt: '2026-12-04T10:00:00Z', client: 'signalk-tellwind/0.2.3' }, activeKeys: 1 })
      if (p === '/api/v1/boats/1/batteries') return json(200, { batteries: [] })
      return json(404, { error: 'not_found' })
    }),
  )
}

function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('versions', () => {
  it('names known clients by their User-Agent; others stay unnamed', () => {
    expect(knownClient('signalk-tellwind/0.2.3')).toBe('Tellwind Logger 0.2.3')
    expect(knownClient('Traccar Client/9.4.1 (Android 14)')).toBe('Traccar Client 9.4.1')
    expect(knownClient('Owntracks-Android/2.5.3')).toBe('OwnTracks 2.5.3')
    expect(knownClient('okhttp/4.12.0')).toBeNull()
    expect(knownClient(null)).toBeNull()
  })

  it("Settings: the plugin's version with the API key, the app's version at the end, linked to its release notes", async () => {
    fakeServer()
    renderApp('/settings?tab=connections')
    const card = await screen.findByRole('region', { name: 'API key' })
    expect(await within(card).findByText('Tellwind Logger 0.2.3')).toHaveAttribute('title', 'signalk-tellwind/0.2.3')
    // the app's version: at the end of the Account tab
    await userEvent.click(screen.getByRole('tab', { name: 'Account' }))
    expect(screen.getByRole('link', { name: 'Tellwind 0.7.0' })).toHaveAttribute('href', 'https://github.com/pbonrad/tellwind-server/releases/tag/v0.7.0')
  })

  it('the account menu ends with the version', async () => {
    fakeServer()
    renderApp('/settings')
    await userEvent.click(await screen.findByRole('button', { name: 'Account menu for skipper' }))
    expect(within(screen.getByRole('group', { name: 'Account' })).getByRole('link', { name: 'Tellwind 0.7.0' })).toBeInTheDocument()
  })
})
