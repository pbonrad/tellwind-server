import type pg from 'pg'
import type { Pool } from '../db.ts'

/**
 * Runs `fn` in a transaction holding the boat's track lock, so track rebuilds (worker) and user
 * edits (merge, delete) of one boat never interleave.
 */
export async function withTrackLock<T>(pool: Pool, boatId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tellwind.tracks'), $1::int)", [boatId])
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
