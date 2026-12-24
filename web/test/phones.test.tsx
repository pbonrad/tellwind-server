import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Phone, UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { owntracksLink, traccarQr } from '../src/settings/PhonesCard.tsx'
import { NO_DETAILS } from './boat.ts'

const offline = { state: 'offline', lastSeenAt: null, lastRecordAt: null }
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const TOKEN = 'tw_phonekey0123456789abcdefghijklmnopqrstuvwxyzABC'

/** A fake API for the settings page's source choice and phones. */
function fakeServer(boat: UserBoat, initial: Phone[] = []) {
  let current = { ...boat }
  const phones = [...initial]
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = String(input)
      const body = init?.body ? JSON.parse(init.body as string) : undefined
      calls.push(`${method} ${path}`)
      if (path === '/api/v1/session') return json(200, { user: { username: current.role === 'owner' ? 'skipper' : 'anna' } })
      if (path === '/api/v1/boats') return json(200, { boats: [{ ...current, status: offline }] })
      if (path === '/api/v1/boats/1/api-key') return json(200, { apiKey: null, activeKeys: 0 })
      if (path === '/api/v1/boats/1/source') {
        current = { ...current, source: body.source }
        return json(200, current)
      }
      if (path === '/api/v1/boats/1/phones' && method === 'GET') return json(200, { phones })
      if (path === '/api/v1/boats/1/phones' && method === 'POST') {
        const phone: Phone = { id: '9', name: body.name, app: body.app, username: 'skipper', createdAt: '2026-12-04T10:00:00Z', lastUsedAt: null, client: null, mine: true }
        phones.push(phone)
        return json(201, { token: TOKEN, phone })
      }
      const one = /^\/api\/v1\/boats\/1\/phones\/(\d+)$/.exec(path)
      if (one && method === 'DELETE') {
        phones.splice(phones.findIndex((p) => p.id === one[1]), 1)
        return new Response(null, { status: 204 })
      }
      return json(404, { error: 'not_found' })
    }),
  )
  return { calls }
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

const BOAT: UserBoat = { id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const phone = (over: Partial<Phone> = {}): Phone => ({
  id: '3',
  name: 'Pixel',
  app: 'owntracks',
  username: 'skipper',
  createdAt: '2026-11-01T10:00:00Z',
  lastUsedAt: null,
  client: null,
  mine: true,
  ...over,
})

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('source and phones', () => {
  it('Traccar Client gets a QR code with the server URL, the key and its settings', async () => {
    fakeServer({ ...BOAT, source: 'phone' })
    renderApp('/settings?tab=connections')
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a phone' }))
    const dialog = await screen.findByRole('dialog', { name: 'Connect a phone' })
    await userEvent.type(within(dialog).getByLabelText('Name of the phone'), 'Pixel')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('img', { name: 'QR code to set up Traccar Client on Pixel' })).toBeInTheDocument()
    expect(traccarQr('https://tellwind.example.com/api/v1/traccar', TOKEN)).toBe(
      `https://tellwind.example.com/api/v1/traccar?id=${TOKEN}&accuracy=high&interval=60`,
    )
  })

  it('the owner switches the boat to phones after confirming; the API key card gives way to the phones', async () => {
    const { calls } = fakeServer(BOAT)
    renderApp('/settings?tab=connections')
    expect(await screen.findByRole('region', { name: 'API key' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change how the boat records' }))
    const dialog = await screen.findByRole('dialog', { name: 'How does the boat record?' })
    expect(within(dialog).getByRole('radio', { name: 'Signal K plugin' })).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Switch' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Phones' }))
    expect(within(dialog).getByText(/plugin are refused while phones record/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Switch' }))
    expect(await screen.findByRole('region', { name: 'Phones' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'API key' })).toBeNull()
    expect(calls).toContain('PUT /api/v1/boats/1/source')
  })

  it('connects a phone and shows its key and the steps for its app once', async () => {
    fakeServer({ ...BOAT, source: 'phone' })
    renderApp('/settings?tab=connections')
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a phone' }))
    const dialog = await screen.findByRole('dialog', { name: 'Connect a phone' })
    await userEvent.type(within(dialog).getByLabelText('Name of the phone'), 'Pixel')
    await userEvent.click(within(dialog).getByRole('radio', { name: 'OwnTracks' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByText('Set up OwnTracks on Pixel')).toBeInTheDocument()
    expect(screen.getByLabelText('Key')).toHaveValue(TOKEN)
    expect(screen.getByLabelText('Server URL')).toHaveValue(`${window.location.origin}/api/v1/owntracks`)
    expect(screen.getByText(/password: paste the key/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'QR code to set up OwnTracks on Pixel' })).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Open in OwnTracks' }).getAttribute('href')!
    expect(link).toMatch(/^owntracks:\/\/\/config\?inline=[A-Za-z0-9%]+$/) // no raw +, / or =
    const config = JSON.parse(atob(decodeURIComponent(link.split('inline=')[1]!)))
    expect(config).toEqual({
      _type: 'configuration',
      mode: 3,
      url: `${window.location.origin}/api/v1/owntracks`,
      auth: true,
      username: 'tellwind',
      password: TOKEN,
      monitoring: 2,
    })
    // non-ASCII survives (UTF-8 before base64)
    const other = owntracksLink('https://bøat.example/api/v1/owntracks', TOKEN)
    const bytes = Uint8Array.from(atob(decodeURIComponent(other.split('inline=')[1]!)), (c) => c.charCodeAt(0))
    expect(JSON.parse(new TextDecoder().decode(bytes)).url).toBe('https://bøat.example/api/v1/owntracks')
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByLabelText('Key')).toBeNull()
    expect(await screen.findByText('Pixel')).toBeInTheDocument()
  })

  it('crew see the phones and disconnect only their own; no source choice', async () => {
    fakeServer({ ...BOAT, source: 'phone', role: 'crew' }, [phone({ id: '3', name: 'Skipper phone', mine: false }), phone({ id: '4', name: 'Anna phone', username: 'anna' })])
    renderApp('/settings?tab=connections')
    const card = await screen.findByRole('region', { name: /Phones/ })
    await within(card).findByText('Anna phone')
    expect(screen.queryByRole('button', { name: 'Change how the boat records' })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Disconnect Skipper phone' })).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: 'Disconnect Anna phone' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect this phone?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }))
    expect(await within(card).findByText('Skipper phone')).toBeInTheDocument()
    await vi.waitFor(() => expect(within(card).queryByText('Anna phone')).toBeNull())
  })
})
