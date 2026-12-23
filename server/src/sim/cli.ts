import { parseArgs } from 'node:util'
import { createPool, type Pool } from '../db.ts'
import { clearBoatData } from '../boat-data.ts'
import { createKey, findBoat, upsertBoat } from '../keys.ts'
import { ownerFor } from '../auth/users.ts'
import { runMigrations } from '../migrate.ts'
import { sendBatch, uploadAll } from './client.ts'
import { SimulatedCourse } from './course.ts'
import { injectGlitches } from './glitches.ts'
import { HARBOURS, liveVoyage, mooredVoyage, ROUTES, SCENARIOS } from './scenarios.ts'
import { avgOf } from '../records.ts'
import { trySetDestination } from '../planned/destination.ts'
import { saveRoutes } from '../planned/routes.ts'

export const DEMO_BOAT = 'urn:mrn:signalk:uuid:00000000-0000-4000-8000-00000000de00'
const SIM_KEY_LABEL = 'simulator'
/** The creator of the Demo Boat's planned routes. */
const SIM_CREATOR = 'Tellwind simulator'

const USAGE = `Tellwind simulator: sends plugin-like uploads to a Tellwind server, for testing without a boat.

  simulate list                          scenarios and routes
  simulate <scenario> [--from YYYY-MM-DD] upload a scenario in the past (like a plugin catching up)
  simulate live [--route <name>] [--speed <x>] [--knots <kn>]
                                          sail a route now, bound for its end (the Demo Boat has every
                                          route as a planned route); one record per interval of simulated time,
                                          sent as that time arrives, sped up by --speed (default 60:
                                          a 1-minute snapshot every second). The simulated clock runs ahead
                                          of the real one, so timestamps lie in the future when --speed > 1.
                                          The instruments follow the route; Send to instruments and Stop work.
  simulate moored [--harbour <name>] [--minutes <n>] [--speed <x>]
                                          lie at a berth from now on (default kiel, 60 minutes, --speed 1:
                                          real time), so the boat is online and moored; offline once it ends.

Options:
  --url <url>        server (default http://127.0.0.1:$PORT or :3000)
  --boat <id>        Signal K self id (default: the Demo Boat ${DEMO_BOAT})
  --user <name>      web app user who owns a boat the simulator creates (default: the only user)
  --key <api key>    use this key; otherwise a simulator key is created through DATABASE_URL
  --reset            delete the boat and all its data first (only boats without real plugin keys)
  --interval <min>   minutes per record (default 5, like the plugin; live: 1)
  --seed <n>         seed for instrument values (default 1)
  --glitches <n>     n GPS glitches: positions 6–15 km off course (to see the outlier detection)

Data goes through the normal upload path: tracks, places and live dashboards follow automatically.
Weather comes from the server: past scenarios from the weather history, live runs the current weather
(Open-Meteo, or test data with SIMULATED_WEATHER).`

type Out = (line: string) => void

/** Ensures the boat and a fresh simulator key (older simulator keys of the boat are revoked). */
async function simulatorKey(pool: Pool, boat: string, reset: boolean, out: Out, user?: string): Promise<string> {
  if (reset) {
    const real = await pool.query(
      `SELECT count(*)::int AS n FROM api_keys k JOIN boats b ON b.id = k.boat_id
        WHERE b.signalk_id = $1 AND (k.label IS DISTINCT FROM $2)`,
      [boat, SIM_KEY_LABEL],
    )
    if (real.rows[0].n > 0) throw new Error(`refusing --reset: ${boat} has API keys that are not simulator keys (a real boat?)`)
    const existing = await findBoat(pool, boat)
    if (existing) {
      await clearBoatData(pool, existing.id, { keys: true }) // simulator keys only (checked above)
      out(`reset: deleted all data of ${boat} (the boat itself stays: same id and URLs)`)
    }
  }
  const owner = await ownerFor(pool, user)
  const created = await upsertBoat(pool, boat, boat === DEMO_BOAT ? 'Demo Boat' : undefined, owner?.id)
  if (!created.userId) out(`note: ${boat} belongs to no user, so the web app doesn't show it (use --user <name>)`)
  // the simulated starter battery shows the engine: detection on for the Demo Boat while none is set
  await pool.query(
    `UPDATE boats SET engine_battery = 'starter', engine_threshold = 13.3 WHERE id = $1 AND engine_battery IS NULL AND $2`,
    [created.id, boat === DEMO_BOAT],
  )
  await pool.query(
    `UPDATE api_keys SET revoked_at = now() WHERE revoked_at IS NULL AND label = $2
       AND boat_id = (SELECT id FROM boats WHERE signalk_id = $1)`,
    [boat, SIM_KEY_LABEL],
  )
  if (boat === DEMO_BOAT) await addRoutes(pool, created.id)
  return (await createKey(pool, boat, SIM_KEY_LABEL)).token
}

/** The simulator's routes as planned routes of the Demo Boat (once: a route already there stays as it is). */
async function addRoutes(pool: Pool, boatId: string): Promise<void> {
  await saveRoutes(
    pool,
    boatId,
    Object.entries(ROUTES).map(([name, r]) => ({
      creator: SIM_CREATOR,
      externalKey: `${SIM_CREATOR} ${name}`,
      coordinates: [r.from, ...r.via].map((p): [number, number] => [p.lon, p.lat]),
    })),
  )
}

/** What the Demo Boat's Signal K recorded before Tellwind was installed (0.29): found by "Look for tracks". */
function olderPassage(start: Date, seed: number): Array<[number, number, number]> {
  const day = 86_400_000
  const from = new Date(Math.floor(start.getTime() / day) * day - 60 * day + 9 * 3_600_000)
  return liveVoyage('kiel-laboe', from, { interval: 1, seed, knots: 5 }).map((r) => {
    const { latitude, longitude } = r.values['navigation.position'] as { latitude: number; longitude: number }
    return [Date.parse(r.ts), longitude, latitude]
  })
}

/** live: the route's end becomes the Demo Boat's destination, once its first position is stored. */
async function setLiveDestination(pool: Pool, boat: string, route: string, out: Out): Promise<void> {
  const { rows } = await pool.query<{ boat_id: string; id: string }>(
    `SELECT r.boat_id::text, r.id::text FROM planned_routes r JOIN boats b ON b.id = r.boat_id WHERE b.signalk_id = $1 AND r.external_key = $2`,
    [boat, `${SIM_CREATOR} ${route}`],
  )
  const found = rows[0]
  const problem = found ? await trySetDestination(pool, found.boat_id, found.id, false) : 'no route'
  out(problem ? `destination not set: ${problem}` : `destination: the end of ${route}`)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runSimulator(
  argv: string[],
  deps: { pool?: Pool; out?: Out; fetchFn?: typeof fetch; now?: () => Date; sleep?: (ms: number) => Promise<unknown> } = {},
): Promise<number> {
  const out = deps.out ?? console.log
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      boat: { type: 'string' },
      key: { type: 'string' },
      reset: { type: 'boolean' },
      user: { type: 'string' },
      from: { type: 'string' },
      route: { type: 'string' },
      speed: { type: 'string' },
      knots: { type: 'string' },
      interval: { type: 'string' },
      seed: { type: 'string' },
      glitches: { type: 'string' },
      harbour: { type: 'string' },
      minutes: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const command = positionals[0]
  if (values.help || !command) {
    out(USAGE)
    return values.help ? 0 : 1
  }
  if (command === 'list') {
    out('Scenarios (past):')
    for (const [name, s] of Object.entries(SCENARIOS)) out(`  ${name.padEnd(10)} ${s.description} (default: ${s.daysAgo} day(s) ago)`)
    out('Routes (live):')
    for (const name of Object.keys(ROUTES)) out(`  ${name}`)
    out(`Harbours (moored): ${Object.keys(HARBOURS).join(', ')}`)
    return 0
  }

  const moored = command === 'moored'
  const live = command === 'live' || moored
  const scenario = SCENARIOS[command]
  if (!live && !scenario) {
    out(`unknown scenario "${command}"; see: simulate list`)
    return 1
  }
  const url = values.url ?? `http://127.0.0.1:${process.env.PORT || 3000}`
  const boat = values.boat ?? DEMO_BOAT
  const interval = Number(values.interval ?? (live ? 1 : 5))
  const seed = Number(values.seed ?? 1)
  if (!(interval > 0) || !Number.isFinite(seed)) {
    out('--interval must be > 0, --seed a number')
    return 1
  }

  let key = values.key
  if (!key) {
    const pool = deps.pool ?? (process.env.DATABASE_URL ? createPool(process.env.DATABASE_URL) : undefined)
    if (!pool) {
      out('no --key given and DATABASE_URL not set: cannot create a simulator key')
      return 1
    }
    try {
      if (!deps.pool) await runMigrations(pool)
      key = await simulatorKey(pool, boat, values.reset ?? false, out, values.user)
    } finally {
      if (!deps.pool) await pool.end()
    }
  } else if (values.reset) {
    out('--reset needs database access (no --key)')
    return 1
  }

  const glitches = Number(values.glitches ?? 0)
  if (!Number.isInteger(glitches) || glitches < 0) {
    out('--glitches must be a whole number')
    return 1
  }
  const now = deps.now ?? (() => new Date())
  if (!live) {
    const today = new Date(Math.floor(now().getTime() / 86_400_000) * 86_400_000)
    const first = values.from ? new Date(`${values.from}T00:00:00Z`) : new Date(today.getTime() - scenario!.daysAgo * 86_400_000)
    if (Number.isNaN(first.getTime())) {
      out('--from must be YYYY-MM-DD')
      return 1
    }
    const records = scenario!.build(first, { interval, seed })
    const glitched = injectGlitches(records, glitches, seed)
    if (glitched.length) out(`GPS glitches at: ${glitched.map((i) => records[i]!.ts).join(', ')}`)
    out(`${command}: ${records.length} snapshots ${records[0]!.ts} … ${records.at(-1)!.ts} → ${url} as ${boat}`)
    const r = await uploadAll(url, key, boat, records, { ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) })
    out(`done: ${r.accepted} new, ${r.duplicates} already stored. Tracks, places and weather follow within seconds.`)
    return 0
  }

  const route = values.route ?? 'kiel-lighthouse-laboe'
  const harbour = values.harbour ?? 'kiel'
  if (moored && !(harbour in HARBOURS)) {
    out(`unknown harbour "${harbour}"; see: simulate list`)
    return 1
  }
  if (!moored && !ROUTES[route]) {
    out(`unknown route "${route}"; see: simulate list`)
    return 1
  }
  const speed = Number(values.speed ?? (moored ? 1 : 60))
  const minutes = Number(values.minutes ?? 60)
  const knots = Number(values.knots ?? 6)
  if (!(speed > 0) || !(knots > 0) || !(minutes > 0)) {
    out('--speed, --knots and --minutes must be > 0')
    return 1
  }
  const step = interval * 60_000
  const start = new Date(Math.floor(now().getTime() / step) * step)
  const records = moored
    ? mooredVoyage(harbour as keyof typeof HARBOURS, start, { interval, seed, minutes })
    : liveVoyage(route, start, { interval, seed, knots })
  const glitched = new Set(injectGlitches(records, glitches, seed))
  const t0 = Date.now()
  const wait = deps.sleep ?? sleep
  const course = moored ? null : new SimulatedCourse({ url, key, boat, fetchFn: deps.fetchFn, older: () => olderPassage(start, seed) })
  out(`${moored ? `moored: ${harbour}` : `live: ${route}`}, ${records.length} records, one every ${interval} min simulated = every ${((interval * 60) / speed).toFixed(1)} s → ${url}`)
  for (const [i, rec] of records.entries()) {
    const due = t0 + (Date.parse(rec.ts) - start.getTime()) / speed
    const delay = due - Date.now()
    if (delay > 0) await wait(delay)
    await sendBatch(url, key, boat, [rec], deps.fetchFn)
    if (i === 0 && !moored && !values.key && boat === DEMO_BOAT) {
      const pool = deps.pool ?? createPool(process.env.DATABASE_URL!)
      try {
        await setLiveDestination(pool, boat, route, out)
      } finally {
        if (!deps.pool) await pool.end()
      }
    }
    const pos = rec.values['navigation.position'] as { latitude: number; longitude: number }
    const sog = (avgOf(rec.values['navigation.speedOverGround']) ?? 0) / (1852 / 3600)
    if (!glitched.has(i)) await course?.step(pos, (sog * 1852) / 3600, i === records.length - 1)
    out(
      `${String(i + 1).padStart(4)}/${records.length} ${rec.ts}  ${pos.latitude.toFixed(4)}, ${pos.longitude.toFixed(4)}  ${sog.toFixed(1)} kn` +
        (glitched.has(i) ? '  (GPS glitch)' : ''),
    )
  }
  out('done')
  return 0
}

if (import.meta.main) {
  runSimulator(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (err: Error) => {
      console.error(`error: ${err.message}`)
      process.exitCode = 1
    },
  )
}
