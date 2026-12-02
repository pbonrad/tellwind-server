import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, buildUrl, urlFor } from '../src/api/client.ts'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

function stubFetch(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const r of responses) fetch.mockResolvedValueOnce(r)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('buildUrl / urlFor', () => {
  it('fills and encodes path parameters, drops undefined query values', () => {
    expect(buildUrl('/api/v1/boats/{boatId}/tracks', { boatId: 'a b/c' }, { from: '2026-01-01T00:00:00Z', to: undefined })).toBe(
      '/api/v1/boats/a%20b%2Fc/tracks?from=2026-01-01T00%3A00%3A00Z',
    )
    expect(() => buildUrl('/api/v1/boats/{boatId}', {})).toThrow('missing path parameter boatId')
  })

  it('urlFor builds links to operations (downloads, event streams)', () => {
    expect(urlFor('exportTracks', { params: { boatId: '7' }, query: { format: 'gpx', tracks: '1,2' } })).toBe(
      '/api/v1/boats/7/export?format=gpx&tracks=1%2C2',
    )
    expect(urlFor('dashboardEvents', { params: { boatId: '7' } })).toBe('/api/v1/boats/7/events')
  })
})

describe('api()', () => {
  it('GET with path parameters, parses JSON', async () => {
    const fetch = stubFetch(json(200, { id: '7', name: 'Blue Haven', signalkId: 'urn:x' }))
    const boat = await api('getBoat', { params: { boatId: '7' } })
    expect(boat.name).toBe('Blue Haven')
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('/api/v1/boats/7')
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin' })
    expect(init?.body).toBeUndefined()
  })

  it('JSON bodies are sent as application/json', async () => {
    const fetch = stubFetch(json(200, { user: { username: 'skipper' } }))
    await api('login', { body: { username: 'skipper', password: 'pw' } })
    const init = fetch.mock.calls[0]![1]!
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual({ username: 'skipper', password: 'pw' })
  })

  it('204 resolves with undefined', async () => {
    stubFetch(new Response(null, { status: 204 }))
    await expect(api('logout')).resolves.toBeUndefined()
  })

  it('error answers reject with ApiError (status, code, message)', async () => {
    stubFetch(json(404, { error: 'not_found', message: 'No such boat' }))
    const err = await api('getBoat', { params: { boatId: 'x' } }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 404, code: 'not_found', message: 'No such boat' })
  })

  it('non-JSON error pages still give an ApiError', async () => {
    stubFetch(new Response('<html>Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' }))
    await expect(api('listBoats')).rejects.toMatchObject({ status: 502, code: 'http_error', message: 'Bad Gateway' })
  })
})
