import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Import, ImportPreview } from '../src/api/schema.gen.ts'
import { routes } from '../src/app/routes.tsx'
import { createQueryClient } from '../src/app/session.ts'
import { fromLocalInput } from '../src/format/time.ts'

// jsdom has no WebGL
vi.mock('../src/map/BoatMap.tsx', () => ({ BoatMap: () => <div data-testid="map" /> }))

const TRACK_A = { start: '2024-02-10T11:08:00Z', end: '2024-02-10T15:08:00Z', distance: 30_000, durationSeconds: 14_400 }
const TRACK_B = { start: '2024-02-12T08:54:00Z', end: '2024-02-12T12:14:00Z', distance: 29_000, durationSeconds: 12_000 }
const line = { type: 'LineString' as const, coordinates: [[-15, 54], [-15.1, 54.1]] }

function preview(q: URLSearchParams): ImportPreview {
  const from = q.get('from')
  const tracks = [TRACK_A, TRACK_B].filter((t) => !from || Date.parse(t.start) >= Date.parse(from)).map((t) => ({ ...t, geometry: line }))
  return {
    format: 'gpx',
    fileName: q.get('fileName')!,
    from: from ?? '2024-02-10T10:32:00Z',
    to: q.get('to') ?? '2024-02-12T12:34:00Z',
    points: { inFile: 132, invalid: 0, outsideRange: from ? 60 : 0, thinned: 0, kept: from ? 72 : 132, outliers: 0, alreadyStored: 0 },
    existingInRange: 0,
    tracks,
    warnings: from ? [] : ['No time range given: the whole file is imported.'],
    notes: from ? [{ code: 'spacing', seconds: 240, maxGapSeconds: 900 }] : [{ code: 'no_range' }, { code: 'outliers', count: 1 }],
    spacing: { typicalSeconds: 240, maxGapSeconds: 900, minIntervalSeconds: 0, autoThinned: false },
  }
}

function fakeServer({ bad = false } = {}) {
  let imports: Import[] = []
  const calls: Array<{ method: string; path: string; query: URLSearchParams; body?: unknown }> = []
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      calls.push({ method, path: url.pathname, query: url.searchParams, body: init?.body })
      const p = url.pathname
      if (p === '/api/v1/session') return json(200, { user: { username: 'skipper' } })
      if (p === '/api/v1/boats') return json(200, { boats: [{ id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null, status: { state: 'offline', since: null, lastSeen: null } }] })
      if (p === '/api/v1/boats/1/imports/preview') {
        return bad ? json(422, { error: 'invalid', message: 'KML without times: export GPX instead' }) : json(200, preview(url.searchParams))
      }
      if (p === '/api/v1/boats/1/imports' && method === 'POST') {
        const pr = preview(url.searchParams)
        const done: Import = {
          id: '9', fileName: pr.fileName, format: 'gpx', from: pr.from!, to: pr.to!, points: pr.points.kept,
          accepted: pr.points.kept, duplicates: 0, createdAt: '2026-12-03T10:00:00Z',
        }
        imports = [done, ...imports]
        return json(201, done)
      }
      if (p === '/api/v1/boats/1/imports') return json(200, { imports })
      if (p === '/api/v1/boats/1/imports/9' && method === 'DELETE') {
        imports = []
        return new Response(null, { status: 204 })
      }
      return json(200, { tracks: [], trips: [], months: [] })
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

const gpx = () => new File(['<gpx/>'], 'traccar.gpx', { type: 'application/gpx+xml' })

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('imports page', () => {
  it('opens from the account menu (not the section nav) and from the tracks page', async () => {
    fakeServer()
    const user = userEvent.setup()
    renderApp('/boats/1/tracks')
    expect(await screen.findByRole('heading', { name: 'No tracks yet' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Import tracks from another app' })).toHaveAttribute('href', '/boats/1/imports')
    for (const nav of screen.getAllByRole('navigation', { name: 'Main' })) {
      expect(within(nav).queryByRole('link', { name: 'Imports' })).not.toBeInTheDocument()
    }
    await user.click(screen.getByRole('button', { name: /menu for skipper/i }))
    expect(screen.getByRole('link', { name: 'Imports' })).toHaveAttribute('href', '/boats/1/imports')
  })

  it('previews a file, narrows the time, imports it, and undoes it', async () => {
    const { calls } = fakeServer()
    const user = userEvent.setup()
    renderApp('/boats/1/imports')
    await user.upload(await screen.findByLabelText('Choose a file'), gpx())

    // preview: numbers, tracks, notes
    expect(await screen.findByRole('button', { name: 'Import 132 points' })).toBeEnabled()
    const tracks = screen.getByRole('region', { name: 'The 2 tracks it makes' })
    expect(within(tracks).getAllByRole('listitem')).toHaveLength(2)
    const notes = screen.getByRole('list', { name: 'Notes' })
    expect(notes).toHaveTextContent('The whole file is imported')
    expect(notes).toHaveTextContent('1 position looks like a GPS glitch')
    const first = calls.find((c) => c.path.endsWith('/preview'))!
    expect(first.query.get('fileName')).toBe('traccar.gpx')
    expect(first.query.has('from')).toBe(false)
    expect(first.body).toBeInstanceOf(File)

    // only the second track
    await user.click(within(tracks).getAllByRole('button', { name: 'Only this one' })[1]!)
    expect(await screen.findByRole('button', { name: 'Import 72 points' })).toBeEnabled()
    const ranged = calls.filter((c) => c.path.endsWith('/preview')).at(-1)!
    expect(ranged.query.get('from')).toBe(TRACK_B.start)
    expect(ranged.query.get('to')).toBe(TRACK_B.end)
    expect(screen.getByRole('button', { name: 'Whole file' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Import 72 points' }))
    expect(await screen.findByText(/Imported 72 points from traccar.gpx/)).toBeInTheDocument()
    const run = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/boats/1/imports')!
    expect(run.query.get('from')).toBe(TRACK_B.start)
    expect(screen.getByRole('link', { name: 'Show the tracks' })).toHaveAttribute('href', '/boats/1/tracks')

    // the list, and undo
    const earlier = await screen.findByRole('region', { name: 'Earlier imports' })
    expect(earlier).toHaveTextContent('traccar.gpx')
    expect(earlier).toHaveTextContent('72 points')
    await user.click(within(earlier).getByRole('button', { name: 'Undo the import of traccar.gpx' }))
    const dialog = await screen.findByRole('dialog', { name: 'Undo this import?' })
    expect(dialog).toHaveTextContent('Deletes the 72 points it added')
    await user.click(within(dialog).getByRole('button', { name: 'Undo import' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Earlier imports' })).not.toBeInTheDocument())
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/boats/1/imports/9')).toBe(true)
  })

  it('a typed end time covers its whole minute; thinning can be chosen', async () => {
    const { calls } = fakeServer()
    const user = userEvent.setup()
    renderApp('/boats/1/imports')
    await user.upload(await screen.findByLabelText('Choose a file'), gpx())
    const to = await screen.findByLabelText('To')
    fireEvent.change(to, { target: { value: '2024-02-12T10:00' } }) // jsdom can't type into datetime-local
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/preview')).at(-1)!.query.get('to')).toBe(
      new Date(Date.parse(fromLocalInput('2024-02-12T10:00')!) + 59_999).toISOString(),
    ))
    await user.click(screen.getByText('Details'))
    await user.selectOptions(screen.getByLabelText('Points kept'), 'Every point')
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/preview')).at(-1)!.query.get('minInterval')).toBe('0'))
  })

  it('a file that cannot be imported says why, and nothing can be imported', async () => {
    fakeServer({ bad: true })
    const user = userEvent.setup()
    renderApp('/boats/1/imports')
    await user.upload(await screen.findByLabelText('Choose a file'), new File(['<kml/>'], 'traccar.kml'))
    expect(await screen.findByRole('alert')).toHaveTextContent('KML without times')
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Choose a file')).toBeInTheDocument()
  })
})
