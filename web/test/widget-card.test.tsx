import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BoatWithStatus } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { WidgetCard } from '../src/settings/WidgetCard.tsx'

const TOKEN = 'tw_widgetkey0123456789abcdefghijklmnopqrstuvwxyzAB'
const key = { prefix: 'tw_widget', createdAt: '2026-12-24T10:00:00Z', lastUsedAt: null, client: null }

describe('Widget and Apple Watch (Settings)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('the script has the address and the new key filled in, and is gone once hidden', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        calls.push(`${method} ${String(input)}`)
        return new Response(JSON.stringify(method === 'POST' ? { token: TOKEN, key } : { key: calls.some((c) => c.startsWith('POST')) ? key : null }), {
          status: method === 'POST' ? 201 : 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
    render(
      <QueryClientProvider client={createQueryClient()}>
        <WidgetCard boat={{ id: '1' } as BoatWithStatus} />
      </QueryClientProvider>,
    )
    const card = screen.getByRole('region', { name: 'Widget and Apple Watch' })
    expect(within(card).getByLabelText('Address for the Shortcut')).toHaveValue(`${window.location.origin}/api/v1/boat-status?format=text`)
    expect(within(card).queryByLabelText(/Widget script/)).toBeNull()

    await userEvent.click(await within(card).findByRole('button', { name: 'Create key' }))
    expect(calls).toContain('POST /api/v1/boats/1/widget-key')
    expect(within(card).getByLabelText('Key')).toHaveValue(TOKEN)
    const script = (within(card).getByLabelText(/^Widget script/) as HTMLTextAreaElement).value
    expect(script).toContain(`const TELLWIND = "${window.location.origin}"`)
    expect(script).toContain(`const KEY = "${TOKEN}"`)
    expect(script).not.toContain('__TELLWIND')
    // Scriptable reads its icon from the very first lines
    expect(script.startsWith('// Variables used by Scriptable.')).toBe(true)

    await userEvent.click(within(card).getByRole('button', { name: 'Done, hide the key' }))
    expect(within(card).queryByLabelText(/Widget script/)).toBeNull()
    expect(await within(card).findByText('tw_widget…')).toBeInTheDocument()
  })
})
