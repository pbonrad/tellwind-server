import type { Pool } from '../db.ts'

/**
 * Boat details. The owner keeps them in the web app (Settings → Boat); the plugin reports what
 * the boat's Signal K knows (MMSI, call sign and dimensions from Server → Settings → Vessel).
 * Owner's decision: the owner's value wins, Signal K only fills fields left empty, and nothing
 * the owner entered is ever overwritten. Stored apart (`boats.details`, `boats.signalk_details`)
 * so the web app can say which values come from Signal K. Lengths in metres.
 */
export interface BoatDetails {
  model: string | null
  homePort: string | null
  yearBuilt: number | null
  mmsi: string | null
  callsign: string | null
  length: number | null
  beam: number | null
  draft: number | null
  airHeight: number | null
}

export type DetailField = keyof BoatDetails

type Rule = { kind: 'text'; max: number; pattern?: RegExp } | { kind: 'int' | 'number'; min: number; max: number }

/**
 * Settings kept with the details but not about the boat itself, so never shown with them (dashboard,
 * share pages): `planningSpeed` (m/s, release 0.16) = the speed the weather along a planned route assumes.
 */
export type SettingField = 'planningSpeed'
export type ChangeField = DetailField | SettingField
/** m/s: 0.5 … 25 (1 … 48 kn). */
export const PLANNING_SPEED = { min: 0.5, max: 25 } as const

const RULES: Record<ChangeField, Rule> = {
  model: { kind: 'text', max: 100 },
  homePort: { kind: 'text', max: 100 },
  yearBuilt: { kind: 'int', min: 1800, max: 2100 },
  // 9 digits (ships, also 0… for coast stations, 8… handhelds, 9… SAR/AIS-SART)
  mmsi: { kind: 'text', max: 9, pattern: /^\d{9}$/ },
  callsign: { kind: 'text', max: 20, pattern: /^[A-Za-z0-9][A-Za-z0-9 -]*$/ },
  length: { kind: 'number', min: 1, max: 150 },
  beam: { kind: 'number', min: 0.3, max: 50 },
  draft: { kind: 'number', min: 0.1, max: 20 },
  airHeight: { kind: 'number', min: 0.3, max: 100 },
  planningSpeed: { kind: 'number', ...PLANNING_SPEED },
}

export const DETAIL_FIELDS = (Object.keys(RULES) as ChangeField[]).filter((f): f is DetailField => f !== 'planningSpeed')
/** What Signal K knows about a vessel (the plugin sends these). */
export const SIGNALK_FIELDS: DetailField[] = ['mmsi', 'callsign', 'length', 'beam', 'draft', 'airHeight']

/** A field's value, cleaned (text trimmed, numbers rounded to cm), or an error message. */
export function cleanValue(field: ChangeField, v: unknown): { value: string | number | null } | { error: string } {
  if (v === null || v === undefined || v === '') return { value: null }
  const rule = RULES[field]
  if (rule.kind === 'text') {
    if (typeof v !== 'string') return { error: `${field}: text expected` }
    const s = v.trim().replace(/\s+/g, ' ')
    if (!s) return { value: null }
    if (s.length > rule.max) return { error: `${field}: at most ${rule.max} characters` }
    if (rule.pattern && !rule.pattern.test(s)) return { error: field === 'mmsi' ? 'mmsi: 9 digits' : `${field}: letters, digits and spaces` }
    return { value: field === 'callsign' ? s.toUpperCase() : s }
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return { error: `${field}: number expected` }
  if (rule.kind === 'int' && !Number.isInteger(v)) return { error: `${field}: a whole number` }
  if (v < rule.min || v > rule.max) return { error: `${field}: ${rule.min} … ${rule.max}` }
  // lengths to the cm; a speed keeps more digits (1 kn = 0.5144… m/s, so whole knots stay whole)
  return { value: rule.kind === 'int' ? v : field === 'planningSpeed' ? Math.round(v * 1e4) / 1e4 : Math.round(v * 100) / 100 }
}

/**
 * The owner's change (PATCH): only the given fields; null or '' clears one. Throws a message
 * for the first invalid value or unknown field.
 */
export function cleanChange(body: unknown): Partial<Record<ChangeField, string | number | null>> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('body must be an object')
  const out: Partial<Record<ChangeField, string | number | null>> = {}
  for (const [k, v] of Object.entries(body)) {
    if (!(k in RULES)) throw new Error(`unknown field ${k}`)
    const r = cleanValue(k as ChangeField, v)
    if ('error' in r) throw new Error(r.error)
    out[k as ChangeField] = r.value
  }
  return out
}

/** What Signal K reports: the known fields that are valid; anything else is dropped, never refused. */
export function cleanReported(body: Record<string, unknown>): Partial<Record<DetailField, string | number>> {
  const out: Partial<Record<DetailField, string | number>> = {}
  for (const f of SIGNALK_FIELDS) {
    // Signal K keeps an MMSI as text; some setups have it as a number
    const raw = f === 'mmsi' && typeof body[f] === 'number' ? String(body[f]) : body[f]
    const r = cleanValue(f, raw)
    if ('value' in r && r.value !== null) out[f] = r.value
  }
  return out
}

/** The values to show: the owner's, else Signal K's; and which came from Signal K. */
export function mergeDetails(own: Record<string, unknown>, reported: Record<string, unknown>): { details: BoatDetails; fromSignalK: DetailField[] } {
  const details = {} as Record<DetailField, string | number | null>
  const fromSignalK: DetailField[] = []
  for (const f of DETAIL_FIELDS) {
    const mine = own[f] ?? null
    const theirs = SIGNALK_FIELDS.includes(f) ? (reported[f] ?? null) : null
    details[f] = (mine ?? theirs) as string | number | null
    if (mine === null && theirs !== null) fromSignalK.push(f)
  }
  return { details: details as unknown as BoatDetails, fromSignalK }
}

/** The owner's change: merged into the stored details, cleared fields removed. */
export async function updateDetails(pool: Pool, boatId: string, change: Partial<Record<ChangeField, string | number | null>>): Promise<void> {
  const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== null))
  const clear = Object.entries(change)
    .filter(([, v]) => v === null)
    .map(([k]) => k)
  await pool.query('UPDATE boats SET details = (details || $2::jsonb) - $3::text[] WHERE id = $1', [boatId, JSON.stringify(set), clear])
}

/** The owner's planning speed (m/s) from the stored details; null = unset or not valid any more. */
export function planningSpeedOf(own: Record<string, unknown>): number | null {
  const v = own.planningSpeed
  return typeof v === 'number' && v >= PLANNING_SPEED.min && v <= PLANNING_SPEED.max ? v : null
}

/** What the boat's Signal K reports now (replaces the last report). */
export async function storeReported(pool: Pool, boatId: string, reported: Partial<Record<DetailField, string | number>>): Promise<void> {
  await pool.query('UPDATE boats SET signalk_details = $2::jsonb, signalk_details_at = now() WHERE id = $1', [boatId, JSON.stringify(reported)])
}
