/**
 * A review server for the role reviews (`/role-review`, `.claude/agents/`), made from simulator data
 * only: never from a real boat or the dev database.
 *
 *   npm run build && npm run review:env [-- --route kiel-oslo --speed 20]
 *   npm run build && npm run review:env -- --state home|offline [--online 20] [--port 3501]
 *
 * Starts its own server (port 3500, database `tellwind_review` next to the test databases, simulated
 * weather; another `--port` runs a second one beside it, database `tellwind_review_<port>`), uploads last week's harbour hopping and yesterday's day trip, sets the boat's details and
 * home harbour, creates trips (one planned from routes, with a gap) and share links (live, past, planned, expired), then, with `--state underway`
 * (default), sails the Demo Boat live until stopped (Ctrl-C). With `--state home` the Demo Boat lies at
 * its home berth in Kiel instead, sending a still snapshot every minute (moored, online), as an owner sees
 * it from home; with `--online` minutes it then goes quiet (offline about 6 minutes later). With
 * `--state offline` it has sent nothing since yesterday evening, at the same berth: offline at once, no
 * waiting. In both its next destination is Bagenkop.
 * Prints the address, the login and the share links. Needs `npm run db:up`.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import pg from 'pg'

const ROOT = resolve(import.meta.dirname, '../..')
/** Review-only login on a throwaway local database; not a secret. */
const USER = { name: 'reviewer', password: 'review-only-123' }

const { values: args } = parseArgs({
  options: {
    route: { type: 'string', default: 'kiel-oslo' }, // long enough to stay under way during a review
    speed: { type: 'string', default: '20' },
    state: { type: 'string', default: 'underway' }, // underway | home | offline
    online: { type: 'string', default: '720' }, // home: minutes of uploads before the boat goes quiet
    port: { type: 'string', default: '3500' }, // another port = another server beside it, with a database of its own
  },
})
const PORT = Number(args.port)
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('--port must be a number from 1024 to 65535')
const BASE = `http://127.0.0.1:${PORT}`
const DB = PORT === 3500 ? 'tellwind_review' : `tellwind_review_${PORT}`

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test')
dbUrl.pathname = `/${DB}`
const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: dbUrl.toString(), PORT: String(PORT), HOST: '127.0.0.1', LOG_LEVEL: 'warn' }
delete env.OPENWEATHERMAP_API_KEY // simulated weather and places, never real calls
delete env.OPEN_METEO_API_KEY
delete env.NOTIFY_URLS
delete env.PUBLIC_URL

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const node = (cliArgs: string[], input?: string) =>
  execFileSync(process.execPath, cliArgs, { cwd: ROOT, env, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'inherit'] })

async function freshDatabase() {
  const admin = new URL(dbUrl)
  admin.pathname = '/postgres'
  const c = new pg.Client({ connectionString: admin.toString() })
  await c.connect()
  await c.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
  await c.query(`CREATE DATABASE ${DB}`)
  await c.end()
  node(['server/src/migrate-cli.ts'])
  node(['server/src/cli.ts', 'user', 'set-password', USER.name], USER.password)
}

async function waitFor(url: string, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not up yet
    }
    await sleep(500)
  }
  throw new Error(`${url} did not come up`)
}

/** The Read API as the owner. */
async function ownerApi() {
  const res = await fetch(`${BASE}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ username: USER.name, password: USER.password }),
  })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  return async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers: { cookie, origin: BASE, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`)
    return (r.status === 204 ? undefined : await r.json()) as T
  }
}

type Track = { id: string; start: { ts: string }; end: { ts: string } }

const dayStart = (ms: number, end = false) => {
  const d = new Date(ms)
  d.setHours(end ? 23 : 0, end ? 59 : 0, 0, 0)
  return d.toISOString()
}

/** Boat details, home harbour (the Kiel berth), trips (one planned from routes), share links and, at home, a destination. */
async function setUp(home: boolean, offline: boolean) {
  const call = await ownerApi()
  const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
  const boatId = boats[0]!.id
  await call('PATCH', `/boats/${boatId}/details`, { model: 'Hallberg-Rassy 31', yearBuilt: 1985, homePort: 'Kiel', length: 9.4, beam: 3.18, draft: 1.5 })
  const db = new pg.Client({ connectionString: env.DATABASE_URL })
  await db.connect()
  await db.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography, home_set_at = now() WHERE id = $1', [boatId, 10.1483, 54.3288])

  const now = Date.now()
  const { tracks } = await call<{ tracks: Track[] }>(
    'GET',
    `/boats/${boatId}/tracks?from=${new Date(now - 30 * 864e5).toISOString()}&to=${new Date(now + 864e5).toISOString()}`,
  )
  const week = tracks.filter((t) => Date.parse(t.end.ts) < now - 36 * 3600_000)
  const weekTrip = await call<{ id: string }>('POST', `/boats/${boatId}/trips`, {
    title: 'Danish South Sea',
    description: 'A week of harbour hopping from Kiel: Marstal, Sønderborg, Bagenkop and back.',
    start: dayStart(Math.min(...week.map((t) => Date.parse(t.start.ts)))),
    end: dayStart(Math.max(...week.map((t) => Date.parse(t.end.ts))), true),
  })
  const passage = await call<{ id: string }>('POST', `/boats/${boatId}/trips`, {
    title: home ? 'Winter in Kiel' : 'Passage north',
    description: home ? 'She lies at her berth at home: have a look now and then.' : 'Under way now: follow along.',
    start: dayStart(now),
    end: dayStart(now + 7 * 864e5, true),
  })
  const live = await call<{ url: string }>('POST', `/boats/${boatId}/trips/${passage.id}/shares`, { expiresAt: null, trackDetails: true })
  const past = await call<{ url: string }>('POST', `/boats/${boatId}/trips/${weekTrip.id}/shares`, { expiresAt: null, trackDetails: true })
  // a trip planned from the simulator's routes, with a gap (Sønderborg to Bagenkop has no leg)
  const routeId = async (name: string) => {
    const { rows } = await db.query<{ id: string }>('SELECT id::text FROM planned_routes WHERE boat_id = $1 AND external_key LIKE $2', [boatId, `% ${name}`])
    if (!rows[0]) throw new Error(`no simulated route ${name}`)
    return rows[0].id
  }
  const planned = await call<{ id: string }>('POST', `/boats/${boatId}/trips`, {
    title: 'Summer sail',
    description: 'Out to Marstal and Sønderborg, home by way of Bagenkop.',
    start: dayStart(now + 180 * 864e5),
    end: dayStart(now + 190 * 864e5, true),
  })
  const legs = []
  for (const name of ['kiel-laboe', 'laboe-marstal', 'marstal-sonderborg', 'bagenkop-kiel']) legs.push({ routeId: await routeId(name), reverse: false })
  await call('PUT', `/boats/${boatId}/trips/${planned.id}/legs`, { legs })
  const plan = await call<{ url: string }>('POST', `/boats/${boatId}/trips/${planned.id}/shares`, { expiresAt: null, trackDetails: true, showPlan: true })
  if (home) await call('PUT', `/boats/${boatId}/destination`, { routeId: await routeId('bagenkop-kiel'), reverse: true })
  if (offline) {
    // "last seen" is the time of the upload, which was just now: back to when the boat recorded it
    await db.query('UPDATE ingest_batches b SET received_at = (SELECT max(ts) FROM records r WHERE r.batch_id = b.id) WHERE boat_id = $1 AND EXISTS (SELECT 1 FROM records r WHERE r.batch_id = b.id)', [boatId])
    await db.query('UPDATE api_keys SET last_used_at = (SELECT max(ts) FROM records WHERE boat_id = $1) WHERE boat_id = $1', [boatId])
  }
  // an expired link: one of the week's tracks, shared for an hour, then moved into the past
  const old = await call<{ id: string; url: string }>('POST', `/boats/${boatId}/tracks/${week[0]!.id}/shares`, {
    expiresAt: new Date(now + 3600_000).toISOString(),
    trackDetails: false,
  })
  await db.query("UPDATE share_links SET expires_at = now() - interval '1 day' WHERE id = $1", [old.id])
  await db.end()
  const path = (u: string) => BASE + new URL(u).pathname
  return { boatId, links: { live: path(live.url), past: path(past.url), planned: path(plan.url), expired: path(old.url) } }
}

async function main() {
  const offline = args.state === 'offline'
  const home = offline || args.state === 'home'
  if (!home && args.state !== 'underway') throw new Error(`--state must be underway, home or offline, not ${args.state}`)
  const online = Number(args.online)
  if (!(online > 0)) throw new Error('--online must be a number of minutes > 0')
  await freshDatabase()
  const procs: ChildProcess[] = []
  const stop = () => {
    for (const p of procs) p.kill('SIGINT')
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const server = spawn(process.execPath, ['server/src/main.ts'], { cwd: ROOT, env: { ...env, SIMULATED_WEATHER: 'true' }, stdio: 'inherit' })
  procs.push(server)
  try {
    await waitFor(`${BASE}/readyz`)
    node(['server/src/sim/cli.ts', 'week', '--url', BASE])
    node(['server/src/sim/cli.ts', 'day-trip', '--url', BASE])
    await sleep(6000) // tracks and place names
    const simArgs = home
      ? ['moored', '--url', BASE, '--harbour', 'kiel', '--minutes', String(online)]
      : ['live', '--url', BASE, '--route', args.route, '--speed', args.speed]
    const quietAt = new Date(Date.now() + online * 60_000)
    if (!offline) {
      procs.push(spawn(process.execPath, ['server/src/sim/cli.ts', ...simArgs], { cwd: ROOT, env, stdio: 'ignore' }))
      await sleep(home ? 5000 : 20_000) // under way: a track has begun; home: the first still snapshots are in
    }
    const { boatId, links } = await setUp(home, offline)
    const time = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    console.log(
      [
        '',
        'Tellwind review server (simulator data only)',
        `  app:            ${BASE}/  (dashboard ${BASE}/boats/${boatId})`,
        `  login:          ${USER.name} / ${USER.password}`,
        `  share, live:    ${links.live}`,
        `  share, past:    ${links.past}`,
        `  share, planned: ${links.planned}`,
        `  share, expired: ${links.expired}`,
        offline
          ? '  offline:        at the Kiel berth, nothing sent since yesterday evening (server runs until Ctrl-C)'
          : home
          ? `  at home:        moored at the Kiel berth, online until ${time(quietAt)}, offline from about ${time(new Date(quietAt.getTime() + 7 * 60_000))} (server runs until Ctrl-C)`
          : `  sailing live:   ${args.route} at ${args.speed}× until stopped (Ctrl-C)`,
        'READY',
        '',
      ].join('\n'),
    )
    await new Promise<void>((done) => server.on('exit', () => done()))
  } finally {
    stop()
  }
}

await main()
