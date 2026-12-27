import { gzipSync } from 'node:zlib'
import type { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { buildApp, type AppDeps } from '../../src/app.ts'
import type { Config } from '../../src/config.ts'
import type { Pool } from '../../src/db.ts'
import { expectSpecResponse, type HttpResult } from './spec.ts'

type AppConfig = Pick<Config, 'logLevel' | 'trustProxy' | 'maxBodyBytes' | 'rateLimitPerMinute'> &
  Partial<Pick<Config, 'apiDocs' | 'importMaxBytes' | 'maxSpeedKnots' | 'notifyUrls' | 'seamapEnabled'>>

export const defaultTestConfig: AppConfig = {
  logLevel: 'info',
  trustProxy: false,
  maxBodyBytes: 2 * 1024 * 1024,
  rateLimitPerMinute: 0,
}

/** A real HTTP server on a random port (requests go through the full Node/Fastify stack). */
export async function startServer(
  pool: Pool,
  config: Partial<AppConfig> = {},
  logger: boolean | Writable = false,
  onIngested?: (boatId: string) => void,
  extra: Pick<AppDeps, 'live' | 'loginAttemptsPer5Min' | 'sharedPerMinute' | 'webDir' | 'setup' | 'geocoder' | 'weather' | 'resolveHost' | 'seamapTiles' | 'depths' | 'waterLevels' | 'tideMap' | 'currentMap' | 'suggester' | 'wayCheckMs'> = {},
): Promise<{ app: FastifyInstance; url: string }> {
  const app = buildApp({
    config: { ...defaultTestConfig, ...config },
    pool,
    logger,
    live: { debounceMs: 20, ...extra.live },
    ...(extra.loginAttemptsPer5Min ? { loginAttemptsPer5Min: extra.loginAttemptsPer5Min } : {}),
    ...(extra.sharedPerMinute ? { sharedPerMinute: extra.sharedPerMinute } : {}),
    ...(onIngested ? { onIngested } : {}),
    ...(extra.setup ? { setup: extra.setup } : {}),
    ...(extra.geocoder ? { geocoder: extra.geocoder } : {}),
    ...(extra.weather ? { weather: extra.weather } : {}),
    ...(extra.seamapTiles ? { seamapTiles: extra.seamapTiles } : {}),
    ...(extra.depths ? { depths: extra.depths } : {}),
    ...(extra.waterLevels ? { waterLevels: extra.waterLevels } : {}),
    ...(extra.tideMap ? { tideMap: extra.tideMap } : {}),
    ...(extra.currentMap ? { currentMap: extra.currentMap } : {}),
    ...(extra.suggester ? { suggester: extra.suggester } : {}),
    ...(extra.wayCheckMs ? { wayCheckMs: extra.wayCheckMs } : {}),
    // test push hosts (push.example) resolve to a public address; real DNS is never asked
    resolveHost: extra.resolveHost ?? publicHost,
    // API tests don't depend on whether the web app was built locally
    webDir: extra.webDir ?? false,
  })
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  return { app, url: address }
}

export interface PostOptions {
  token?: string
  /** Default gzip, like the plugin. */
  encoding?: 'gzip' | 'identity' | string
  /** Send these exact bytes (already encoded) instead of JSON-encoding `body`. */
  raw?: Buffer
  contentType?: string
  authorization?: string
  userAgent?: string
}

/** POSTs to /api/v1/ingest and asserts the response matches the contract. */
export async function postIngest(url: string, body: unknown, opts: PostOptions = {}): Promise<HttpResult> {
  const encoding = opts.encoding ?? 'gzip'
  const json = Buffer.from(JSON.stringify(body))
  const payload = opts.raw ?? (encoding === 'gzip' ? gzipSync(json) : json)
  const headers: Record<string, string> = { 'content-type': opts.contentType ?? 'application/json' }
  if (encoding !== 'identity') headers['content-encoding'] = encoding
  if (opts.authorization !== undefined) headers.authorization = opts.authorization
  else if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.userAgent) headers['user-agent'] = opts.userAgent
  const res = await fetch(`${url}/api/v1/ingest`, { method: 'POST', headers, body: payload })
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {}
  const result = { status: res.status, headers: res.headers, body: parsed }
  expectSpecResponse(result)
  return result
}

/** A name lookup for tests: every host is a public address (TEST-NET would count as internal). */
export const publicHost = async () => ['93.184.215.14']
