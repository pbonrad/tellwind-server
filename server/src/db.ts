import pg from 'pg'

export type Pool = pg.Pool
export type PoolClient = pg.PoolClient

export function createPool(databaseUrl: string): Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5000 })
  // An idle client losing its connection (e.g. database restart) must not crash the process.
  pool.on('error', () => {})
  return pool
}
