import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.ts'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { searchesAtOnce, Suggester, type SuggestJob, type SuggesterOptions } from '../src/routing/suggester.ts'
import { call, login } from './helpers/api.ts'
import { resetData, TEST_DATABASE_URL, testPool } from './helpers/db.ts'
import { startServer } from './helpers/server.ts'

/** Suggested routes through the API and their thread, on the real tiles around Enkhuizen and Kornwerderzand (test/fixtures). */
const FIXTURES = { databaseUrl: TEST_DATABASE_URL, seascapeUrl: new URL('./fixtures/seascape', import.meta.url).href, seamapUrl: new URL('./fixtures/seamap', import.meta.url).href }
const PATH = '/api/v1/boats/{boatId}/routes/suggest'
const place = ([longitude, latitude]: [number, number]) => ({ longitude, latitude })
const KORNWERDERZAND: [number, number] = [5.33, 53.06]
const SOUTH: [number, number] = [5.3, 52.98]

type Answer = { status: string; draft: number; moved: { start: number; end: number }; routes: { kind: string; coordinates: number[][]; distance: number; clearOfRocks: number | null; depths: { status: string; tooShallow: number } }[] }

let pool: Pool
let boatId: string
const running: { close: () => unknown }[] = []

const start = async (opts: Partial<SuggesterOptions> = {}, wayCheckMs = 30_000, on = true) => {
  const suggester = new Suggester({ ...FIXTURES, ...opts })
  const { app, url } = await startServer(pool, {}, false, undefined, { wayCheckMs, ...(on ? { suggester } : {}) })
  running.push(app, suggester)
  const cookie = await login(url, pool)
  const ask = (from = KORNWERDERZAND, to = SOUTH) => call(url, PATH, { method: 'POST', cookie, params: { boatId }, body: { from: place(from), to: place(to) } })
  /** Again until it is done, as the web app does: after a second it answers with each new line. */
  const askOut = async (from = KORNWERDERZAND, to = SOUTH) => {
    for (;;) {
      const res = await ask(from, to)
      if ((res.body as Answer).status !== 'pending') return res
    }
  }
  return { url, cookie, ask, askOut, suggester }
}

/** Asked again until it is done. */
const done = async (suggester: Suggester, job: SuggestJob) => {
  for (;;) {
    const found = await suggester.ask(job, 30_000)
    if (found === 'busy' || !('pending' in found)) return found
  }
}

beforeAll(async () => {
  pool = await testPool()
})
beforeEach(async () => {
  await resetData(pool)
  boatId = (await upsertBoat(pool, 'urn:mrn:imo:mmsi:244000001', 'Blue Haven')).id
  await pool.query(`UPDATE boats SET details = '{"draft": 1.9}' WHERE id = $1`, [boatId])
})
afterEach(async () => {
  for (const r of running.splice(0)) await r.close()
})

describe('suggested routes: API and thread (0.33)', () => {
  it('a route between two places in open water, from exactly there to exactly there, with its depths', async () => {
    const { askOut, url, cookie } = await start()
    const res = await askOut()
    const found = res.body as Answer
    expect(res.status).toBe(200)
    expect(found).toMatchObject({ status: 'ok', draft: 1.9, moved: { start: 0, end: 0 } })
    expect(found.routes).toHaveLength(1)
    const [route] = found.routes
    expect(route).toMatchObject({ kind: 'recommended', depths: { status: 'ready', tooShallow: 0 } })
    expect(route!.coordinates[0]).toEqual(KORNWERDERZAND)
    expect(route!.coordinates.at(-1)).toEqual(SOUTH)
    expect(route!.distance).toBeGreaterThan(9000)
    expect(route!.distance).toBeLessThan(10_000)
    expect((await pool.query('SELECT 1 FROM planned_routes')).rowCount).toBe(0)
    expect((await call(url, '/api/v1/session', { cookie })).body).toMatchObject({ suggestRoutes: true })
  })

  it('through the lock and under the bridge that opens at Kornwerderzand; a boat without a height is told so (0.34)', async () => {
    const north: [number, number] = [5.333, 53.0795]
    await pool.query(`UPDATE boats SET details = '{"draft": 1.9, "airHeight": 17, "beam": 3.8}' WHERE id = $1`, [boatId])
    const { askOut } = await start()
    const found = (await askOut(north, SOUTH)).body as { airHeight: number | null; blockers: unknown[]; routes: { coordinates: number[][]; passes: { locks: { name: string }[]; bridges: { name: string; verdict: string }[] } }[] }
    expect(found).toMatchObject({ airHeight: 17, blockers: [] })
    expect(found.routes[0]!.passes.locks).toHaveLength(1)
    expect(found.routes[0]!.passes.bridges).toMatchObject([{ name: expect.stringContaining('Kornwerderzand'), verdict: 'mustOpen', clearance: 5.15 }])
    // the canal's line without a point every few metres
    expect(found.routes[0]!.coordinates.length).toBeLessThan(60)
    await pool.query(`UPDATE boats SET details = '{"draft": 1.9}' WHERE id = $1`, [boatId])
    expect((await askOut(north, SOUTH)).body).toMatchObject({ airHeight: null, routes: [{ passes: { bridges: [] } }] })
  })

  it('one still searching answers pending; asked again it goes on instead of starting anew', async () => {
    const { ask, suggester } = await start({}, 1)
    expect((await ask()).body).toMatchObject({ status: 'pending', routes: [] })
    const found = await done(suggester, { from: KORNWERDERZAND, to: SOUTH, draft: 1.9, airHeight: null, beam: null, speed: 2.5 })
    expect(found).toMatchObject({ status: 'ok' })
    expect((await ask()).body).toMatchObject({ status: 'ok' })
  })

  it('one search says the way it has so far, before it is done (owner, 2026-12-31)', async () => {
    const { ask } = await start({}, 30_000)
    const seen: { step: string; line: number[][] | null }[] = []
    let found: Answer & { progress: (typeof seen)[number] | null }
    // through the lock: more than one round of searching, and longer than the first second without an answer
    const north: [number, number] = [5.333, 53.0795]
    do {
      found = (await ask(north, SOUTH)).body as typeof found
      if (found.progress) seen.push(found.progress)
    } while (found.status === 'pending')
    expect(found).toMatchObject({ status: 'ok', progress: null })
    expect(seen.length).toBeGreaterThan(0)
    for (const { step, line } of seen) {
      expect(step).toBe('search')
      // the way the route goes, not the one it was looked for
      expect(line!.at(-1)).toEqual(SOUTH)
      expect(line![0]).toEqual(found.routes[0]!.coordinates[0])
    }
  })

  it('needs the draft, two places and the switch; strangers get nothing', async () => {
    const { ask, url } = await start()
    expect((await call(url, PATH, { method: 'POST', params: { boatId }, body: {} })).status).toBe(401)
    expect(await ask(SOUTH, SOUTH)).toMatchObject({ status: 422 })
    expect((await ask([5.3, 52.98], [12, 60])).body).toMatchObject({ status: 'too_far', routes: [] })
    await pool.query(`UPDATE boats SET details = '{}'`)
    expect(await ask()).toMatchObject({ status: 422, body: { error: 'no_draft' } })
    const off = await start({}, 1000, false)
    expect((await off.ask()).status).toBe(404)
    expect((await call(off.url, '/api/v1/session', { cookie: off.cookie })).body).toMatchObject({ suggestRoutes: false })
  })

  it('a search that takes too long or breaks answers 503, and the next one starts again', async () => {
    const slow = await start({ limitMs: 1 })
    expect((await slow.ask()).status).toBe(503)
    expect((await slow.ask()).status).toBe(503)
    const broken = await start({ databaseUrl: 'postgres://nobody:wrong@127.0.0.1:1/none' })
    expect((await broken.ask()).status).toBe(503)
  })

  it('one at a time, few waiting; those nobody waits for are dropped', async () => {
    const { suggester } = await start({ forgottenMs: 100 })
    const job = (i: number) => ({ from: KORNWERDERZAND, to: [5.3, 52.98 + i / 1000] as [number, number], draft: 1.9, airHeight: null, beam: null, speed: 2.5 })
    const first = await Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) => suggester.ask(job(i), 1)))
    expect(first).toEqual([...Array.from({ length: 6 }, () => ({ pending: null })), 'busy'])
    await new Promise((resolve) => setTimeout(resolve, 400))
    // all forgotten: this one's turn comes at once
    expect(await done(suggester, job(6))).toMatchObject({ status: 'ok' })
  })

  it('a passage too long for one search is worked out in parts and says how far it is', async () => {
    // the same two places, the limit made too small for them
    const { ask, suggester } = await start({ mostCells: 1000, atOnce: 2 }, 1)
    expect((await ask()).body).toMatchObject({ status: 'pending', progress: { step: 'plan', done: 0, of: 1, line: null }, routes: [] })
    const job = { from: KORNWERDERZAND, to: SOUTH, draft: 1.9, airHeight: null, beam: null, speed: 2.5 }
    // another search goes before parts still waiting
    expect(await done(suggester, { ...job, to: [5.3, 52.985] })).toMatchObject({ status: 'ok' })
    const again = await start({ mostCells: 1000 })
    const steps: string[] = []
    const lines: number[][][] = []
    let found: Answer & { progress: { step: string; line: number[][] | null } | null }
    // it answers as soon as there is something new to say
    do {
      found = (await again.ask()).body as typeof found
      if (found.progress) steps.push(found.progress.step)
      if (found.progress?.line) lines.push(found.progress.line)
    } while (found.status === 'pending')
    expect(steps.length).toBeGreaterThan(0)
    // the way so far comes with it (owner, 2026-12-31)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.at(-1)!.length).toBeGreaterThan(1)
    expect(found).toMatchObject({ status: 'ok', progress: null, moved: { start: 0, end: 0 }, routes: [{ kind: 'recommended', depths: { status: 'ready', tooShallow: 0 } }] })
    expect(found.routes[0]!.coordinates[0]).toEqual(KORNWERDERZAND)
    expect(found.routes[0]!.coordinates.at(-1)).toEqual(SOUTH)
  })

  it('one search that takes too long and cannot be split fails (in parts: suggester-parts.test.ts)', async () => {
    const { suggester } = await start({ wholeMs: 1 })
    const job = { from: KORNWERDERZAND, to: SOUTH, draft: 1.9, airHeight: null, beam: null, speed: 2.5 }
    await expect(done(suggester, job)).rejects.toThrow('took too long')
  })

  it('so many at a time as the machine has room for, or as asked', () => {
    const GB = 1024 ** 3
    expect([searchesAtOnce(8, 16 * GB), searchesAtOnce(8, 4 * GB), searchesAtOnce(2, 16 * GB), searchesAtOnce(1, GB)]).toEqual([3, 2, 1, 1])
    const env = { DATABASE_URL: 'postgres://x' }
    expect([loadConfig(env), loadConfig({ ...env, ROUTING_AT_ONCE: '0' }), loadConfig({ ...env, ROUTING_AT_ONCE: '2' })].map((c) => c.routingAtOnce)).toEqual([null, null, 2])
  })

  it('under `node --watch` (npm run dev), where Node sends messages of its own from the thread', async () => {
    process.env.WATCH_REPORT_DEPENDENCIES = '1' // what --watch sets
    try {
      const { askOut } = await start()
      expect(await askOut()).toMatchObject({ status: 200, body: { status: 'ok' } })
    } finally {
      delete process.env.WATCH_REPORT_DEPENDENCIES
    }
  })

  it('off unless asked for', () => {
    const env = { DATABASE_URL: 'postgres://x' }
    expect(loadConfig(env).routingEnabled).toBe(false)
    expect(loadConfig({ ...env, ROUTING_ENABLED: 'true' }).routingEnabled).toBe(true)
  })
})
