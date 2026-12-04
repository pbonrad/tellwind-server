import type { Pool } from '../db.ts'
import { DENSE_MIN_INTERVAL, MIN_DERIVE_GAP_SECONDS, pointRecord } from '../import/prepare.ts'
import { storeBatch } from '../ingest/store.ts'
import { haversine } from '../tracks/geo.ts'
import type { OutlierParams } from '../tracks/outliers.ts'
import type { AuthenticatedPhone, Fix } from './phones.ts'

/** Earliest accepted fix (older = a clock never set), and how far ahead of the server's clock. */
const MIN_TS = Date.UTC(2000, 0, 1)
const MAX_AHEAD_MS = 24 * 3600_000

export type ReceiveResult = 'stored' | 'duplicate' | 'too_fast' | 'thinned' | 'invalid'

export interface ReceiveOptions {
  /**
   * GPS glitch detection. Its speed limit (MAX_SPEED_KN) also drops fixes faster than that from
   * the phone's previous one: not on the boat (a car, a train). Jumps within `slack` never count.
   */
  outliers: OutlierParams
  now?: number
}

// one fix per phone at a time: each builds on the phone's previous one (last_fix)
const queues = new Map<string, Promise<unknown>>()

/**
 * Stores one position from a phone, like a one-record upload of its own (ingest batch, GPS
 * glitch check, live dashboards and tracks via the caller):
 * - dropped when faster than a boat from the phone's previous fix (the phone left the boat), or
 *   within DENSE_MIN_INTERVAL of the last stored one (GPS jitter would look like speed);
 * - otherwise one record covering the stretch from the last stored fix, SOG and COG derived from
 *   the two positions as for imports (`pointRecord`); speeds the apps report are not used.
 */
export function receiveFix(pool: Pool, phone: AuthenticatedPhone, fix: Fix, opts: ReceiveOptions): Promise<ReceiveResult> {
  const previous = queues.get(phone.keyId) ?? Promise.resolve()
  const run = previous.then(() => receive(pool, phone.keyId, phone.boatId, fix, opts))
  const settled = run.catch(() => undefined)
  queues.set(phone.keyId, settled)
  void settled.then(() => {
    if (queues.get(phone.keyId) === settled) queues.delete(phone.keyId)
  })
  return run
}

async function receive(pool: Pool, keyId: string, boatId: string, fix: Fix, opts: ReceiveOptions): Promise<ReceiveResult> {
  const now = opts.now ?? Date.now()
  if (
    !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon) || Math.abs(fix.lat) > 90 || Math.abs(fix.lon) > 180 ||
    (fix.lat === 0 && fix.lon === 0) || !(fix.ts >= MIN_TS) || fix.ts > now + MAX_AHEAD_MS
  ) {
    return 'invalid'
  }
  // read again inside the queue: the previous fix of this phone may just have been stored
  const { rows } = await pool.query<{ last_fix: { received?: Fix; kept?: Fix } | null }>('SELECT last_fix FROM api_keys WHERE id = $1', [keyId])
  const last = rows[0]?.last_fix ?? {}
  const save = (next: { received?: Fix; kept?: Fix }) =>
    pool.query('UPDATE api_keys SET last_fix = $2, last_used_at = now() WHERE id = $1', [keyId, JSON.stringify(next)])

  // resent from the app's offline buffer, or older than what we have
  if (last.kept && fix.ts <= last.kept.ts) {
    await save(last)
    return 'duplicate'
  }
  const tooFast = (from: Fix) => {
    const metres = haversine(from, fix)
    return metres > opts.outliers.slack && metres / ((fix.ts - from.ts) / 1000) > opts.outliers.maxSpeed
  }
  if (last.received && fix.ts > last.received.ts && tooFast(last.received)) {
    await save({ ...last, received: fix })
    return 'too_fast'
  }
  if (last.kept && fix.ts - last.kept.ts < DENSE_MIN_INTERVAL * 1000) {
    await save({ ...last, received: fix })
    return 'thinned'
  }

  // back after dropped fixes far away (a drive): a fresh start, no speed across the drive
  const record = pointRecord(fix, last.kept && !tooFast(last.kept) ? last.kept : undefined, MIN_DERIVE_GAP_SECONDS)
  await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date(now).toISOString(), records: [record] }, opts.outliers)
  await save({ received: fix, kept: fix })
  return 'stored'
}
