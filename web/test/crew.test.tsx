import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CrewMember, Invite, UserBoat } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { NO_DETAILS } from './boat.ts'

const BLUE: UserBoat = { id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS }
const offline = { state: 'offline', lastSeenAt: null, lastRecordAt: null }
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** A fake API for the crew card and the invite page. */
function fakeServer(opts: { boats?: UserBoat[]; loggedIn?: string | null; members?: CrewMember[]; invite?: 'ok' | 'gone' } = {}) {
  let user = opts.loggedIn === undefined ? 'skipper' : opts.loggedIn
  const boats = opts.boats ?? [BLUE]
  const members = [...(opts.members ?? [])]
  const invites: Invite[] = []
  const calls: string[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const path = String(input)
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    calls.push(`${method} ${path}`)
    if (path === '/api/v1/session') {
      if (method === 'DELETE') {
        user = null
        return new Response(null, { status: 204 })
      }
      return user ? json(200, { user: { username: user } }) : json(401, { error: 'unauthorized' })
    }
    if (path.startsWith('/api/v1/invites/')) {
      if (opts.invite === 'gone') return json(404, { error: 'not_found', message: 'gone' })
      if (method === 'GET') return json(200, { boatName: 'Blue Haven', owner: 'skipper', expiresAt: '2026-12-11T10:00:00Z', user: user ? { username: user } : null })
      if (body?.username === 'skipper') return json(409, { error: 'conflict', message: 'taken' })
      user = body?.username ?? user
      return json(201, { boatId: '1', user: { username: user } })
    }
    if (!user) return json(401, { error: 'unauthorized' })
    if (path === '/api/v1/boats') return json(200, { boats: boats.map((b) => ({ ...b, status: offline })) })
    if (path === '/api/v1/boats/1/api-key') return json(200, { apiKey: null, activeKeys: 0 })
    if (path === '/api/v1/boats/1/crew') return json(200, { owner: 'skipper', members, invites })
    if (path === '/api/v1/boats/1/invites' && method === 'POST') {
      const invite = { id: String(invites.length + 1), note: body.note ?? null, createdAt: '2026-12-04T10:00:00Z', expiresAt: '2026-12-11T10:00:00Z' }
      invites.push(invite)
      return json(201, { ...invite, url: 'http://localhost/invite/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' })
    }
    const crew = /^\/api\/v1\/boats\/1\/crew\/(\d+)$/.exec(path)
    if (crew) {
      const i = members.findIndex((m) => m.userId === crew[1])
      if (method === 'DELETE') members.splice(i, 1)
      else members[i] = { ...members[i]!, active: body.active, ...(body.active ? {} : { shareLinks: 0 }) }
      return new Response(null, { status: 204 })
    }
    if (/\/dashboard$/.test(path)) return json(200, { boat: BLUE, status: offline, latest: null, weather: null, track: null })
    return json(404, { error: 'not_found' })
  })
  vi.stubGlobal('fetch', fetch)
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
  return { router }
}

const member = (over: Partial<CrewMember> = {}): CrewMember => ({
  userId: '5',
  username: 'anna',
  addedAt: '2026-11-01T10:00:00Z',
  lastSeenAt: null,
  active: true,
  manageable: true,
  shareLinks: 0,
  ...over,
})

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('crew page (owner)', () => {
  it('opens from the account menu; settings no longer hold the crew', async () => {
    fakeServer()
    const { router } = renderApp('/settings')
    await screen.findByRole('region', { name: 'Boat' })
    expect(screen.queryByRole('region', { name: 'Members' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: /skipper/ }))
    await userEvent.click(await screen.findByRole('link', { name: 'Crew' }))
    expect(await screen.findByRole('heading', { name: 'Crew', level: 1 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/boats/1/crew')
  })

  it('invites someone: a link shown once, then listed as an open invite', async () => {
    const server = fakeServer()
    renderApp('/boats/1/crew')
    const card = await screen.findByRole('region', { name: 'Members' })
    expect(await within(card).findByText('Nobody on the crew yet.')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Invite someone' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('For whom (optional)'), 'Anna')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create link' }))
    expect(await within(dialog).findByRole('textbox', { name: 'Invite link' })).toHaveValue('http://localhost/invite/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG')
    expect(server.calls).toContain('POST /api/v1/boats/1/invites')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(await within(card).findByText('Invite for Anna')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Withdraw' })).toBeInTheDocument()
  })

  it('a member only on this boat: deactivate, reactivate, delete (confirmed)', async () => {
    const server = fakeServer({ members: [member()] })
    renderApp('/boats/1/crew')
    const card = await screen.findByRole('region', { name: 'Members' })
    expect(await within(card).findByText('anna')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Deactivate' }))
    expect(await within(card).findByText('Deactivated')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Reactivate' }))
    expect(await within(card).findByRole('button', { name: 'Deactivate' })).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete anna?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await within(card).findByText('Nobody on the crew yet.')).toBeInTheDocument()
    expect(server.calls).toContain('DELETE /api/v1/boats/1/crew/5')
  })

  it('deactivating someone who made share links asks first and says the links go', async () => {
    const server = fakeServer({ members: [member({ shareLinks: 2 })] })
    renderApp('/boats/1/crew')
    const card = await screen.findByRole('region', { name: 'Members' })
    await userEvent.click(await within(card).findByRole('button', { name: 'Deactivate' }))
    const dialog = await screen.findByRole('dialog', { name: 'Deactivate anna?' })
    expect(within(dialog).getByText('The 2 share links anna made are deleted too: whoever has them can no longer open them.')).toBeInTheDocument()
    expect(server.calls).not.toContain('PATCH /api/v1/boats/1/crew/5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }))
    expect(await within(card).findByText('Deactivated')).toBeInTheDocument()
    expect(server.calls).toContain('PATCH /api/v1/boats/1/crew/5')

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    const remove = await screen.findByRole('dialog', { name: 'Delete anna?' })
    expect(within(remove).queryByText(/share link/)).toBeNull() // none left
  })

  it('a member with other boats can only be removed from this one', async () => {
    fakeServer({ members: [member({ manageable: false })] })
    renderApp('/boats/1/crew')
    const card = await screen.findByRole('region', { name: 'Members' })
    expect(await within(card).findByRole('button', { name: 'Remove from boat' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Deactivate' })).toBeNull()
  })
})

describe('as crew', () => {
  const crewBoat: UserBoat = { ...BLUE, role: 'crew', owner: 'skipper' }

  it('the crew page says it is the owner\'s', async () => {
    fakeServer({ boats: [crewBoat], loggedIn: 'anna' })
    renderApp('/boats/1/crew')
    expect(await screen.findByText("Only the boat's owner manages the crew.")).toBeInTheDocument()
  })

  it("settings show the boat's owner and offer an own boat; no API key, crew or imports", async () => {
    fakeServer({ boats: [crewBoat], loggedIn: 'anna' })
    renderApp('/settings')
    expect(await screen.findByText(/Its owner, skipper, manages/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your own boat' })).toBeInTheDocument()
    // their own keys, not the boat's
    await userEvent.click(screen.getByRole('tab', { name: 'Connections' }))
    expect(screen.getByRole('region', { name: 'Widget and Apple Watch' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'API key' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Boat data' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: /anna/ }))
    expect(await screen.findByRole('link', { name: 'Shared links' })).toBeInTheDocument() // the menu is open
    expect(screen.queryByRole('link', { name: 'Imports' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Crew' })).toBeNull()
  })
})

describe('invite page', () => {
  it('a new account joins and lands on the boat', async () => {
    fakeServer({ loggedIn: null })
    const { router } = renderApp('/invite/abcdefghijklmnopqrstuvwxyz')
    expect(await screen.findByText(/skipper invites you to the crew of Blue Haven/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Username'), 'anna')
    await userEvent.type(screen.getByLabelText('Password'), 'a long crew password')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'a long crew password')
    await userEvent.click(screen.getByRole('button', { name: 'Join Blue Haven' }))
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/boats/1'))
  })

  it('a taken username is said so', async () => {
    fakeServer({ loggedIn: null })
    renderApp('/invite/abcdefghijklmnopqrstuvwxyz')
    await userEvent.type(await screen.findByLabelText('Username'), 'skipper')
    await userEvent.type(screen.getByLabelText('Password'), 'a long crew password')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'a long crew password')
    await userEvent.click(screen.getByRole('button', { name: 'Join Blue Haven' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This username is taken')
  })

  it('logged in: join with this account, or use another one', async () => {
    const server = fakeServer({ loggedIn: 'ben' })
    renderApp('/invite/abcdefghijklmnopqrstuvwxyz')
    expect(await screen.findByText('You are logged in as ben.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Use another account' }))
    expect(await screen.findByLabelText('Username')).toBeInTheDocument()
    expect(server.calls).toContain('DELETE /api/v1/session')
  })

  it('a used or expired link says so', async () => {
    fakeServer({ loggedIn: null, invite: 'gone' })
    renderApp('/invite/abcdefghijklmnopqrstuvwxyz')
    expect(await screen.findByRole('heading', { name: 'This invite does not work' })).toBeInTheDocument()
  })
})
