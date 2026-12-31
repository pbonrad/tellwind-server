import { isIP } from 'node:net'
import { MIN_SETUP_CODE_LENGTH } from './auth/setup.ts'
import { parseChannel, splitUrls } from './notify/channels/index.ts'
import { DEFAULT_SEAMAP_URL } from './seamap/tiles.ts'
import { DEFAULT_SEASCAPE_URL } from './seascape/tiles.ts'
import { DEFAULT_TIDES_URL } from './tides/gauges.ts'

/** Runtime configuration, read from environment variables only. */
export interface Config {
  host: string
  port: number
  databaseUrl: string
  logLevel: string
  /**
   * Which X-Forwarded-* entries to believe (Fastify's `trustProxy`): `false` none, a number = that many
   * proxies in front (1 = one reverse proxy such as Traefik: the client is the address it adds), a list
   * of proxy addresses / CIDR ranges, or `true` = every hop (the leftmost X-Forwarded-For entry, which
   * a client can write itself unless the proxy replaces the header: per-IP limits can be dodged).
   */
  trustProxy: TrustProxy
  /** Apply pending database migrations on startup. */
  migrateOnStart: boolean
  /** Cap on the decompressed ingest body in bytes (gzip bomb guard); above it → 413. */
  maxBodyBytes: number
  /** Ingest requests per minute per API key; 0 disables the limit. */
  rateLimitPerMinute: number
  /** OpenWeatherMap API key for reverse geocoding (track start/end places, home harbour). Optional. */
  openWeatherMapApiKey: string | undefined
  /** Weather from Open-Meteo (default) or none (`WEATHER_SERVICE=off`: no outside calls for weather). */
  weatherService: 'open-meteo' | 'off'
  /** Open-Meteo key of a paid plan (customer- hosts); unset = the free API (non-commercial use). */
  openMeteoApiKey: string | undefined
  /** Open-Meteo calls a day the server may make (the free plan: 10,000; hours and minutes in proportion). */
  openMeteoCallsPerDay: number
  /** Serve the interactive API reference at /api/docs: development only (never with NODE_ENV=production). */
  apiDocs: boolean
  /** Largest file accepted by the import endpoints (bytes). */
  importMaxBytes: number
  /** Fastest plausible speed of the boat (kn); faster position jumps are GPS glitches. */
  maxSpeedKnots: number
  /**
   * Development: simulated weather (instead of Open-Meteo) and place names (when there is no
   * OpenWeatherMap key), sim/fake-weather.ts. Refused with NODE_ENV=production (the Docker image).
   */
  simulatedWeather: boolean
  /**
   * Code for creating the first account in the web app (`/setup`), chosen by the owner. Unset: the
   * server makes one up and writes it to its log. Useless once an account exists.
   */
  setupCode: string | undefined
  /** Server channels for notifications (ntfy, Apprise API; release 0.14), checked at start. They hold secrets: never log them. */
  notifyUrls: string[]
  /** The time zone of the clock times in ntfy and Apprise messages (e.g. Europe/Berlin); unset: "in about 5 hours". Devices use their own. */
  notifyTimeZone: string | undefined
  /** The address people open Tellwind at (e.g. https://blue-haven.de), for links in server notifications. */
  publicUrl: string | undefined
  /**
   * Bridges and locks along planned routes (release 0.22): the server fetches Open Waters Seamap tiles along each
   * route. On unless `SEAMAP_ENABLED=false`; off: nothing is fetched and route pages have no "On the way" tab.
   */
  seamapEnabled: boolean
  /** Official registers of bridges and locks (0.34, registers/): fetched for the countries with a route or track. On unless `REGISTERS_ENABLED=false`, or without the Seamap. */
  registersEnabled: boolean
  /** Ships' routes in the Baltic from HELCOM (seamap/helcom.ts, non-commercial use only): fetched once a planned route lies there. On unless `SHIP_ROUTES_ENABLED=false`, or without the Seamap. */
  shipRoutesEnabled: boolean
  /** Official soundings on top of the depths (0.36.0, soundings/): fetched along routes in a country that has them. On unless `SOUNDINGS_ENABLED=false`; needs `depthsEnabled`. */
  soundingsEnabled: boolean
  /** Where the Seamap vector tiles come from (`…/{z}/{x}/{y}.pbf`); a `file://` folder for tests and the e2e server. */
  seamapTilesUrl: string
  /**
   * Depths along planned routes (release 0.33): the server fetches Open Waters Seascape tiles along each route. On
   * unless `DEPTHS_ENABLED=false`; off: nothing is fetched and no depths are shown.
   */
  depthsEnabled: boolean
  /** Where the depth tiles come from (`…/{z}/{x}/{y}.webp`, `…/coverage/{z}/{x}/{y}.pbf`); a `file://` folder for tests. */
  seascapeTilesUrl: string
  /**
   * Suggested routes (release 0.33, owner's decision 2026-12-24: only when asked for with `ROUTING_ENABLED=true`): a search on the
   * depth tiles of the whole area between two places, so it needs `depthsEnabled`.
   */
  routingEnabled: boolean
  /** `ROUTING_AT_ONCE`: so many searches at a time; null (or 0): as many as the machine has room for (`searchesAtOnce`). */
  routingAtOnce: number | null
  /** The tide from Open Waters' tide gauges (0.36.0) instead of Open-Meteo's ocean model. On unless `TIDES_ENABLED=false`. */
  tidesEnabled: boolean
  tidesUrl: string
  /** Currents from Rijkswaterstaat's and BSH's models and Shom's atlas where they reach (currents/) instead of Open-Meteo's. On unless `CURRENTS_ENABLED=false`. */
  currentsEnabled: boolean
}

export type TrustProxy = boolean | number | string[]

export class ConfigError extends Error {}

/** `TRUST_PROXY`: true / false, a number of proxies, or a comma-separated list of addresses or CIDR ranges. */
export function parseTrustProxy(value: string | undefined): TrustProxy {
  if (value === undefined || value.trim() === '') return false
  const v = value.trim()
  if (/^(true|yes|on)$/i.test(v)) return true
  if (/^(false|no|off)$/i.test(v)) return false
  if (/^\d+$/.test(v)) return Number(v) || false
  const list = v.split(',').map((a) => a.trim()).filter(Boolean)
  for (const entry of list) {
    const [address, bits, ...rest] = entry.split('/')
    const version = isIP(address ?? '')
    const max = version === 6 ? 128 : 32
    if (!version || rest.length || (bits !== undefined && !(/^\d+$/.test(bits) && Number(bits) <= max))) {
      throw new ConfigError(`TRUST_PROXY: "${entry}" is not true, false, a number of proxies or an IP address / CIDR range`)
    }
  }
  return list
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback
  if (/^(1|true|yes|on)$/i.test(value)) return true
  if (/^(0|false|no|off)$/i.test(value)) return false
  throw new ConfigError(`invalid boolean: ${value}`)
}

function int(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw new ConfigError(`${name} must be a non-negative integer`)
  return n
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new ConfigError('DATABASE_URL is required')
  return {
    host: env.HOST || '0.0.0.0',
    port: int('PORT', env.PORT, 3000),
    databaseUrl,
    logLevel: env.LOG_LEVEL || 'info',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    migrateOnStart: bool(env.MIGRATE_ON_START, true),
    maxBodyBytes: int('MAX_BODY_BYTES', env.MAX_BODY_BYTES, 2 * 1024 * 1024),
    rateLimitPerMinute: int('RATE_LIMIT_PER_MINUTE', env.RATE_LIMIT_PER_MINUTE, 600),
    openWeatherMapApiKey: env.OPENWEATHERMAP_API_KEY || undefined,
    weatherService: weatherService(env.WEATHER_SERVICE),
    openMeteoApiKey: env.OPEN_METEO_API_KEY || undefined,
    openMeteoCallsPerDay: int('OPEN_METEO_CALLS_PER_DAY', env.OPEN_METEO_CALLS_PER_DAY, 10_000),
    apiDocs: env.NODE_ENV !== 'production',
    importMaxBytes: int('IMPORT_MAX_BYTES', env.IMPORT_MAX_BYTES, 64 * 1024 * 1024),
    maxSpeedKnots: int('MAX_SPEED_KN', env.MAX_SPEED_KN, 25),
    simulatedWeather: simulatedWeather(env),
    setupCode: setupCode(env.SETUP_CODE),
    notifyUrls: notifyUrls(env.NOTIFY_URLS),
    notifyTimeZone: timeZone('NOTIFY_TIME_ZONE', env.NOTIFY_TIME_ZONE),
    publicUrl: publicUrl(env.PUBLIC_URL),
    seamapEnabled: bool(env.SEAMAP_ENABLED, true),
    seamapTilesUrl: tilesUrl('SEAMAP_TILES_URL', env.SEAMAP_TILES_URL, DEFAULT_SEAMAP_URL),
    soundingsEnabled: bool(env.SOUNDINGS_ENABLED, true),
    registersEnabled: bool(env.REGISTERS_ENABLED, true) && bool(env.SEAMAP_ENABLED, true),
    shipRoutesEnabled: bool(env.SHIP_ROUTES_ENABLED, true) && bool(env.SEAMAP_ENABLED, true),
    depthsEnabled: bool(env.DEPTHS_ENABLED, true),
    seascapeTilesUrl: tilesUrl('SEASCAPE_TILES_URL', env.SEASCAPE_TILES_URL, DEFAULT_SEASCAPE_URL),
    routingEnabled: bool(env.ROUTING_ENABLED, false),
    routingAtOnce: int('ROUTING_AT_ONCE', env.ROUTING_AT_ONCE, 0) || null,
    tidesEnabled: bool(env.TIDES_ENABLED, true),
    tidesUrl: tilesUrl('TIDES_URL', env.TIDES_URL, DEFAULT_TIDES_URL),
    currentsEnabled: bool(env.CURRENTS_ENABLED, true),
  }
}

function tilesUrl(name: string, value: string | undefined, fallback: string): string {
  const v = value?.trim()
  if (!v) return fallback
  if (!/^(https?|file):\/\/\S+$/i.test(v)) throw new ConfigError(`${name} must be an http(s):// or file:// address`)
  return v
}

function weatherService(value: string | undefined): Config['weatherService'] {
  const v = (value || 'open-meteo').trim().toLowerCase()
  if (v === 'open-meteo' || v === 'off') return v
  throw new ConfigError('WEATHER_SERVICE must be open-meteo or off')
}

function setupCode(value: string | undefined): string | undefined {
  const code = value?.trim()
  if (!code) return undefined
  if (code.length < MIN_SETUP_CODE_LENGTH) throw new ConfigError(`SETUP_CODE must have at least ${MIN_SETUP_CODE_LENGTH} characters`)
  return code
}

function simulatedWeather(env: NodeJS.ProcessEnv): boolean {
  const on = bool(env.SIMULATED_WEATHER, false)
  if (on && env.NODE_ENV === 'production') {
    throw new ConfigError('SIMULATED_WEATHER is test data for development: not allowed with NODE_ENV=production')
  }
  return on
}

function notifyUrls(value: string | undefined): string[] {
  const urls = splitUrls(value)
  urls.forEach((url, i) => {
    try {
      parseChannel(url)
    } catch (err) {
      // the entry's number, never the URL: it holds tokens or passwords
      throw new ConfigError(`NOTIFY_URLS entry ${i + 1}: ${(err as Error).message}`)
    }
  })
  return urls
}

function timeZone(name: string, value: string | undefined): string | undefined {
  const v = value?.trim()
  if (!v) return undefined
  try {
    new Intl.DateTimeFormat('en', { timeZone: v })
  } catch {
    throw new ConfigError(`${name} must be a time zone like Europe/Berlin`)
  }
  return v
}

function publicUrl(value: string | undefined): string | undefined {
  const v = value?.trim()
  if (!v) return undefined
  let url: URL
  try {
    url = new URL(v)
  } catch {
    throw new ConfigError('PUBLIC_URL must be a URL like https://tellwind.example.org')
  }
  if (!/^https?:$/.test(url.protocol) || url.pathname.replace(/\/+$/, '') || url.search || url.hash || url.username) {
    throw new ConfigError('PUBLIC_URL must be http(s)://host[:port] without a path')
  }
  return url.origin
}
