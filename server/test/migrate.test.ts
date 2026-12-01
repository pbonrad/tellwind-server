import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runMigrations } from '../src/migrate.ts'
import { testPool } from './helpers/db.ts'

describe('migrations', () => {
  afterAll(async () => (await testPool()).end())

  it('are applied once and PostGIS is available', async () => {
    const pool = await testPool()
    expect(await runMigrations(pool)).toEqual([]) // testPool() already migrated
    const { rows } = await pool.query("SELECT extname FROM pg_extension WHERE extname = 'postgis'")
    expect(rows).toHaveLength(1)
  })

  it('roll back a failing migration completely', async () => {
    const pool = await testPool()
    const dir = await mkdtemp(join(tmpdir(), 'tellwind-mig-'))
    await writeFile(join(dir, '9001_broken.sql'), 'CREATE TABLE mig_probe (id int); SELECT broken_syntax(;')
    await expect(runMigrations(pool, dir)).rejects.toThrow(/9001_broken\.sql/)
    const { rows } = await pool.query("SELECT to_regclass('mig_probe') AS t")
    expect(rows[0].t).toBeNull()
    const done = await pool.query("SELECT 1 FROM schema_migrations WHERE name = '9001_broken.sql'")
    expect(done.rowCount).toBe(0)
  })
})
