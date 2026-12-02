import { gzipSync } from 'node:zlib'
import type { VoyageRecord } from './voyage.ts'
import { SCHEMA_VERSION } from '../records.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Uploads one batch like the Tellwind Logger plugin: gzip, Bearer key, schemaVersion 2. Waits and
 * retries on 429/503 (honouring Retry-After) and on network errors; throws on other errors.
 */
export async function sendBatch(
  serverUrl: string,
  apiKey: string,
  boatId: string,
  records: VoyageRecord[],
  fetchFn: typeof fetch = fetch,
): Promise<{ accepted: number; duplicates: number }> {
  const body = gzipSync(JSON.stringify({ schemaVersion: SCHEMA_VERSION, boatId, sentAt: new Date().toISOString(), records }))
  for (let attempt = 1; ; attempt++) {
    let res: Response
    try {
      res = await fetchFn(new URL('/api/v1/ingest', serverUrl), {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'content-encoding': 'gzip' },
        body,
      })
    } catch (err) {
      if (attempt >= 5) throw new Error(`cannot reach ${serverUrl}: ${(err as Error).message}`)
      await sleep(1000 * attempt)
      continue
    }
    const text = await res.text()
    if (res.ok) return JSON.parse(text) as { accepted: number; duplicates: number }
    if ((res.status === 429 || res.status === 503) && attempt < 5) {
      await sleep(1000 * Math.min(30, Number(res.headers.get('retry-after')) || attempt))
      continue
    }
    throw new Error(`upload failed: HTTP ${res.status} ${text}`)
  }
}

/** Uploads records in batches (oldest first), like the plugin catching up. */
export async function uploadAll(
  serverUrl: string,
  apiKey: string,
  boatId: string,
  records: VoyageRecord[],
  opts: { batchSize?: number; fetchFn?: typeof fetch; onBatch?: (done: number, total: number) => void } = {},
): Promise<{ accepted: number; duplicates: number }> {
  const size = opts.batchSize ?? 100
  let accepted = 0
  let duplicates = 0
  for (let i = 0; i < records.length; i += size) {
    const r = await sendBatch(serverUrl, apiKey, boatId, records.slice(i, i + size), opts.fetchFn)
    accepted += r.accepted
    duplicates += r.duplicates
    opts.onBatch?.(Math.min(i + size, records.length), records.length)
  }
  return { accepted, duplicates }
}
