import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { errorText } from '../src/pages/misc.tsx'

vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

type Mode = 'ok' | 'down' | 'error500'

function fakeServer() {
  let mode: Mode = 'ok'
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://localhost').pathname
      if (mode === 'down') throw new TypeError('Failed to fetch')
      if (mode === 'error500') return json(503, { error: 'unavailable', message: 'database' })
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null, status: { state: 'offline', since: null, lastSeen: null } }] })
      if (p === '/api/v1/boats/1/trips') {
        return json(200, {
          trips: [
            {
              id: '1', title: 'Summer 2026', description: '', start: '2026-06-10T00:00:00Z', end: '2026-06-20T00:00:00Z', state: 'past',
              summary: { trackCount: 0, distance: 0, underwaySeconds: 0 }, startPlace: null, endPlace: null, shared: false, geometry: null, countries: [],
            },
          ],
        })
      }
      return json(404, { error: 'not_found', message: 'no' })
    }),
  )
  return { set: (m: Mode) => (mode = m) }
}

function renderApp(path: string): QueryClient {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return client
}

let online = true
beforeEach(() => {
  online = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('connection lost', () => {
  it('a failed reload keeps the page and says the server cannot be reached; it clears once the server answers', async () => {
    const server = fakeServer()
    const client = renderApp('/boats/1/trips')
    expect(await screen.findByText('Summer 2026')).toBeInTheDocument()
    expect(screen.queryByText('The server cannot be reached.')).not.toBeInTheDocument()

    server.set('down')
    await act(() => client.refetchQueries({ type: 'active' }))
    expect(await screen.findByText('The server cannot be reached.')).toBeInTheDocument()
    expect(screen.getByText('Summer 2026')).toBeInTheDocument() // still there, no error page
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument()

    server.set('ok')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText('The server cannot be reached.')).not.toBeInTheDocument())
  })

  it('the device going offline is shown at once', async () => {
    fakeServer()
    renderApp('/boats/1/trips')
    expect(await screen.findByText('Summer 2026')).toBeInTheDocument()
    online = false
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(await screen.findByText('You are offline.')).toBeInTheDocument()
    online = true
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(screen.queryByText('You are offline.')).not.toBeInTheDocument())
  })

  it('nothing loaded yet: the error page, worded for a server in trouble', async () => {
    const server = fakeServer()
    server.set('error500')
    renderApp('/boats/1/trips')
    expect(await screen.findByText(/The server has a problem right now/)).toBeInTheDocument()
  })
})

describe('errorText', () => {
  it('unreachable, server trouble, or the server message', () => {
    expect(errorText(new TypeError('Failed to fetch'))).toMatch(/cannot be reached/)
    expect(errorText(new ApiError(502, 'http_error', 'Bad Gateway'))).toMatch(/problem right now/)
    expect(errorText(new ApiError(400, 'bad_request', 'title required'))).toBe('title required')
  })
})
