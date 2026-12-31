import type { FastifyInstance } from 'fastify'
import { Writable } from 'node:stream'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { SimulatedWeather } from '../src/sim/fake-weather.ts'
import { KNOT } from '../src/tracks/params.ts'
import { call, login, USER } from './helpers/api.ts'
import { resetData, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'
import { rec } from './helpers/voyage.ts'

const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000f1'
const MODERN = '2026-07-28'
const DAY = 24 * 3600_000
const daysAgo = (d: number) => new Date(Date.now() - d * DAY)

/** The 54th second of a minute is no latitude. */
const withoutTimes = (text: string) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '')

describe('MCP: an AI assistant asks about the boat', () => {
  let pool: Pool
  let app: FastifyInstance
  let url: string
  let cookie: string
  let boatId: string
  let token: string
  let plugin: { token: string; key: { id: string } }
  let logs = ''

  beforeAll(async () => {
    pool = await testPool()
    const sink = new Writable({ write: (chunk, _e, done) => ((logs += String(chunk)), done()) })
    const server = await startServer(pool, {}, sink, undefined, {
      weather: new SimulatedWeather(),
      geocoder: { reverse: async () => ({ place: { name: 'Kiel', country: 'DE' }, raw: {} }) },
    })
    app = server.app
    url = server.url
  })
  afterAll(async () => {
    await app.close()
    await pool.end()
  })
  beforeEach(async () => {
    logs = ''
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    await pool.query("UPDATE boats SET name = 'Blue Haven' WHERE id = $1", [boatId])
    plugin = await createKey(pool, BOAT)
    cookie = await login(url, pool)
    token = await newKey()
  })

  const key = (method: string, kind = 'mcp') => call(url, `/api/v1/boats/{boatId}/${kind}-key`, { cookie, method, params: { boatId } })
  const newKey = async (kind = 'mcp') => ((await key('POST', kind)).body as { token: string }).token

  /** One JSON-RPC request; older clients get the answer as an event of a stream that ends with it. */
  const rpc = async (method: string, params: Record<string, unknown> = {}, o: { era?: 'modern' | 'legacy'; token?: string | undefined; headers?: Record<string, string>; notify?: boolean } = {}) => {
    const modern = o.era !== 'legacy'
    const bearer = 'token' in o ? o.token : token
    const res = await call(url, '/api/v1/mcp', {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        'mcp-protocol-version': modern ? MODERN : '2025-06-18',
        ...(modern ? { 'mcp-method': method, ...(params['name'] ? { 'mcp-name': String(params['name']) } : {}) } : {}),
        ...o.headers,
      },
      body: {
        jsonrpc: '2.0',
        ...(o.notify ? {} : { id: 1 }),
        method,
        params: modern
          ? { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } }
          : params,
      },
    })
    const event = typeof res.body === 'string' ? /^data: (\{.*)$/m.exec(res.body)?.[1] : undefined
    const body = (event ? JSON.parse(event) : res.body) as any
    return { status: res.status, headers: res.headers, body, result: body?.result }
  }
  const tool = async (name: string, args: Record<string, unknown> = {}, era: 'modern' | 'legacy' = 'modern') => {
    const { result, body } = await rpc('tools/call', { name, arguments: args }, { era })
    expect(result, JSON.stringify(body)).toBeDefined()
    return { error: result.isError === true, texts: result.content.map((c: { text: string }) => c.text) as string[] }
  }
  const tracks = async (args: Record<string, unknown> = {}) => JSON.parse((await tool('list_tracks', args)).texts[0]!)

  const addTrack = (start: Date, nm: number, end = 'Marstal', id = boatId, ended = true) =>
    pool.query(
      `INSERT INTO tracks (boat_id, start_ts, end_ts, geom, point_count, distance_m, max_sog, start_position, end_position, start_place, end_place, ended, description)
       VALUES ($1, $2::timestamptz, $2::timestamptz + interval '2 hours', 'LINESTRING(10.1234 54.4321, 10.5678 54.8765)', 2, $3, 4, 'POINT(10.1234 54.4321)', 'POINT(10.5678 54.8765)',
               '{"name":"Kiel","country":"DE"}', jsonb_build_object('name', $4::text, 'country', 'DK'), $5, 'With Anna')`,
      [id, start, nm * 1852, end, ended],
    )

  it.each(['modern', 'legacy'] as const)('a %s client finds two read-only tools and asks for the status', async (era) => {
    if (era === 'legacy') {
      const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } }, { era })
      expect(hello.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'tellwind' }, instructions: expect.stringContaining('never for navigation') })
      expect((await rpc('notifications/initialized', {}, { era, notify: true })).status).toBe(202)
    } else {
      expect((await rpc('server/discover')).result).toMatchObject({ instructions: expect.stringContaining('never for navigation') })
    }
    const { result } = await rpc('tools/list', {}, { era })
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual(['get_boat_status', 'list_tracks'])
    for (const t of result.tools) expect(t.annotations.readOnlyHint).toBe(true)

    const ts = new Date(Date.now() - 60_000)
    ts.setUTCMilliseconds(0)
    await storeBatch(pool, {
      boatId,
      apiKeyId: plugin.key.id,
      sentAt: new Date().toISOString(),
      records: [rec(ts.toISOString(), { 'navigation.position': { latitude: 54.4321, longitude: 10.1234 }, 'navigation.speedOverGround': 0 * KNOT })],
    })
    const { texts, error } = await tool('get_boat_status', {}, era)
    expect(error).toBe(false)
    expect(texts[0]).toMatch(/^Blue Haven: moored in Kiel\. Wind /)
    expect(JSON.parse(texts[1]!)).toMatchObject({ boat: 'Blue Haven', state: 'moored', title: 'Moored in Kiel', asOf: ts.toISOString() })
    expect(withoutTimes(texts.join())).not.toMatch(/latitude|longitude|54\.4|10\.1234/)
  })

  it('tracks: the last 30 days, places and numbers, never a position', async () => {
    await addTrack(daysAgo(3), 12)
    await addTrack(daysAgo(40), 30)
    const answer = await tracks()
    expect(answer.totals).toEqual({ tracks: 1, distanceNm: 12, hours: 2, engine: null })
    expect(answer.tracks).toEqual([
      {
        start: { time: expect.any(String), place: 'Kiel', country: 'DE', homeHarbour: false },
        end: { time: expect.any(String), place: 'Marstal', country: 'DK', homeHarbour: false },
        underWay: false,
        distanceNm: 12,
        hours: 2,
        averageSpeedKn: 6,
        topSpeedKn: 7.8,
        trueWindKn: null,
        engine: null,
        level: null,
        sailIndexPercent: null,
        description: 'With Anna',
      },
    ])
    expect(withoutTimes(JSON.stringify(answer))).not.toMatch(/latitude|coordinates|geometry|position|54\.|10\.12/)
  })

  it('under way there is no end yet', async () => {
    await addTrack(new Date(Date.now() - 2 * 3600_000), 5, 'Laboe', boatId, false)
    expect((await tracks()).tracks[0]).toMatchObject({ underWay: true, end: null })
  })

  it('totals count what the list leaves out; a date as the end includes its day', async () => {
    for (const d of ['2026-06-01', '2026-06-02', '2026-06-03']) await addTrack(new Date(`${d}T10:00:00Z`), 10)
    const answer = await tracks({ from: '2026-06-01', to: '2026-06-02', limit: 1 })
    expect(answer.totals).toMatchObject({ tracks: 2, distanceNm: 20 })
    expect(answer.tracks).toHaveLength(1)
    expect(answer.tracks[0].start.time).toBe('2026-06-02T10:00:00.000Z')
    expect(answer.note).toContain('newest 1 of 2')
  })

  it('a place is looked for in all time, unless there are dates', async () => {
    await addTrack(daysAgo(700), 10, 'Ærøskøbing')
    await addTrack(daysAgo(5), 10, 'Ærøskøbing')
    await addTrack(daysAgo(4), 10)
    expect((await tracks({ place: 'ærøs' })).totals.tracks).toBe(2)
    expect((await tracks({ place: 'ærøs', from: daysAgo(10).toISOString() })).totals.tracks).toBe(1)
  })

  it('a wrong question gets an answer the assistant can use', async () => {
    for (const args of [{ from: 'last week' }, { from: '2026-06-02', to: '2026-05-01' }]) expect(await tool('list_tracks', args)).toMatchObject({ error: true, texts: [expect.stringMatching(/from/)] })
    const bad = await rpc('tools/call', { name: 'list_tracks', arguments: { limit: 5000 } })
    expect(bad.body.error ?? bad.result.isError).toBeTruthy()
  })

  it('only its own boat', async () => {
    const other = (await upsertBoat(pool, `${BOAT}-other`)).id
    await addTrack(daysAgo(2), 99, 'Elsewhere', other)
    expect((await tracks()).totals.tracks).toBe(0)
    expect((await rpc('tools/call', { name: 'list_tracks', arguments: { boatId: other } })).result?.content?.[0]?.text ?? '').not.toContain('Elsewhere')
  })

  it('only with a working key of this kind', async () => {
    const status = async (t: string | undefined) => (await rpc('tools/list', {}, { token: t })).status
    const refused = await rpc('tools/list', {}, { token: undefined })
    expect(refused.status).toBe(401)
    expect(refused.headers.get('www-authenticate')).toBe('Bearer')
    expect(await status(token)).toBe(200)
    for (const t of ['tw_nonsense', plugin.token, await newKey('widget'), await newKey('routes')]) expect(await status(t)).toBe(401)
    // and it opens nothing else
    const headers = { authorization: `Bearer ${token}` }
    expect((await call(url, '/api/v1/boat-status', { headers })).status).toBe(401)
    expect((await call(url, '/api/v1/route-upload', { method: 'POST', headers, body: '<gpx/>' })).status).toBe(401)
    expect((await fetch(`${url}/api/v1/ingest`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' })).status).toBe(401)

    const replaced = token
    token = await newKey()
    expect(await status(replaced)).toBe(401)
    await pool.query('UPDATE users SET disabled_at = now() WHERE username = $1', [USER])
    expect(await status(token)).toBe(401)
    await pool.query('UPDATE users SET disabled_at = NULL')
    expect(await status(token)).toBe(200)
    // no longer owner, nor crew
    await pool.query('UPDATE boats SET user_id = NULL WHERE id = $1', [boatId])
    expect(await status(token)).toBe(401)
  })

  it('no streams, no foreign pages, nothing large, no key in the log', async () => {
    const get = await call(url, '/api/v1/mcp')
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect((await fetch(`${url}/api/v1/mcp`, { method: 'DELETE' })).status).toBe(405)
    expect((await rpc('tools/list', {}, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect((await rpc('tools/list', { filler: 'x'.repeat(70_000) })).status).toBe(413)
    // a subscription would stay open for ever: refused at once
    expect((await rpc('subscriptions/listen', { notifications: { toolsListChanged: true } })).body.error).toBeDefined()
    await rpc('tools/list')
    expect(logs).toContain('/api/v1/mcp')
    expect(logs).not.toContain(token)
  })
})
