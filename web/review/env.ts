/**
 * A review server for the role reviews (`/role-review`, `.claude/agents/`), made from simulator data
 * only: never from a real boat or the dev database.
 *
 *   npm run build && npm run review:env [-- --route kiel-oslo --speed 20]
 *   npm run build && npm run review:env -- --state home [--online 20]
 *
 * Starts its own server (port 3500, database `tellwind_review` next to the test databases, simulated
 * weather), uploads last week's harbour hopping and yesterday's day trip, sets the boat's details and
 * home harbour, creates trips and share links (live, past, expired), then, with `--state underway`
 * (default), sails the Demo Boat live until stopped (Ctrl-C). With `--state home` the Demo Boat lies at
 * its home berth in Kiel instead, sending a still snapshot every minute for `--online` minutes
 * (moored, online), then nothing (offline about 6 minutes later), as an owner sees it from home.
 * Prints the address, the login and the share links. Needs `npm run db:up`.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import pg from 'pg'

const ROOT = resolve(import.meta.dirname, '../..')
const PORT = 3500
const BASE = `http://127.0.0.1:${PORT}`
/** Review-only login on a throwaway local database; not a secret. */
const USER = { name: 'reviewer', password: 'review-only-123' }

const { values: args } = parseArgs({
  options: {
    route: { type: 'string', default: 'kiel-oslo' }, // long enough to stay under way during a review
    speed: { type: 'string', default: '20' },
    state: { type: 'string', default: 'underway' }, // underway | home
    online: { type: 'string', default: '20' }, // home: minutes of uploads before the boat goes quiet
  },
})

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test')
dbUrl.pathname = '/tellwind_review'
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
  await c.query('DROP DATABASE IF EXISTS tellwind_review WITH (FORCE)')
  await c.query('CREATE DATABASE tellwind_review')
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

/** Boat details, home harbour (the Kiel berth), trips and share links. */
async function setUp(home: boolean) {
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
  // an expired link: one of the week's tracks, shared for an hour, then moved into the past
  const old = await call<{ id: string; url: string }>('POST', `/boats/${boatId}/tracks/${week[0]!.id}/shares`, {
    expiresAt: new Date(now + 3600_000).toISOString(),
    trackDetails: false,
  })
  await db.query("UPDATE share_links SET expires_at = now() - interval '1 day' WHERE id = $1", [old.id])
  await db.end()
  const path = (u: string) => BASE + new URL(u).pathname
  return { boatId, links: { live: path(live.url), past: path(past.url), expired: path(old.url) } }
}

async function main() {
  const home = args.state === 'home'
  if (!home && args.state !== 'underway') throw new Error(`--state must be underway or home, not ${args.state}`)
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
    const live = spawn(process.execPath, ['server/src/sim/cli.ts', ...simArgs], {
      cwd: ROOT,
      env,
      stdio: 'ignore',
    })
    procs.push(live)
    await sleep(home ? 5000 : 20_000) // under way: a track has begun; home: the first still snapshots are in
    const { boatId, links } = await setUp(home)
    const time = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    console.log(
      [
        '',
        'Tellwind review server (simulator data only)',
        `  app:            ${BASE}/  (dashboard ${BASE}/boats/${boatId})`,
        `  login:          ${USER.name} / ${USER.password}`,
        `  share, live:    ${links.live}`,
        `  share, past:    ${links.past}`,
        `  share, expired: ${links.expired}`,
        home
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
