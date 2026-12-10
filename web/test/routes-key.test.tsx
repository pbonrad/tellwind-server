import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BoatWithStatus } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { RoutesKeyCard } from '../src/settings/RoutesKeyCard.tsx'

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const TOKEN = 'tw_routeskey0123456789abcdefghijklmnopqrstuvwxyzAB'
const key = { prefix: 'tw_routes', createdAt: '2026-12-10T10:00:00Z', lastUsedAt: null, client: null }

function fakeServer() {
  let current: typeof key | null = null
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${String(input)}`)
      if (String(input) !== '/api/v1/boats/1/routes-key') return json(404, { error: 'not_found' })
      if (method === 'POST') {
        current = key
        return json(201, { token: TOKEN, key })
      }
      if (method === 'DELETE') {
        current = null
        return new Response(null, { status: 204 })
      }
      return json(200, { key: current })
    }),
  )
  return calls
}

describe('Send routes from other apps (Settings)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows both addresses, creates a key shown once, and asks before replacing or removing it', async () => {
    const calls = fakeServer()
    const client = createQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    render(
      <QueryClientProvider client={client}>
        <RoutesKeyCard boat={{ id: '1' } as BoatWithStatus} />
      </QueryClientProvider>,
    )
    const card = screen.getByRole('region', { name: 'Send routes from other apps' })
    expect(within(card).getByLabelText('Address')).toHaveValue(`${window.location.origin}/api/v1/route-upload`)
    expect(within(card).getByLabelText('Address that also sets the destination')).toHaveValue(`${window.location.origin}/api/v1/route-upload?destination=true`)
    expect(await within(card).findByText('You have no key yet.')).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Create key' }))
    expect(await within(card).findByLabelText('Key')).toHaveValue(TOKEN)
    await userEvent.click(within(card).getByRole('button', { name: 'Done, hide the key' }))
    expect(within(card).queryByLabelText('Key')).toBeNull()
    expect(await within(card).findByText('tw_routes…')).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Replace key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Replace your key?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Remove key' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove your key?' })).getByRole('button', { name: 'Remove key' }))
    expect(await within(card).findByText('You have no key yet.')).toBeInTheDocument()
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual(['POST /api/v1/boats/1/routes-key', 'DELETE /api/v1/boats/1/routes-key'])
  })
})
