import type pg from 'pg'
import type { Pool } from '../db.ts'
import { classifyPositions, DEFAULT_OUTLIER_PARAMS, type OutlierParams } from '../tracks/outliers.ts'

/**
 * Inserts records (ts already ISO UTC, values verbatim) of one batch; existing (boat, ts) pairs
 * and repeats are skipped. Returns how many were inserted. Typed columns are extracted from the
 * v1 value shapes; `data` keeps the values as they are.
 */
export async function insertRecords(
  client: pg.PoolClient,
  boatId: string,
  schemaVersion: number,
  batchId: string,
  records: Array<{ ts: string; values: Record<string, unknown> }>,
): Promise<number> {
  let inserted = 0
  for (let i = 0; i < records.length; i += 5000) {
    const r = await client.query(
      `INSERT INTO records (boat_id, ts, schema_version, data, position, sog, batch_id)
       SELECT $1, (r->>'ts')::timestamptz, $2, r->'values',
              CASE WHEN jsonb_typeof(r->'values'->'navigation.position') = 'object' THEN
                ST_SetSRID(ST_MakePoint((r->'values'->'navigation.position'->>'longitude')::float8,
                                        (r->'values'->'navigation.position'->>'latitude')::float8), 4326)::geography
              END,
              CASE WHEN jsonb_typeof(r->'values'->'navigation.speedOverGround') = 'number' THEN
                (r->'values'->>'navigation.speedOverGround')::float8
              END,
              $3
         FROM jsonb_array_elements($4::jsonb) AS r
       ON CONFLICT (boat_id, ts) DO NOTHING`,
      [boatId, schemaVersion, batchId, JSON.stringify(records.slice(i, i + 5000))],
    )
    inserted += r.rowCount ?? 0
  }
  return inserted
}

export interface BatchToStore {
  boatId: string
  apiKeyId: string
  sentAt: string
  schemaVersion: number
  /** `ts` already normalised to ISO 8601 UTC; `values` exactly as received. */
  records: Array<{ ts: string; values: Record<string, unknown> }>
}

export interface StoreResult {
  accepted: number
  duplicates: number
  batchId: string
}

/**
 * Stores a batch in one transaction: either every new record is stored (and the batch logged), or
 * nothing is. Records whose (boat, ts) already exists, including repeats within the batch, are
 * skipped and counted as duplicates.
 */
export async function storeBatch(
  pool: Pool,
  batch: BatchToStore,
  outliers: OutlierParams = DEFAULT_OUTLIER_PARAMS,
): Promise<StoreResult> {
  const timestamps = batch.records.map((r) => r.ts).sort()
  const client = await pool.connect()
  let result: StoreResult
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO ingest_batches
         (boat_id, api_key_id, sent_at, schema_version, record_count, accepted, duplicates, min_ts, max_ts)
       VALUES ($1, $2, $3, $4, $5, 0, 0, $6, $7)
       RETURNING id::text`,
      [
        batch.boatId,
        batch.apiKeyId,
        batch.sentAt,
        batch.schemaVersion,
        batch.records.length,
        timestamps[0],
        timestamps[timestamps.length - 1],
      ],
    )
    const batchId = rows[0]!.id
    const accepted = await insertRecords(client, batch.boatId, batch.schemaVersion, batchId, batch.records)
    if (accepted > 0) {
      // GPS glitches are marked right away, so no view ever shows them
      await classifyPositions(client, batch.boatId, new Date(timestamps[0]!), new Date(timestamps.at(-1)!), outliers)
    }
    const duplicates = batch.records.length - accepted
    await client.query('UPDATE ingest_batches SET accepted = $2, duplicates = $3 WHERE id = $1', [
      batchId,
      accepted,
      duplicates,
    ])
    await client.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [batch.apiKeyId])
    await client.query('COMMIT')
    result = { accepted, duplicates, batchId }
  } catch (err) {
    // A client whose connection broke must not go back into the pool.
    const broken = await client.query('ROLLBACK').then(() => false, () => true)
    client.release(broken)
    throw err
  }
  client.release()
  return result
}
