// Prepares the end-to-end test database before the server starts (Playwright `webServer`):
// creates it if needed, migrates, empties it, and adds one user and one boat.
// Runs from the repository root.
import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { E2E } from './data.ts'

const url = new URL(process.env.DATABASE_URL)
const name = decodeURIComponent(url.pathname.slice(1))
const admin = new URL(url)
admin.pathname = '/postgres'

const client = new pg.Client({ connectionString: admin.toString() })
await client.connect()
const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
if (!rowCount) await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`)
await client.end()

const run = (args, input) =>
  execFileSync(process.execPath, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'], input })

run(['server/src/migrate-cli.ts'])

const db = new pg.Client({ connectionString: url.toString() })
await db.connect()
const { rows } = await db.query(
  `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('schema_migrations', 'spatial_ref_sys')`,
)
await db.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`)
await db.end()

run(['server/src/cli.ts', 'user', 'set-password', E2E.username], E2E.password)
run(['server/src/cli.ts', 'boat', 'add', E2E.boatId, '--name', E2E.boatName, '--user', E2E.username])
