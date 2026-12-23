import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat, ShareListItem } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'

const BOAT: Boat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1' }

const FUTURE = new Date(Date.now() + 5 * 86_400_000).toISOString()

function shares(): ShareListItem[] {
  return [
    {
      id: '5', kind: 'trip', tripId: '3', trackId: null, token: 'aaa', url: 'http://localhost/share/aaa',
      expiresAt: null, expired: false, trackDetails: true, showPlan: false, createdAt: '2026-11-20T10:00:00Z',
      subject: { title: 'Danish South Sea', start: '2026-11-21T00:00:00Z', end: '2026-12-01T22:59:00Z', startPlace: null, endPlace: null },
    },
    {
      id: '6', kind: 'track', tripId: null, trackId: '9', token: 'bbb', url: 'http://localhost/share/bbb',
      expiresAt: FUTURE, expired: false, trackDetails: false, showPlan: false, createdAt: '2026-11-25T10:00:00Z',
      subject: {
        title: null, start: '2026-11-25T09:00:00Z', end: '2026-11-25T14:00:00Z',
        startPlace: { name: 'Laboe', country: 'DE' }, endPlace: { name: 'Marstal', country: 'DK' },
      },
    },
    {
      id: '7', kind: 'trip', tripId: '2', trackId: null, token: 'ccc', url: 'http://localhost/share/ccc',
      expiresAt: '2026-06-01T00:00:00Z', expired: true, trackDetails: true, showPlan: false, createdAt: '2026-05-01T10:00:00Z',
      subject: { title: 'Spring', start: '2026-05-01T00:00:00Z', end: '2026-05-10T00:00:00Z', startPlace: null, endPlace: null },
    },
  ]
}

function fakeServer({ empty = false } = {}) {
  let list = empty ? [] : shares()
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path: p, body })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ ...BOAT, status: { state: 'offline', since: null, lastSeen: null } }] })
      if (p === '/api/v1/boats/1/shares') return json(200, { shares: list })
      const one = /\/shares\/(\d+)$/.exec(p)
      if (one && method === 'DELETE') {
        list = list.filter((s) => s.id !== one[1])
        return new Response(null, { status: 204 })
      }
      if (one && method === 'PATCH') {
        const s = list.find((x) => x.id === one[1])!
        Object.assign(s, body)
        return json(200, s)
      }
      return json(404, { error: 'not_found', message: 'no' })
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
  return router
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('shared links page', () => {
  it('lists every link with what it shares, how long it works, and icon actions', async () => {
    fakeServer()
    renderApp('/shares')
    const list = await screen.findByRole('list')
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(within(items[0]!).getByRole('link', { name: /Danish South Sea/ })).toHaveAttribute('href', '/boats/1/trips/3')
    expect(items[0]).toHaveTextContent('Works until deleted')
    expect(items[0]).toHaveTextContent('tracks can be opened')
    expect(within(items[1]!).getByRole('link', { name: /Laboe → Marstal/ })).toHaveAttribute('href', '/boats/1/tracks/9')
    expect(items[1]).not.toHaveTextContent('charts and weather shown')
    expect(items[2]).toHaveTextContent('Stopped working')
    // no URL shown
    expect(screen.queryByText(/share\/aaa/)).not.toBeInTheDocument()
    expect(within(items[0]!).getByRole('button', { name: 'Copy the link to Danish South Sea' })).toBeEnabled()
    expect(within(items[2]!).getByRole('button', { name: 'Copy the link to Spring' })).toBeDisabled()
  })

  it('copies a link', async () => {
    fakeServer()
    const user = userEvent.setup()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderApp('/shares')
    await user.click(await screen.findByRole('button', { name: 'Copy the link to Danish South Sea' }))
    expect(writeText).toHaveBeenCalledWith('http://localhost/share/aaa')
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Link copied')).toBe(true))
  })

  it('edit opens the same share dialog as the track page: URL, setting, change expiry', async () => {
    const { calls } = fakeServer()
    renderApp('/shares')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the link to Laboe → Marstal' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this track' })
    expect(within(dialog).getByText('Laboe → Marstal')).toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: 'Public link' })).toHaveValue('http://localhost/share/bbb')
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Visitors see the charts and weather/ }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/api/v1/boats/1/shares/6', body: { trackDetails: true } }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change expiry' }))
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Until deleted' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2))
    expect(calls.filter((c) => c.method === 'PATCH')[1]).toMatchObject({ body: { expiresAt: null } })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('an expired trip link offers to make it work again', async () => {
    fakeServer()
    renderApp('/shares')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the link to Spring' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share this trip' })
    expect(within(dialog).getByRole('button', { name: 'Make it work again' })).toBeInTheDocument()
  })

  it('deletes a link after confirming', async () => {
    const { calls } = fakeServer()
    renderApp('/shares')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete the link to Danish South Sea' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete this link?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: 'Delete the link to Danish South Sea' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete link' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/api/v1/boats/1/shares/5')
  })

  it('says when nothing is shared, and is in the account menu', async () => {
    fakeServer({ empty: true })
    renderApp('/shares')
    expect(await screen.findByRole('heading', { name: 'Nothing is shared' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /menu for skipper/i }))
    expect(screen.getByRole('link', { name: 'Shared links' })).toHaveAttribute('href', '/shares')
  })
})
