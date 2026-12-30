import pg from 'pg'
import { createPool, type Pool } from '../../src/db.ts'
import { runMigrations } from '../../src/migrate.ts'

/**
 * Tests use their own database (default `tellwind_test` on the compose Postgres), created on demand.
 * Start it with `npm run db:up` from the repository root.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test'

let ready: Promise<Pool> | undefined

async function ensureDatabase(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL)
  const name = decodeURIComponent(url.pathname.slice(1))
  url.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000 })
  try {
    await admin.connect()
  } catch (err) {
    throw new Error(
      `Test database not reachable at ${url.host} (${(err as Error).message}). Run \`npm run db:up\` first.`,
    )
  }
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (!rowCount) await admin.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`)
  } finally {
    await admin.end()
  }
}

/** A migrated pool on the test database, shared within one test file. */
export function testPool(): Promise<Pool> {
  ready ??= (async () => {
    await ensureDatabase()
    const pool = createPool(TEST_DATABASE_URL)
    await runMigrations(pool)
    return pool
  })()
  return ready
}

/** Removes all data (boats, keys, batches, records, tracks, geocode cache, weather, users, sessions). */
export async function resetData(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE boats, api_keys, ingest_batches, records, tracks, geocode_cache, weather_observations, users, sessions, trips, share_links, hidden_ranges, maintenance, seamap_tiles, seascape_tiles, seascape_coverage, sounding_tiles, tide_squares, tide_levels, tide_means, current_squares, current_constants, waterway_sources, waterway_objects, waterway_closures, waterway_schedules, ship_routes RESTART IDENTITY CASCADE')
}
