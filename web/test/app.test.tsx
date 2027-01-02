import { QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient, SESSION_KEY, useLogin } from '../src/app/session.ts'
import { safeNext } from '../src/pages/LoginPage.tsx'
import { NO_DETAILS } from './boat.ts'

/** A fake Tellwind API: one user, some boats. */
function fakeServer(boats: UserBoat[]) {
  let loggedIn = false
  let units = { speed: 'kn', wind: 'kn', distance: 'nm', depth: 'm', temperature: 'c', pressure: 'hpa' }
  let keys = 0
  let apiKey: { prefix: string; createdAt: string; lastUsedAt: string | null } | null = null
  const calls: string[] = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const path = String(input)
    calls.push(`${method} ${path}`)
    if (path === '/api/v1/session') {
      if (method === 'GET') return loggedIn ? json(200, { user: { username: 'skipper', units } }) : json(401, { error: 'unauthorized' })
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
    if (path === '/api/v1/session/units' && method === 'PUT') {
      units = JSON.parse(init!.body as string)
      return json(200, units)
    }
    if (path === '/api/v1/session/password' && method === 'POST') {
      const { currentPassword } = JSON.parse(init!.body as string)
      if (currentPassword !== 'secret') return json(403, { error: 'forbidden', message: 'The current password is wrong' })
      return new Response(null, { status: 204 })
    }
    const offline = { state: 'offline', lastSeenAt: null, lastRecordAt: null }
    if (path === '/api/v1/boats' && method === 'POST') {
      const boat = { id: String(boats.length + 1), name: JSON.parse(init!.body as string).name, signalkId: null, source: 'signalk' as const, role: 'owner' as const, owner: 'skipper', engine: null, ...NO_DETAILS }
      boats.push(boat)
      return json(201, { ...boat, status: offline })
    }
    if (path === '/api/v1/boats') return json(200, { boats: boats.map((b) => ({ ...b, status: offline })) })
    const one = /^\/api\/v1\/boats\/([^/]+)$/.exec(path)
    const named = one && boats.find((b) => b.id === one[1])
    if (named && method === 'PATCH') {
      named.name = JSON.parse(init!.body as string).name
      return json(200, named)
    }
    if (/^\/api\/v1\/boats\/[^/]+\/trips$/.test(path)) return json(200, { trips: [] })
    if (/^\/api\/v1\/boats\/[^/]+\/crew$/.test(path)) return json(200, { owner: 'skipper', members: [], invites: [] })
    if (/^\/api\/v1\/boats\/[^/]+\/received$/.test(path)) return json(200, { records: 0, from: null, to: null, values: [] })
    const key = /^\/api\/v1\/boats\/([^/]+)\/api-key$/.exec(path)
    if (key && boats.some((b) => b.id === key[1])) {
      if (method === 'POST') {
        keys++
        apiKey = { prefix: `tw_key${keys}`, createdAt: '2026-12-01T10:00:00Z', lastUsedAt: null }
        return json(201, { token: `tw_key${keys}${'x'.repeat(37)}`, apiKey })
      }
      return json(200, { apiKey, activeKeys: apiKey ? 1 : 0 })
    }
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

const BLUE: UserBoat = { id: '1', name: 'Blue Haven', signalkId: 'urn:mrn:signalk:uuid:1', source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const DEMO: UserBoat = { id: '2', name: null, signalkId: 'urn:mrn:signalk:uuid:2', source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }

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

  it('on an iPad\'s home screen the next page is loaded afresh, or its top bar stays faded', async () => {
    fakeServer([BLUE])
    const client = createQueryClient()
    const load = vi.fn()
    const { result } = renderHook(() => useLogin('/boats/1', load), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
    try {
      result.current.mutate({ username: 'skipper', password: 'wrong' })
      await waitFor(() => expect(result.current.isError).toBe(true))
      expect(load).not.toHaveBeenCalled()
      result.current.mutate({ username: 'skipper', password: 'secret' })
      await waitFor(() => expect(load).toHaveBeenCalledWith('/boats/1'))
      expect(result.current.isPending).toBe(true)
      expect(client.getQueryData(SESSION_KEY)).toBeUndefined()
    } finally {
      Reflect.deleteProperty(navigator, 'standalone')
    }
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

  it('no boat yet: every page leads to setting it up, then the settings offer an API key', async () => {
    const server = fakeServer([])
    server.logIn()
    const { router } = renderApp('/boats/1/tracks')
    expect(await screen.findByRole('heading', { name: 'Set up your boat' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings')
    expect(screen.queryByRole('link', { name: 'Tracks' })).not.toBeInTheDocument()

    await userEvent.type(screen.getByRole('textbox', { name: 'Boat name' }), 'Blue Haven')
    await userEvent.click(screen.getByRole('button', { name: 'Create boat' }))
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    expect(server.calls).toContain('POST /api/v1/boats')
    expect(screen.getAllByRole('link', { name: 'Tracks' }).length).toBeGreaterThan(0) // the app opens up
    expect(screen.getByText('Never: no data received yet')).toBeInTheDocument()

    // straight to the Connections tab; the first key needs no confirmation
    expect(screen.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true')
    expect(router.state.location.search).toBe('?tab=connections')
    // the steps on the boat, from installing the plugin on (sailor review H8)
    const steps = () => screen.getAllByRole('listitem').filter((li) => li.closest('.settings-steps'))
    expect(await screen.findByText(/Appstore → Available/)).toBe(steps()[0])
    expect(steps()).toHaveLength(5)
    await userEvent.click(await screen.findByRole('button', { name: 'Generate API key' }))
    const token = await screen.findByRole('textbox', { name: 'API key' })
    expect(token).toHaveValue(`tw_key1${'x'.repeat(37)}`)
    expect(screen.getByText(/shown only this once/)).toBeInTheDocument()
    expect(steps()).toHaveLength(4) // the key is made
  })

  it('a new key replaces the old one only after confirming', async () => {
    const server = fakeServer([BLUE])
    server.logIn()
    renderApp('/settings?tab=connections')
    await userEvent.click(await screen.findByRole('button', { name: 'Generate API key' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done, hide the key' }))
    expect(await screen.findByText('tw_key1…')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Generate new key' }))
    expect(await screen.findByRole('heading', { name: 'Replace the API key?' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(server.calls.filter((c) => c === 'POST /api/v1/boats/1/api-key')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Generate new key' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Generate new key' }))
    expect(await screen.findByRole('textbox', { name: 'API key' })).toHaveValue(`tw_key2${'x'.repeat(37)}`)
    expect(server.calls.filter((c) => c === 'POST /api/v1/boats/1/api-key')).toHaveLength(2)
  })

  it('units: a ready-made set or custom, saved at once, shown in the example', async () => {
    const server = fakeServer([BLUE])
    server.logIn()
    renderApp('/settings?tab=account')
    const card = await screen.findByRole('region', { name: 'Units' })
    expect(within(card).getByText(/For example: 5\.2 kn · 14\.0 kn · 12\.3 nm/)).toBeInTheDocument()
    await userEvent.selectOptions(within(card).getByLabelText('Units'), 'metric')
    expect(await within(card).findByText('Saved')).toBeInTheDocument()
    expect(within(card).getByText(/For example: 9\.7 km\/h · 25\.9 km\/h · 22\.8 km/)).toBeInTheDocument()
    expect(server.calls).toContain('PUT /api/v1/session/units')

    await userEvent.selectOptions(within(card).getByLabelText('Units'), 'custom')
    await userEvent.selectOptions(within(card).getByLabelText('Wind speed'), 'ms')
    expect(await within(card).findByText(/km\/h · 7\.2 m\/s/)).toBeInTheDocument()
    expect(within(card).getByLabelText('Units')).toHaveValue('custom')
  })

  it('renames the boat', async () => {
    const server = fakeServer([{ ...BLUE }])
    server.logIn()
    renderApp('/settings')
    const name = await screen.findByRole('textbox', { name: 'Boat name' })
    expect(name).toHaveValue('Blue Haven')
    expect(within(screen.getByRole('region', { name: 'Boat' })).getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.clear(name)
    await userEvent.type(name, 'Blue Heaven')
    await userEvent.click(within(screen.getByRole('region', { name: 'Boat' })).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(server.calls).toContain('PATCH /api/v1/boats/1')
  })

  it('changes the password: checks the repeat and the current password', async () => {
    const server = fakeServer([BLUE])
    server.logIn()
    renderApp('/settings?tab=account')
    const account = await screen.findByRole('region', { name: 'Account' })
    expect(within(account).getByText('skipper')).toBeInTheDocument()
    await userEvent.click(within(account).getByRole('button', { name: 'Change password' }))
    const dialog = await screen.findByRole('dialog', { name: 'Change password' })
    const current = within(dialog).getByLabelText('Current password')
    const next = within(dialog).getByLabelText('New password')
    const repeat = within(dialog).getByLabelText('Repeat new password')
    const submit = within(dialog).getByRole('button', { name: 'Change password' })

    await userEvent.type(current, 'secret')
    await userEvent.type(next, 'long enough password')
    await userEvent.type(repeat, 'long enough passw0rd')
    await userEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords are not the same.')
    expect(server.calls).not.toContain('POST /api/v1/session/password')

    await userEvent.clear(current)
    await userEvent.type(current, 'wrong')
    await userEvent.clear(repeat)
    await userEvent.type(repeat, 'long enough password')
    await userEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('The current password is wrong.')

    await userEvent.clear(current)
    await userEvent.type(current, 'secret')
    await userEvent.click(submit)
    expect(await within(account).findByText(/Password changed\. Other devices were logged out/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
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
    await userEvent.click(await screen.findByRole('button', { name: 'Account menu for skipper' }))
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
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
