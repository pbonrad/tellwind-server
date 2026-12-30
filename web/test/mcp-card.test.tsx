import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { BoatWithStatus } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { McpCard } from '../src/settings/McpCard.tsx'

const TOKEN = 'tw_mcpkey0123456789abcdefghijklmnopqrstuvwxyzABCD'
const key = { prefix: 'tw_mcpkey', createdAt: '2026-12-30T10:00:00Z', lastUsedAt: null, client: null }

afterEach(() => vi.unstubAllGlobals())

it('AI assistants: the address, and with a new key the command for Claude Code until it is hidden', async () => {
  let made = false
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const post = init?.method === 'POST'
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
      made ||= post
      return new Response(JSON.stringify(post ? { token: TOKEN, key } : { key: made ? key : null }), { status: post ? 201 : 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  render(
    <QueryClientProvider client={createQueryClient()}>
      <McpCard boat={{ id: '1' } as BoatWithStatus} />
    </QueryClientProvider>,
  )
  const card = screen.getByRole('region', { name: 'AI assistants' })
  expect(within(card).getByLabelText('Address')).toHaveValue(`${window.location.origin}/api/v1/mcp`)
  await userEvent.click(await within(card).findByRole('button', { name: 'Create key' }))
  expect(calls).toContain('POST /api/v1/boats/1/mcp-key')
  expect(within(card).getByLabelText('Key')).toHaveValue(TOKEN)
  expect(within(card).getByLabelText(/^Command for Claude Code/)).toHaveValue(
    `claude mcp add --transport http tellwind ${window.location.origin}/api/v1/mcp --header "Authorization: Bearer ${TOKEN}"`,
  )
  await userEvent.click(within(card).getByRole('button', { name: 'Done, hide the key' }))
  expect(within(card).queryByLabelText(/^Command/)).toBeNull()
  expect(await within(card).findByText('tw_mcpkey…')).toBeInTheDocument()
})
