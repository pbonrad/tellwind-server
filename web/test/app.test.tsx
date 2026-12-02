import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Boat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { safeNext } from '../src/pages/LoginPage.tsx'

/** A fake Tellwind API: one user, some boats. */
function fakeServer(boats: Boat[]) {
  let loggedIn = false
  const calls: string[] = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const path = String(input)
    calls.push(`${method} ${path}`)
    if (path === '/api/v1/session') {
      if (method === 'GET') return loggedIn ? json(200, { user: { username: 'skipper' } }) : json(401, { error: 'unauthorized' })
      if (method === 'POST') {
        const { username, password } = JSON.parse(init!.body as string)
        if (username !== 'skipper' || password !== 'secret') return json(401, { error: 'unauthorized', message: 'Wrong username or password' })
        loggedIn = true
        return json(200, { user: { username } })
      }
      if (method === 'DELETE') {
        loggedIn = false
        return new Response(null, { status: 204 })
      }
    }
    if (!loggedIn) return json(401, { error: 'unauthorized' })
    if (path === '/api/v1/boats') return json(200, { boats })
    const dash = /^\/api\/v1\/boats\/([^/]+)\/dashboard$/.exec(path)
    const boat = dash && boats.find((b) => b.id === dash[1])
    if (boat) {
      return json(200, {
        boat,
        status: { state: 'offline', lastSeenAt: null, lastRecordAt: null },
        latest: null,
        weather: null,
        track: null,
      })
    }
    return json(404, { error: 'not_found' })
  })
  vi.stubGlobal('fetch', fetch)
  return {
    calls,
    logIn: () => (loggedIn = true),
    expireSession: () => (loggedIn = false),
  }
}

const BLUE: Boat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1' }
const DEMO: Boat = { id: '2', name: null, signalkId: 'urn:mrn:signalk:uuid:2' }

function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, client }
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('login', () => {
  it('logged out: any page leads to the login form, and back to that page afterwards', async () => {
    fakeServer([BLUE, DEMO])
    const { router } = renderApp('/boats/2/trips')
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toBe('?next=%2Fboats%2F2%2Ftrips')

    await userEvent.type(screen.getByLabelText('Username'), 'skipper')
    await userEvent.type(screen.getByLabelText('Password'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByRole('heading', { name: 'Trips' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/2/trips')
  })

  it('wrong password: message, stays on the form', async () => {
    fakeServer([BLUE])
    renderApp('/login')
    await userEvent.type(await screen.findByLabelText('Username'), 'skipper')
    await userEvent.type(screen.getByLabelText('Password'), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.')
    expect(screen.getByLabelText('Password')).toBeInTheDocument()
  })

  it('only same-app paths are followed after logging in', () => {
    expect(safeNext('/boats/1/tracks?x=1')).toBe('/boats/1/tracks?x=1')
    expect(safeNext('//evil.example/')).toBe('/')
    expect(safeNext('/\\evil.example')).toBe('/')
    expect(safeNext('https://evil.example/')).toBe('/')
    expect(safeNext(null)).toBe('/')
  })
})

describe('app frame', () => {
  it('/ opens the first boat; the dashboard shows its name and the navigation', async () => {
    const server = fakeServer([BLUE, DEMO])
    server.logIn()
    const { router } = renderApp('/')
    expect(await screen.findByRole('heading', { name: 'Blue Haven' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/1')
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0]!
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Tracks' })).toHaveAttribute('href', '/boats/1/tracks')
  })

  it('remembers the boat opened last; unnamed boats get a placeholder name', async () => {
    const server = fakeServer([BLUE, DEMO])
    server.logIn()
    const first = renderApp('/boats/2')
    expect(await screen.findByRole('heading', { name: 'Unnamed boat' })).toBeInTheDocument()
    first.router.dispose()
    const { router } = renderApp('/')
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/2'))
  })

  it('switching boats keeps you in the app', async () => {
    const server = fakeServer([BLUE, DEMO])
    server.logIn()
    const { router } = renderApp('/boats/1')
    await userEvent.selectOptions(await screen.findByLabelText('Boat'), '2')
    await waitFor(() => expect(router.state.location.pathname).toBe('/boats/2'))
  })

  it('no boats yet: explains how to add one', async () => {
    fakeServer([]).logIn()
    renderApp('/')
    expect(await screen.findByRole('heading', { name: 'No boat yet' })).toBeInTheDocument()
  })

  it('unknown boat or page: not found', async () => {
    fakeServer([BLUE]).logIn()
    renderApp('/boats/99')
    expect(await screen.findByText('This page does not exist.')).toBeInTheDocument()
  })

  it('the menu bar has the light/dark switch', async () => {
    fakeServer([BLUE]).logIn()
    renderApp('/boats/1')
    await screen.findByRole('heading', { name: 'Blue Haven' })
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeInTheDocument()
  })

  it('logout ends the session and returns to the login form', async () => {
    const server = fakeServer([BLUE])
    server.logIn()
    const { router } = renderApp('/boats/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(server.calls).toContain('DELETE /api/v1/session')
  })

  it('a session that ends elsewhere (401 on any request) sends you to the login form', async () => {
    const server = fakeServer([BLUE])
    server.logIn()
    const { client, router } = renderApp('/boats/1')
    await screen.findByRole('heading', { name: 'Blue Haven' })
    server.expireSession()
    await client.refetchQueries({ queryKey: ['boats'] })
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument()
    expect(router.state.location.search).toBe('?next=%2Fboats%2F1')
  })
})

describe('a boat that disappears while its dashboard is open', () => {
  /** Minimal stand-in for the browser's EventSource. */
  class FakeEventSource {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSED = 2
    static instances: FakeEventSource[] = []
    readyState = 0
    listeners = new Map<string, Array<() => void>>()
    readonly url: string
    constructor(url: string) {
      this.url = url
      FakeEventSource.instances.push(this)
    }
    addEventListener(type: string, fn: () => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
    }
    close() {
      this.readyState = FakeEventSource.CLOSED
    }
    refuse() {
      this.readyState = FakeEventSource.CLOSED
      for (const fn of this.listeners.get('error') ?? []) fn()
    }
  }

  it('refused stream → the boat list is checked → "not found", no more reconnecting', async () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const boats = [BLUE, DEMO]
      fakeServer(boats).logIn()
      renderApp('/boats/2')
      await screen.findByRole('heading', { name: 'Unnamed boat', level: 1 })
      expect(FakeEventSource.instances).toHaveLength(1)

      boats.splice(1, 1) // deleted on the server
      FakeEventSource.instances[0]!.refuse() // the server answers the reconnect with 404
      expect(await screen.findByText('This page does not exist.')).toBeInTheDocument()

      await vi.advanceTimersByTimeAsync(120_000)
      expect(FakeEventSource.instances).toHaveLength(1) // the page is gone, and so is its reconnecting
    } finally {
      vi.useRealTimers()
    }
  })
})
