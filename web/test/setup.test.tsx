import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'

vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

function fakeServer(codeFrom: 'env' | 'log') {
  let user: string | null = null
  const posts: unknown[] = []
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      if (p === '/api/v1/setup' && method === 'GET') return json(200, { needed: user === null, codeFrom })
      if (p === '/api/v1/setup') {
        const body = JSON.parse(String(init!.body))
        posts.push(body)
        if (body.code !== 'blue-haven-2026') return json(403, { error: 'forbidden', message: 'Wrong setup code' })
        user = body.username
        return json(201, { user: { username: user } })
      }
      if (p === '/api/v1/session') return user ? json(200, { user: { username: user } }) : json(401, { error: 'unauthorized', message: 'Not logged in' })
      if (p === '/api/v1/boats') return json(200, { boats: [] })
      return json(404, { error: 'not_found', message: 'no' })
    }),
  )
  return { posts }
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

afterEach(() => vi.unstubAllGlobals())

describe('first-run setup', () => {
  it('without an account the app opens the setup page; creating the account logs in and asks for the boat', async () => {
    const { posts } = fakeServer('env')
    const user = userEvent.setup()
    const router = renderApp('/')
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/setup')
    expect(screen.getByText(/The SETUP_CODE you wrote into the .env file/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('Setup code'), 'wrong-code')
    await user.type(screen.getByLabelText('Username'), 'skipper')
    await user.type(screen.getByLabelText('Password'), 'a-long-password')
    await user.type(screen.getByLabelText('Repeat password'), 'a-long-passwort')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(screen.getByRole('alert')).toHaveTextContent('The two passwords are not the same.')
    expect(posts).toHaveLength(0)

    await user.clear(screen.getByLabelText('Repeat password'))
    await user.type(screen.getByLabelText('Repeat password'), 'a-long-password')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That is not the setup code.')

    await user.clear(screen.getByLabelText('Setup code'))
    await user.type(screen.getByLabelText('Setup code'), 'blue-haven-2026')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Set up your boat' })).toBeInTheDocument()
    expect(posts.at(-1)).toEqual({ code: 'blue-haven-2026', username: 'skipper', password: 'a-long-password' })
  })

  it('a generated code: the page says where the log is; the code can come with the link', async () => {
    fakeServer('log')
    renderApp('/setup?code=K7QF-2M9X-WD4R')
    expect(await screen.findByText('docker compose logs app | grep -i "setup code"')).toBeInTheDocument()
    expect(screen.getByText(/Portainer, Unraid or Synology/)).toBeInTheDocument()
    expect(screen.getByLabelText('Setup code')).toHaveValue('K7QF-2M9X-WD4R')
  })
})
