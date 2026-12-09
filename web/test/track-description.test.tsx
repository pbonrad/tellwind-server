import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../src/app/session.ts'
import { TrackDescription } from '../src/tracks/TrackDescription.tsx'

function fakeServer() {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method: init?.method ?? 'GET', path, body })
      return new Response(JSON.stringify({ id: '7', description: body?.description ?? '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  return { calls }
}

function renderIt(ui: React.ReactNode) {
  render(<QueryClientProvider client={createQueryClient()}>{ui}</QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('track description', () => {
  it('owner and crew: "Add a description" opens the dialog, saving sends the trimmed text', async () => {
    const { calls } = fakeServer()
    renderIt(<TrackDescription track={{ id: '7', description: '' }} boatId="1" />)
    await userEvent.click(screen.getByRole('button', { name: 'Add a description' }))
    await userEvent.type(screen.getByRole('textbox'), '  Dolphins!  ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeDefined())
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ method: 'PATCH', path: '/api/v1/boats/1/tracks/7', body: { description: 'Dolphins!' } })
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the text with a pencil to edit it', async () => {
    fakeServer()
    renderIt(<TrackDescription track={{ id: '7', description: 'Reefed.\nDolphins!' }} boatId="1" />)
    expect(screen.getByText(/Reefed\.\s+Dolphins!/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Reefed.\nDolphins!')
  })

  it('share pages: read-only, nothing at all when empty', () => {
    renderIt(<TrackDescription track={{ id: '7', description: 'A fine day.' }} />)
    expect(screen.getByText('A fine day.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    renderIt(<TrackDescription track={{ id: '7', description: '' }} />)
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
