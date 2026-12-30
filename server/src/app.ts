import Fastify, { type FastifyInstance } from 'fastify'
import type { WeatherService } from './weather/provider.ts'
import { WeatherNow } from './weather/now.ts'
import { WindFields } from './weather/wind.ts'
import { currentMapRoutes, type CurrentMapSource } from './currents/map.ts'
import { tideMapRoutes, type TideMapSource } from './tides/map.ts'
import type { Geocoder } from './tracks/geocode.ts'
import type { Writable } from 'node:stream'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { Config } from './config.ts'
import type { Pool } from './db.ts'
import { apiRoutes } from './api/routes.ts'
import { importRoutes, signalkImportRoutes } from './api/import-routes.ts'
import { sharedRoutes } from './api/shared-routes.ts'
import { authRoutes, registerOriginCheck } from './auth/routes.ts'
import { setupCodeFor, type SetupCode } from './auth/setup.ts'
import { registerErrorHandling } from './errors.ts'
import { WebPush } from './notify/push.ts'
import type { ResolveHost } from './notify/endpoint.ts'
import { notifyRoutes } from './notify/routes.ts'
import { ingestRoutes } from './ingest/route.ts'
import { plannedRoutes } from './planned/api.ts'
import { boatSyncRoutes } from './planned/signalk.ts'
import { RouteForecasts } from './planned/weather.ts'
import { TrackTides } from './tracks/weather.ts'
import { routeUpload } from './planned/upload.ts'
import { userKeyRoutes } from './user-key-routes.ts'
import { widgetRoutes } from './widget/routes.ts'
import { mcpRoutes } from './mcp/routes.ts'
import { phoneRoutes } from './phones/routes.ts'
import { LiveHub } from './live/hub.ts'
import type { WaterwayRegisters } from './registers/register.ts'
import type { SeamapTiles } from './seamap/tiles.ts'
import type { Depths } from './seascape/along.ts'
import type { LevelsAt } from './planned/water.ts'
import type { Suggester } from './routing/suggester.ts'
import { outlierParams } from './tracks/outliers.ts'
import { DEFAULT_WEB_DIR, webRoutes } from './web/routes.ts'
import { inviteRoutes } from './crew/invite-routes.ts'

/**
 * Tokens in URLs stay out of the logs: share links (`/api/v1/shared/<token>`, page `/share/<token>`)
 * and invites (`/api/v1/invites/<token>`, page `/invite/<token>`) → `…/***`; phone keys and Web Push
 * addresses (`?endpoint=`, a capability URL) in query strings → `=***`.
 */
export function maskShareTokens(url: string): string {
  return url
    .replace(/(\/(?:shared|share|invites|invite)\/)[^/?#]+/g, '$1***')
    // older Traccar Clients send the phone's key as a query parameter
    .replace(/([?&](?:id|deviceid)=)[^&#]*/gi, '$1***')
    // a device's push address, by which this device's subscription is looked up or removed
    .replace(/([?&]endpoint=)[^&#]*/gi, '$1***')
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Pushes dashboard changes to open event streams. */
    live: LiveHub
  }
}

export interface AppDeps {
  config: Pick<Config, 'logLevel' | 'trustProxy' | 'maxBodyBytes' | 'rateLimitPerMinute'> &
    Partial<Pick<Config, 'apiDocs' | 'importMaxBytes' | 'maxSpeedKnots' | 'notifyUrls' | 'seamapEnabled' | 'simulatedWeather'>>
  pool: Pool
  /** `false` silences logging (tests); a stream captures it (tests that inspect logs). */
  logger?: boolean | Writable
  /** Called after each stored ingest batch, with the boat's id. */
  onIngested?: (boatId: string) => void
  /** Tuning for tests. */
  live?: { debounceMs?: number; pingMs?: number }
  loginAttemptsPer5Min?: number
  /** Requests per minute per IP on public share pages. */
  sharedPerMinute?: number
  /** Built web app to serve (default `web/dist`); `false` = API only. */
  webDir?: string | false
  /** Code for creating the first account (default: a generated one). */
  setup?: SetupCode
  /** Place names (the home harbour's); without one only names already known are used. */
  geocoder?: Geocoder
  /** Weather and forecast on demand, wind for the map; without one the pages say it is not available. */
  weather?: WeatherService
  /** Bridges and locks along a line being drawn; without them that check is not available. */
  seamapTiles?: SeamapTiles
  /** How high the water stands at a place (0.36); none: not known when a route has enough. */
  waterLevels?: LevelsAt
  /** The tide gauges on the map (0.36.0); none: no gauges. */
  tideMap?: TideMapSource
  /** The current arrows on the map; none: no arrows. */
  currentMap?: CurrentMapSource
  /** Reads the depths along routes (0.33); none: no depths. */
  depths?: Depths
  /** Suggests routes (0.33); none: switched off. */
  suggester?: Suggester
  /** Official registers of bridges and locks (0.34). */
  registers?: WaterwayRegisters
  /** Tuning for tests: how long that check may take. */
  wayCheckMs?: number
  /** The current weather's cache, shared with the worker's weather warnings (made from `weather` when not given). */
  weatherNow?: WeatherNow
  /** The forecasts along routes, shared with the worker's passage notifications (made from `weather` when not given). */
  routeForecasts?: RouteForecasts
  /** Name lookup for push addresses (tests: fake push hosts); default DNS. */
  resolveHost?: ResolveHost
}

const gzipAsync = promisify(gzip)
/** Smaller JSON answers are sent as they are. */
const GZIP_MIN_BYTES = 1024

export function buildApp({
  config,
  pool,
  logger = true,
  onIngested,
  live,
  loginAttemptsPer5Min,
  sharedPerMinute,
  webDir = DEFAULT_WEB_DIR,
  setup = setupCodeFor(undefined),
  geocoder,
  weather,
  weatherNow: sharedWeatherNow,
  routeForecasts: sharedRouteForecasts,
  seamapTiles,
  depths,
  waterLevels,
  tideMap,
  currentMap,
  suggester,
  registers,
  wayCheckMs,
  resolveHost,
}: AppDeps): FastifyInstance {
  const weatherNow = sharedWeatherNow ?? (weather ? new WeatherNow(weather) : undefined)
  const wind = weather ? new WindFields(weather) : undefined
  const routeForecasts = sharedRouteForecasts ?? (weather ? new RouteForecasts(weather) : undefined)
  // high and low water at a track's harbours (0.20), for the owner's and the shared track pages
  const trackTides = new TrackTides(weather, pool)
  const app = Fastify({
    logger: logger
      ? {
          level: config.logLevel,
          // API keys and session cookies must never reach the logs.
          // Share-link tokens are in URLs: request logs show them masked.
          serializers: {
            req: (req: { method: string; url: string; host?: string; ip?: string }) => ({
              method: req.method,
              url: maskShareTokens(req.url),
              host: req.host,
              remoteAddress: req.ip,
            }),
          },
          redact: {
            paths: ['req.headers.authorization', 'headers.authorization', 'req.headers.cookie', 'headers.cookie'],
            censor: '[redacted]',
          },
          ...(logger === true ? {} : { stream: logger }),
        }
      : false,
    // a number of proxies as the function proxy-addr uses for it (Fastify's types leave numbers out)
    trustProxy: typeof config.trustProxy === 'number' ? hopsOf(config.trustProxy) : config.trustProxy,
  })

  registerErrorHandling(app)
  registerOriginCheck(app)

  const hub = new LiveHub({
    log: app.log,
    ...(live?.debounceMs !== undefined ? { debounceMs: live.debounceMs } : {}),
  })
  app.decorate('live', hub)
  // End open event streams first, or closing the server would wait for them forever.
  app.addHook('preClose', async () => {
    hub.closeAll()
    suggester?.close()
  })

  // JSON answers compressed (track lists, trips with geometry); streams (SSE) and files untouched
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload
    if (!String(reply.getHeader('content-type') ?? '').startsWith('application/json')) return payload
    if (reply.getHeader('content-encoding') || Buffer.byteLength(payload) < GZIP_MIN_BYTES) return payload
    if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return payload
    reply.header('vary', 'Accept-Encoding').header('content-encoding', 'gzip').removeHeader('content-length')
    return gzipAsync(payload)
  })

  /** Liveness: the process is up. */
  app.get('/healthz', { logLevel: 'silent' }, async () => ({ status: 'ok' }))

  /** Readiness: the database is reachable. */
  app.get('/readyz', { logLevel: 'silent' }, async (_req, reply) => {
    try {
      await pool.query('SELECT 1')
      return { status: 'ok' }
    } catch {
      return reply.code(503).header('Retry-After', '30').send({ status: 'unavailable', error: 'database' })
    }
  })

  void app.register(ingestRoutes, {
    pool,
    maxBodyBytes: config.maxBodyBytes,
    rateLimitPerMinute: config.rateLimitPerMinute,
    outliers: outlierParams(config.maxSpeedKnots),
    onIngested: (boatId: string) => {
      hub.notify(boatId)
      onIngested?.(boatId)
    },
  })
  void app.register(phoneRoutes, {
    pool,
    rateLimitPerMinute: config.rateLimitPerMinute,
    outliers: outlierParams(config.maxSpeedKnots),
    onStored: (boatId: string) => {
      hub.notify(boatId)
      onIngested?.(boatId)
    },
  })
  void app.register(authRoutes, { pool, setup, suggestRoutes: !!suggester, ...(loginAttemptsPer5Min ? { loginAttemptsPer5Min } : {}) })
  void app.register(inviteRoutes, { pool, ...(loginAttemptsPer5Min ? { attemptsPer5Min: loginAttemptsPer5Min } : {}) })
  void app.register(apiRoutes, {
    pool,
    hub,
    seamap: config.seamapEnabled ?? true,
    ...(geocoder ? { geocoder } : {}),
    ...(weatherNow ? { weatherNow } : {}),
    ...(wind ? { wind } : {}),
    trackTides,
    ...(live?.pingMs ? { pingMs: live.pingMs } : {}),
    onWorkDue: (boatId: string) => onIngested?.(boatId), // the worker
  })
  void app.register(notifyRoutes, {
    pool,
    push: new WebPush({ pool, log: app.log.child({ component: 'push' }), ...(resolveHost ? { resolve: resolveHost } : {}) }),
    serverChannels: (config.notifyUrls ?? []).length > 0,
    ...(sharedPerMinute ? { sharedPerMinute } : {}),
  })
  void app.register(sharedRoutes, {
    pool,
    hub,
    ...(geocoder ? { geocoder } : {}),
    ...(weatherNow ? { weatherNow } : {}),
    trackTides,
    ...(live?.pingMs ? { pingMs: live.pingMs } : {}),
    ...(sharedPerMinute ? { perMinute: sharedPerMinute } : {}),
  })
  const imports = {
    pool,
    outliers: outlierParams(config.maxSpeedKnots),
    onChanged: (boatId: string) => {
      hub.notify(boatId)
      onIngested?.(boatId) // the tracks worker
    },
  }
  void app.register(importRoutes, { ...imports, maxBytes: config.importMaxBytes ?? 64 * 1024 * 1024 })
  void app.register(signalkImportRoutes, { ...imports, onSearch: (boatId: string) => hub.notify(boatId) }) // the waiting plugin
  void app.register(plannedRoutes, {
    // simulated weather (never in production) asks no service: the browser tests share one user
    ...(config.simulatedWeather ? { routeWeatherPerMinute: 600 } : {}),
    pool,
    ...(geocoder ? { geocoder } : {}),
    onWorkDue: (boatId: string) => onIngested?.(boatId), // the worker: place names
    onChanged: (boatId: string) => hub.notify(boatId), // the destination, or the route it belongs to
    ...(routeForecasts ? { routeForecasts } : {}),
    seamap: config.seamapEnabled ?? true,
    ...(seamapTiles ? { seamapTiles } : {}),
    ...(depths ? { depths } : {}),
    ...(waterLevels ? { waterLevels } : {}),
    ...(suggester ? { suggester } : {}),
    ...(registers ? { registers } : {}),
    ...(wayCheckMs ? { wayCheckMs } : {}),
  })
  void app.register(tideMapRoutes, { pool, ...(tideMap ? { source: tideMap } : {}) })
  void app.register(currentMapRoutes, { pool, ...(currentMap ? { source: currentMap } : {}) })
  void app.register(boatSyncRoutes, {
    pool,
    hub,
    rateLimitPerMinute: config.rateLimitPerMinute,
    onWorkDue: (boatId: string) => onIngested?.(boatId),
  })
  void app.register(routeUpload, {
    pool,
    ...(geocoder ? { geocoder } : {}),
    rateLimitPerMinute: config.rateLimitPerMinute,
    onWorkDue: (boatId: string) => onIngested?.(boatId),
    onChanged: (boatId: string) => hub.notify(boatId),
  })
  void app.register(userKeyRoutes, { pool })
  void app.register(widgetRoutes, {
    pool,
    ...(geocoder ? { geocoder } : {}),
    ...(weatherNow ? { weatherNow } : {}),
    rateLimitPerMinute: config.rateLimitPerMinute,
  })
  void app.register(mcpRoutes, {
    pool,
    ...(geocoder ? { geocoder } : {}),
    ...(weatherNow ? { weatherNow } : {}),
    rateLimitPerMinute: config.rateLimitPerMinute,
  })
  // development only: swagger-ui-dist is a dev dependency, not in the production image
  if (config.apiDocs ?? true) void app.register(async (scope) => (await import('./docs/routes.ts')).docsRoutes(scope))
  if (webDir !== false) void app.register(webRoutes, { dir: webDir })

  return app
}

/** Trust the nearest `n` hops: the socket's peer is hop 0, the last X-Forwarded-For entry hop 1, … */
const hopsOf = (n: number) => (_address: string, hop: number) => hop < n
