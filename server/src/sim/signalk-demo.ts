import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createPool } from '../db.ts'
import { createKey, upsertBoat } from '../keys.ts'
import { ownerFor } from '../auth/users.ts'
import { runMigrations } from '../migrate.ts'

/**
 * `npm run demo:up`: runs Signal K with recorded sample data and the Tellwind Logger plugin in
 * Docker (docker-compose.dev.yml, profile "demo") and connects the plugin to the dev server:
 * reads the demo vessel's self id, creates an API key for it, writes the plugin config.
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const KEY_LABEL = 'signalk-demo'
const SIGNALK = 'http://127.0.0.1:3300'

function compose(args: string[], input?: string): string {
  const r = spawnSync('docker', ['compose', '-f', 'docker-compose.dev.yml', '--profile', 'demo', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    ...(input !== undefined ? { input } : {}),
  })
  if (r.status !== 0) throw new Error(`docker compose ${args.join(' ')} failed:\n${r.stderr || r.stdout}`)
  return r.stdout
}

/** Waits until Signal K answers on its public discovery endpoint (no login needed). */
async function waitForSignalK(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      if ((await fetch(`${SIGNALK}/signalk`)).ok) return
    } catch {}
    if (Date.now() > deadline) throw new Error(`Signal K did not answer on ${SIGNALK} (see: docker compose -f docker-compose.dev.yml logs signalk)`)
    await new Promise((r) => setTimeout(r, 2000))
  }
}

/**
 * The demo vessel's self id. Signal K runs with security enabled, so its REST API needs a login;
 * the id is read from its config instead (baseDeltas.json: uuid, else MMSI), as `app.selfId` is.
 */
function selfId(): string {
  const raw = compose(['exec', '-T', 'signalk', 'cat', '/home/node/.signalk/baseDeltas.json'])
  const deltas = JSON.parse(raw) as Array<{ context: string; updates: Array<{ values: Array<{ path: string; value: unknown }> }> }>
  for (const d of deltas) {
    if (d.context !== 'vessels.self') continue
    for (const u of d.updates) {
      for (const v of u.values) {
        const value = v.value as { uuid?: string; mmsi?: string } | null
        if (v.path === '' && value?.uuid) return value.uuid
        if (v.path === '' && value?.mmsi) return `urn:mrn:imo:mmsi:${value.mmsi}`
      }
    }
  }
  throw new Error('no vessel uuid or MMSI in Signal K baseDeltas.json')
}

/** The first plugin release with upload contract 2.0.0 (schemaVersion 2), which this server needs. */
const MIN_PLUGIN = [0, 2, 0]

/** "0.1.3" older than [0, 2, 0]? Compares major, minor, patch in turn. */
export function olderThan(version: string, min: number[]): boolean {
  const v = version.split(/[.-]/).map(Number)
  for (let i = 0; i < min.length; i++) {
    const x = Number.isFinite(v[i]) ? v[i]! : 0
    if (x !== min[i]) return x < min[i]!
  }
  return false
}

/** Without --local-plugin the demo installs the npm release: it must speak schemaVersion 2. */
async function requirePublishedPlugin(): Promise<void> {
  let latest: string | undefined
  try {
    const res = await fetch('https://registry.npmjs.org/signalk-tellwind/latest', { headers: { Accept: 'application/json' } })
    latest = res.ok ? ((await res.json()) as { version?: string }).version : undefined
  } catch {
    return // offline: let npm in the container decide
  }
  if (latest !== undefined && olderThan(latest, MIN_PLUGIN)) {
    throw new Error(
      `signalk-tellwind ${latest} on npm sends schemaVersion 1, which this server no longer accepts.\n` +
        `Until plugin ${MIN_PLUGIN.join('.')} is published, use a local checkout:\n` +
        '  npm run demo:up -- --local-plugin ../signalk-tellwind',
    )
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'server-url': { type: 'string' },
      'local-plugin': { type: 'string' },
      interval: { type: 'string' },
    },
  })
  const serverUrl = values['server-url'] ?? `http://host.docker.internal:${process.env.PORT || 3000}`
  const interval = Number(values.interval ?? 1)
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL not set (copy .env.example to .env)')
  if (!values['local-plugin']) await requirePublishedPlugin()

  console.log('starting Signal K (first start installs the plugin, which takes a minute) …')
  compose(['up', '-d', 'signalk'])

  if (values['local-plugin']) {
    // a local checkout of signalk-tellwind instead of the npm release
    const dir = values['local-plugin']
    console.log(`packing plugin from ${dir} …`)
    const pack = spawnSync('npm', ['pack', '--pack-destination', '/tmp'], { cwd: dir, encoding: 'utf8' })
    if (pack.status !== 0) throw new Error(`npm pack failed:\n${pack.stderr}`)
    const tgz = `/tmp/${pack.stdout.trim().split('\n').pop()}`
    compose(['cp', tgz, 'signalk:/home/node/plugin.tgz'])
    compose(['exec', '-T', 'signalk', 'sh', '-c', 'cd /home/node/.signalk && npm install --omit=dev --no-audit --no-fund /home/node/plugin.tgz'])
  }

  await waitForSignalK(180_000)
  const boat = selfId()
  console.log(`Signal K demo vessel: ${boat}`)

  const pool = createPool(process.env.DATABASE_URL)
  let token: string
  try {
    await runMigrations(pool)
    // owned by the only web app user, if there is exactly one
    await upsertBoat(pool, boat, 'Signal K Demo', (await ownerFor(pool))?.id)
    await pool.query(
      `UPDATE api_keys SET revoked_at = now() WHERE revoked_at IS NULL AND label = $2
         AND boat_id = (SELECT id FROM boats WHERE signalk_id = $1)`,
      [boat, KEY_LABEL],
    )
    token = (await createKey(pool, boat, KEY_LABEL)).token
  } finally {
    await pool.end()
  }

  const config = { enabled: true, configuration: { serverUrl, apiKey: token, intervalMinutes: interval } }
  compose(
    ['exec', '-T', 'signalk', 'sh', '-c', 'mkdir -p plugin-config-data && cat > plugin-config-data/signalk-tellwind.json'],
    JSON.stringify(config, null, 2),
  )
  compose(['restart', 'signalk'])
  await waitForSignalK(120_000)

  console.log(`
Signal K demo is running:
  admin UI      http://localhost:3300  (Server → Plugin Config → Tellwind Logger shows the status line)
  uploads to    ${serverUrl}  every ${interval} min (start the dev server: npm run dev -w server)
  boat          ${boat} ("Signal K Demo")
Stop: npm run demo:down · start over with a new vessel: npm run demo:reset`)
}

if (import.meta.main) {
  main().catch((err: Error) => {
    console.error(`error: ${err.message}`)
    process.exitCode = 1
  })
}

