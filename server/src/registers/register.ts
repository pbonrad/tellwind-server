import type { Pool } from '../db.ts'
import { distances } from '../geo/line.ts'
import type { Schedule } from './hours.ts'

/**
 * Official registers of bridges and locks (release 0.34, owner's decision 2026-12-25, for the Netherlands; more countries as
 * further `RegisterSource`s): complete where OpenStreetMap marks few bridges for boats, with heights, phone numbers and what is
 * out of service. The server fetches them itself: the objects once a week, the closures every hour, and only when a
 * route or track lies in the country or a route is suggested there. A closure is shown on the way; a suggested
 * route goes round it, and the way through it is offered beside that (owner, 2026-12-27, before: planned through it and shown). Nothing about a single bridge or lock is in the code.
 */
export interface Opening {
  ref: string
  at: [number, number]
  /** m above the water a boat has to reckon with; null: not in the register. */
  clearance: number | null
  clearanceOpen: number | null
  width: number | null
  opens: boolean
}

export interface Chamber {
  ref: string
  at: [number, number]
  /** Its outline, [longitude, latitude]. */
  ring: [number, number][]
  gateWidth: number | null
  /** Meant for small vessels, by its note: the others of this lock are for ships. */
  small?: boolean
}

export interface RegisterDetails {
  phone: string | null
  /** VHF channel (0.37). */
  vhf?: string
  /** Its schedule (`Schedule.ref`), where the register has one (0.37). */
  hours?: string
  /** In the register's language. */
  note: string | null
  openings?: Opening[]
  /** Whether a bridge opens. */
  opens?: boolean
  chambers?: Chamber[]
  /** A lock that is not worked for boats passing through. */
  unused?: boolean
  /** A lock that normally stands open: sailed through, not counted (owner, 2026-12-25). */
  open?: boolean
}

export interface RegisterObject {
  source: string
  ref: string
  kind: 'bridge' | 'lock'
  name: string | null
  position: [number, number]
  details: RegisterDetails
}

/** `noService`: a bridge or lock that is not worked; `closed`: nobody gets past. */
export type Effect = 'noService' | 'closed'

export interface Closure {
  effect: Effect
  from: Date
  /** null: until further notice. */
  until: Date | null
}

/** A bridge or lock with what puts it out of service now, for the suggested routes. */
export type Listing = RegisterObject & { closure?: Closure | null }

export interface Notice extends Closure {
  name: string | null
  places: [number, number][]
}

export interface RegisterSource {
  id: string
  /** west, south, east, north */
  bounds: [number, number, number, number]
  objects(signal?: AbortSignal): Promise<RegisterObject[]>
  /** The opening times the objects name (0.37). */
  schedules?(signal?: AbortSignal): Promise<Schedule[]>
  /** Those between two times. */
  notices(from: Date, until: Date, signal?: AbortSignal): Promise<Notice[]>
}

const OBJECTS_EVERY_MS = 7 * 86_400_000
const NOTICES_EVERY_MS = 3_600_000
/** Closures this far ahead are fetched. */
const AHEAD_MS = 30 * 86_400_000
/** Older ones say nothing: the register was out of reach. */
const STALE_MS = 3 * 86_400_000
/** A register that suddenly has less than this share of its objects is broken. */
const LEAST_SHARE = 0.5
/** A notice belongs to what lies this near its place (m), or this near and of the same name. */
const AT_M = 30
const NAMED_AT_M = 300
/** Routes and tracks this near a changed bridge or lock are looked at again (m). */
const CHANGED_NEAR_M = 150

export const keyOf = (o: { source: string; ref: string }) => `${o.source}:${o.ref}`

/** A name for comparing: without accents, numbers in brackets, and what the register adds to an opening or a chamber. */
export const plainName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

export const metresApart = (a: number[], b: number[]) => distances([a, b])[1]!

/** Places by square, to find the near ones without looking at all. */
export class Nearby<T> {
  readonly #squares = new Map<string, { at: [number, number]; item: T }[]>()
  static readonly #SIDE = 0.005

  add(at: [number, number], item: T): void {
    const key = `${Math.floor(at[0] / Nearby.#SIDE)}/${Math.floor(at[1] / Nearby.#SIDE)}`
    const there = this.#squares.get(key)
    if (there) there.push({ at, item })
    else this.#squares.set(key, [{ at, item }])
  }

  /** Within `metres` (at most some 300) of a place, the nearest first. */
  near(at: number[], metres: number): { item: T; off: number }[] {
    const [x, y] = [Math.floor(at[0]! / Nearby.#SIDE), Math.floor(at[1]! / Nearby.#SIDE)]
    const found: { item: T; off: number }[] = []
    for (let i = -1; i <= 1; i++) {
      for (let k = -1; k <= 1; k++) {
        for (const p of this.#squares.get(`${x + i}/${y + k}`) ?? []) {
          const off = metresApart(p.at, at)
          if (off <= metres) found.push({ item: p.item, off })
        }
      }
    }
    return found.sort((a, b) => a.off - b.off)
  }
}

export interface ClosureRow extends Closure {
  source: string
  ref: string
  part: string
}

/** What of a bridge or lock can be out of service by itself: its openings that move, its chambers. */
export const partsOf = ({ details }: Pick<RegisterObject, 'details'>): string[] =>
  (details.chambers ?? details.openings?.filter((o) => o.opens) ?? []).map((p) => p.ref)

/** Which bridges, locks and chambers the notices are about. */
export function placeNotices(notices: Notice[], objects: RegisterObject[]): ClosureRow[] {
  const places = new Nearby<{ object: RegisterObject; part: string; name: string }>()
  for (const object of objects) {
    const name = plainName(object.name ?? '')
    places.add(object.position, { object, part: '', name })
    for (const o of object.details.openings ?? []) places.add(o.at, { object, part: o.ref, name })
    for (const c of object.details.chambers ?? []) places.add(c.at, { object, part: c.ref, name })
  }
  const rows = new Map<string, ClosureRow>()
  for (const n of notices) {
    const name = plainName(n.name ?? '')
    const single = n.places.length === 1
    for (const at of n.places) {
      const near = places.near(at, single ? NAMED_AT_M : AT_M)
      const named = single ? near.find((p) => p.item.name !== '' && name.includes(p.item.name)) : undefined
      const found = named ?? (near[0] && near[0].off <= AT_M ? near[0] : undefined)
      if (!found) continue
      const { object } = found.item
      // a notice on one chamber, or one opening that moves, leaves the others: the nearest one, unless it is on the whole by its name
      const chamber = single && name !== found.item.name ? near.find((p) => p.item.object === object && p.item.part)?.item.part : found.item.part
      const part = partsOf(object).length > 1 ? (chamber ?? '') : ''
      // a fixed opening says nothing about those that move
      if (part && !partsOf(object).includes(part)) continue
      const row = { source: object.source, ref: object.ref, part, effect: n.effect, from: n.from, until: n.until }
      rows.set(JSON.stringify(row), row)
    }
  }
  return [...rows.values()]
}

export class WaterwayRegisters {
  readonly #pool: Pool
  readonly #sources: RegisterSource[]
  readonly #loading = new Map<string, Promise<void>>()

  constructor(pool: Pool, sources: RegisterSource[]) {
    this.#pool = pool
    this.#sources = sources
  }

  /** Renews what is due, for countries with a route or track. Throws when a register is out of reach. */
  async refresh(now = new Date()): Promise<void> {
    for (const s of this.#sources) if (await this.#wanted(s)) await this.#load(s, now)
  }

  /** Before a route is suggested: the register of the country it lies in, when it was never fetched. Never throws. */
  async ready(places: number[][], waitMs: number, now = new Date()): Promise<void> {
    const wanted = this.#sources.filter(({ bounds: [w, s, e, n] }) => places.some(([lon, lat]) => lon! >= w && lon! <= e && lat! >= s && lat! <= n))
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    })
    await Promise.race([Promise.all(wanted.map((s) => this.#load(s, now).catch(() => {}))), late])
    clearTimeout(timer)
  }

  async #wanted({ id, bounds }: RegisterSource): Promise<boolean> {
    const { rows } = await this.#pool.query<{ wanted: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM planned_routes WHERE geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)::geography)
           OR EXISTS (SELECT 1 FROM tracks WHERE geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)::geography)
           OR EXISTS (SELECT 1 FROM waterway_sources WHERE source = $1 AND objects_at IS NULL) AS wanted`,
      [id, ...bounds],
    )
    return rows[0]!.wanted
  }

  /** One at a time for each source. */
  #load(source: RegisterSource, now: Date): Promise<void> {
    const running = this.#loading.get(source.id)
    if (running) return running
    const loading = this.#renew(source, now).finally(() => this.#loading.delete(source.id))
    this.#loading.set(source.id, loading)
    return loading
  }

  async #renew(source: RegisterSource, now: Date): Promise<void> {
    const { rows } = await this.#pool.query<{ objects_at: Date | null; notices_at: Date | null; schedules_at: Date | null }>('SELECT objects_at, notices_at, schedules_at FROM waterway_sources WHERE source = $1', [source.id])
    const due = (at: Date | null | undefined, every: number) => !at || now.getTime() - at.getTime() >= every
    const fresh = due(rows[0]?.objects_at, OBJECTS_EVERY_MS)
    if (fresh) await storeObjects(this.#pool, source.id, await source.objects(), now)
    if (fresh || due(rows[0]?.notices_at, NOTICES_EVERY_MS)) {
      const notices = await source.notices(now, new Date(now.getTime() + AHEAD_MS))
      await storeClosures(this.#pool, source.id, placeNotices(notices, await objectsIn(this.#pool, source.bounds, source.id)), now)
    }
    // last: without them all else is there, and they are tried again the next time
    if (source.schedules && due(rows[0]?.schedules_at, OBJECTS_EVERY_MS)) await storeSchedules(this.#pool, source.id, await source.schedules(), now)
  }
}

/** Replaces a source's objects; routes and tracks past one that changed are looked at again. */
export async function storeObjects(pool: Pool, source: string, objects: RegisterObject[], now: Date): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM waterway_objects WHERE source = $1', [source])
    if (!objects.length || objects.length < rows[0]!.n * LEAST_SHARE) throw new Error(`register ${source}: only ${objects.length} objects`)
    const rowsJson = JSON.stringify(objects.map((o) => ({ ref: o.ref, kind: o.kind, name: o.name, lon: o.position[0], lat: o.position[1], details: o.details })))
    await client.query(
      `CREATE TEMP TABLE changed ON COMMIT DROP AS
       WITH new AS (
         SELECT e->>'ref' AS ref, e->>'kind' AS kind, e->>'name' AS name, e->'details' AS details,
                ST_SetSRID(ST_MakePoint((e->>'lon')::float8, (e->>'lat')::float8), 4326)::geography AS position
           FROM jsonb_array_elements($2::jsonb) AS e),
       old AS (SELECT * FROM waterway_objects WHERE source = $1)
       SELECT coalesce(new.ref, old.ref) AS ref, new.kind, new.name, new.details, new.position, old.position AS was
         FROM new FULL JOIN old USING (ref)
        WHERE new.ref IS NULL OR old.ref IS NULL
           OR (new.kind, new.name, new.details, ST_AsBinary(new.position)) IS DISTINCT FROM (old.kind, old.name, old.details, ST_AsBinary(old.position))`,
      [source, rowsJson],
    )
    await client.query('DELETE FROM waterway_objects WHERE source = $1 AND ref IN (SELECT ref FROM changed)', [source])
    await client.query('INSERT INTO waterway_objects (source, ref, kind, name, position, details) SELECT $1, ref, kind, name, position, details FROM changed WHERE kind IS NOT NULL', [source])
    const near = (geom: string) => `EXISTS (SELECT 1 FROM changed c WHERE ST_DWithin(${geom}, coalesce(c.position, c.was), ${CHANGED_NEAR_M}))`
    await client.query(`UPDATE planned_routes SET features_checked_at = NULL WHERE features_checked_at IS NOT NULL AND ${near('geom')}`)
    await client.query(`UPDATE tracks SET features_key = NULL WHERE features_key IS NOT NULL AND ${near('geom')}`)
    await client.query('INSERT INTO waterway_sources (source, objects_at) VALUES ($1, $2) ON CONFLICT (source) DO UPDATE SET objects_at = $2', [source, now])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Replaces a source's opening times. */
export async function storeSchedules(pool: Pool, source: string, schedules: Schedule[], now: Date): Promise<void> {
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM waterway_schedules WHERE source = $1', [source])
  if (!schedules.length || schedules.length < rows[0]!.n * LEAST_SHARE) throw new Error(`register ${source}: only ${schedules.length} schedules`)
  await pool.query(
    `WITH new AS (SELECT e->>'ref' AS ref, e->>'zone' AS zone, e->'hours' AS hours FROM jsonb_array_elements($2::jsonb) AS e),
          gone AS (DELETE FROM waterway_schedules WHERE source = $1 AND ref NOT IN (SELECT ref FROM new)),
          noted AS (INSERT INTO waterway_sources (source, schedules_at) VALUES ($1, $3) ON CONFLICT (source) DO UPDATE SET schedules_at = $3)
     INSERT INTO waterway_schedules (source, ref, zone, hours) SELECT $1, ref, zone, hours FROM new
         ON CONFLICT (source, ref) DO UPDATE SET zone = excluded.zone, hours = excluded.hours`,
    [source, JSON.stringify(schedules), now],
  )
}

export async function storeClosures(pool: Pool, source: string, closures: ClosureRow[], now: Date): Promise<void> {
  // one statement: readers see the old ones or the new ones
  await pool.query(
    `WITH gone AS (DELETE FROM waterway_closures WHERE source = $1),
          noted AS (INSERT INTO waterway_sources (source, notices_at) VALUES ($1, $3) ON CONFLICT (source) DO UPDATE SET notices_at = $3)
     INSERT INTO waterway_closures (source, ref, part, effect, from_ts, until_ts)
     SELECT $1, e->>'ref', e->>'part', e->>'effect', (e->>'from')::timestamptz, (e->>'until')::timestamptz FROM jsonb_array_elements($2::jsonb) AS e`,
    [source, JSON.stringify(closures), now],
  )
}

/** The bridges and locks in a box (west, south, east, north). */
export async function objectsIn(pool: Pool, [w, s, e, n]: [number, number, number, number], source?: string): Promise<RegisterObject[]> {
  const { rows } = await pool.query<Omit<RegisterObject, 'position'> & { lon: number; lat: number }>(
    `SELECT source, ref, kind, name, ST_X(position::geometry) AS lon, ST_Y(position::geometry) AS lat, details FROM waterway_objects
      WHERE position::geometry && ST_MakeEnvelope($1, $2, $3, $4, 4326) AND ($5::text IS NULL OR source = $5) ORDER BY source, ref`,
    [w, s, e, n, source ?? null],
  )
  return rows.map(({ lon, lat, ...o }) => ({ ...o, position: [lon, lat] }))
}

/**
 * The same with the closures under way, for the suggested routes: one still to come says nothing there, and neither does one
 * over before a boat can be there, setting out now (`speed` in m/s, straight across).
 */
export async function listingsIn(pool: Pool, box: [number, number, number, number], from: number[], speed: number, now = new Date()): Promise<Listing[]> {
  const objects = await objectsIn(pool, box)
  const closures = await closuresOf(pool, objects, now)
  return objects.map((o) => {
    const closure = closureOf(closures.get(keyOf(o)), partsOf(o).length, now)
    const soonest = now.getTime() + (metresApart(from, o.position) / speed) * 1000
    return closure && closure.from <= now && (closure.until?.getTime() ?? Infinity) > soonest ? { ...o, closure } : o
  })
}

/** Those within `metres` of a line. */
export async function objectsAlong(pool: Pool, line: number[][], metres: number): Promise<RegisterObject[]> {
  const [lons, lats] = [line.map((p) => p[0]!), line.map((p) => p[1]!)]
  const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b))
  const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b))
  const [w, s, e, n] = [min(lons), min(lats), max(lons), max(lats)]
  const { rows } = await pool.query<Omit<RegisterObject, 'position'> & { lon: number; lat: number }>(
    `SELECT source, ref, kind, name, ST_X(position::geometry) AS lon, ST_Y(position::geometry) AS lat, details FROM waterway_objects
      WHERE position::geometry && ST_Expand(ST_MakeEnvelope($1, $2, $3, $4, 4326), 0.02)
        AND ST_DWithin(position, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326)::geography, $6) ORDER BY source, ref`,
    [w, s, e, n, JSON.stringify({ type: 'LineString', coordinates: line }), metres],
  )
  return rows.map(({ lon, lat, ...o }) => ({ ...o, position: [lon, lat] }))
}

/** The closures of these objects that are not over, by `keyOf`; none when the register was out of reach for days. */
export async function closuresOf(pool: Pool, objects: { source: string; ref: string }[], now = new Date()): Promise<Map<string, ClosureRow[]>> {
  const found = new Map<string, ClosureRow[]>()
  if (!objects.length) return found
  const { rows } = await pool.query<ClosureRow>(
    `SELECT c.source, c.ref, c.part, c.effect, c.from_ts AS "from", c.until_ts AS until
       FROM waterway_closures c JOIN waterway_sources s USING (source)
      WHERE (c.source, c.ref) IN (SELECT * FROM unnest($1::text[], $2::text[]))
        AND (c.until_ts IS NULL OR c.until_ts > $3) AND s.notices_at > $4
      ORDER BY c.from_ts`,
    [objects.map((o) => o.source), objects.map((o) => o.ref), now, new Date(now.getTime() - STALE_MS)],
  )
  for (const r of rows) found.set(keyOf(r), [...(found.get(keyOf(r)) ?? []), r])
  return found
}

/** What is to be said about an object with so many `parts` (`partsOf`): under way first, else the next; one part of several says nothing. */
export function closureOf(rows: ClosureRow[] | undefined, parts = 1, now = new Date()): Closure | null {
  if (!rows?.length) return null
  const started = (r: ClosureRow) => r.from <= now
  const whole = rows.filter((r) => r.part === '')
  // out of service: `closed` weighs more, then the one that lasts longer
  const last = (r: Closure) => r.until?.getTime() ?? Infinity
  const worst = (list: ClosureRow[]) => [...list].sort((a, b) => Number(b.effect === 'closed') - Number(a.effect === 'closed') || last(b) - last(a))[0]
  const under = worst(whole.filter(started))
  if (under) return { effect: under.effect, from: under.from, until: under.until }
  const shut = new Map<string, ClosureRow>()
  for (const r of rows) if (r.part && started(r) && last(r) >= last(shut.get(r.part) ?? r)) shut.set(r.part, r)
  if (shut.size && shut.size >= parts) {
    const all = [...shut.values()]
    const first = all.reduce((a, b) => (last(b) < last(a) ? b : a))
    return { effect: first.effect, from: all.reduce((a, b) => (b.from > a.from ? b : a)).from, until: first.until }
  }
  const next = whole.find((r) => !started(r))
  return next ? { effect: next.effect, from: next.from, until: next.until } : null
}
