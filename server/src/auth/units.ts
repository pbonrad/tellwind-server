import type { Pool } from '../db.ts'

/**
 * Display units, per user (`users.units`, NULL = the default). Values are stored and served in SI
 * units; the web app converts them (web/src/format/units.ts).
 * Must match the `Units` schema in contract/api.yaml (its `default` too; a test compares them).
 */
export interface Units {
  speed: 'kn' | 'kmh' | 'mph'
  wind: 'kn' | 'ms' | 'kmh'
  distance: 'nm' | 'km' | 'mi'
  depth: 'm' | 'ft' | 'fm'
  temperature: 'c' | 'f'
  pressure: 'hpa' | 'inhg'
}

export const DEFAULT_UNITS: Units = { speed: 'kn', wind: 'kn', distance: 'nm', depth: 'm', temperature: 'c', pressure: 'hpa' }

/** Stored units over the default (a stored value from an older version keeps working). */
const withDefaults = (stored: Partial<Units> | null | undefined): Units => ({ ...DEFAULT_UNITS, ...(stored ?? {}) })

export async function getUnits(pool: Pool, userId: string): Promise<Units> {
  const { rows } = await pool.query<{ units: Partial<Units> | null }>('SELECT units FROM users WHERE id = $1', [userId])
  return withDefaults(rows[0]?.units)
}

export async function saveUnits(pool: Pool, userId: string, units: Units): Promise<void> {
  await pool.query('UPDATE users SET units = $2, updated_at = now() WHERE id = $1', [userId, JSON.stringify(units)])
}
