/** Runtime configuration, read from environment variables only. */
export interface Config {
  host: string
  port: number
  databaseUrl: string
  logLevel: string
  /** Trust X-Forwarded-* headers (set when running behind a reverse proxy such as Traefik). */
  trustProxy: boolean
  /** Apply pending database migrations on startup. */
  migrateOnStart: boolean
}

export class ConfigError extends Error {}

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
    trustProxy: bool(env.TRUST_PROXY, false),
    migrateOnStart: bool(env.MIGRATE_ON_START, true),
  }
}
