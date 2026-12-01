import { loadConfig } from './config.ts'
import { createPool } from './db.ts'
import { runMigrations } from './migrate.ts'

const pool = createPool(loadConfig().databaseUrl)
try {
  const applied = await runMigrations(pool)
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date')
} finally {
  await pool.end()
}
