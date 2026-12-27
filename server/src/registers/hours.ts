import type { Pool } from '../db.ts'

/**
 * When a bridge or lock is worked for leisure boats, by an official register (0.37, owner's decisions 2026-12-27): by season, weekday,
 * holiday and single days, in local time. As the register says it, never by hand; notes in words are shown, not understood. Pure but for the reading.
 */

/** Minutes after local midnight; `call`: only when asked for. */
export type Slot = [from: number, to: number, how: 'yes' | 'call']
export type Holiday = 'NEW_YEAR' | 'GOOD_FRIDAY' | 'EASTER' | 'KINGS_DAY' | 'LIBERATION_DAY' | 'ASCENSION' | 'PENTECOST' | 'CHRISTMAS'

export interface Hours {
  /** From that day of the year ("04-01") until the next one's; `days` from Monday. */
  seasons: { from: string; days: Slot[][] }[]
  /** Go before the season's weekday; `offset`: days after the holiday. */
  holidays: { day: Holiday; offset: number; slots: Slot[] }[]
  /** Single days, every year ("12-24") or once ("2027-05-04"); go before all. */
  dates: { day: string; slots: Slot[] }[]
}

export interface Schedule {
  ref: string
  /** IANA time zone. */
  zone: string
  hours: Hours
}

/** A time it is worked (ms). */
export interface Window {
  from: number
  to: number
  call: boolean
}

const DAY = 86_400_000
const MINUTE = 60_000

/** A calendar day as ms of its midnight in UTC: only a name for the day. */
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

/** Easter Sunday (Gregorian; Meeus, Jones, Butcher). */
export function easter(year: number): number {
  const a = year % 19
  const [b, c] = [Math.floor(year / 100), year % 100]
  const g = Math.floor((8 * b + 13) / 25)
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return dayOf(year, Math.floor(n / 31), (n % 31) + 1)
}

export function holiday(day: Holiday, year: number): number {
  switch (day) {
    case 'NEW_YEAR':
      return dayOf(year, 1, 1)
    case 'GOOD_FRIDAY':
      return easter(year) - 2 * DAY
    case 'EASTER':
      return easter(year)
    case 'KINGS_DAY': {
      const on = dayOf(year, 4, 27)
      return new Date(on).getUTCDay() === 0 ? on - DAY : on
    }
    case 'LIBERATION_DAY':
      return dayOf(year, 5, 5)
    case 'ASCENSION':
      return easter(year) + 39 * DAY
    case 'PENTECOST':
      return easter(year) + 49 * DAY
    case 'CHRISTMAS':
      return dayOf(year, 12, 25)
  }
}

/** The slots of a calendar day (`dayOf`). */
export function slotsOn(hours: Hours, day: number): Slot[] {
  const iso = new Date(day).toISOString().slice(0, 10)
  const ofYear = iso.slice(5)
  const single = hours.dates.find((d) => d.day === iso) ?? hours.dates.find((d) => d.day === ofYear)
  if (single) return single.slots
  const year = Number(iso.slice(0, 4))
  // New Year's Eve is a day before a holiday of the next year
  const on = hours.holidays.filter((h) => [year, year + 1].some((y) => holiday(h.day, y) + h.offset * DAY === day))
  const free = on.find((h) => h.offset === 0) ?? on[0]
  if (free) return free.slots
  const seasons = [...hours.seasons].sort((a, b) => (a.from < b.from ? -1 : 1))
  // before the year's first one the last one still goes on
  const season = seasons.findLast((s) => s.from <= ofYear) ?? seasons.at(-1)
  return season?.days[(new Date(day).getUTCDay() + 6) % 7] ?? []
}

const clocks = new Map<string, Intl.DateTimeFormat>()
/** How far a zone's clocks are ahead of UTC (ms), by zone and hour: asking is slow, and the same hours come again and again. */
const ahead = new Map<string, number>()
/** What a zone's clocks show at a time, as if it were UTC (ms). */
function shown(zone: string, ms: number): number {
  const key = `${zone} ${Math.floor(ms / 3_600_000)}`
  const known = ahead.get(key)
  if (known !== undefined) return ms + known
  const on = Math.floor(ms / MINUTE) * MINUTE
  if (ahead.size > 20_000) ahead.clear()
  ahead.set(key, asked(zone, on) - on)
  return ms + ahead.get(key)!
}
function asked(zone: string, ms: number): number {
  let f = clocks.get(zone)
  if (!f) clocks.set(zone, (f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })))
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]))
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!)
}
/** The time at which a zone's clocks show this (ms as if UTC). */
function local(zone: string, at: number): number {
  const once = at - (shown(zone, at) - at)
  return at - (shown(zone, once) - once)
}

/** Longer ahead the next opening is not looked for (days). */
const LOOK_AHEAD = 370

/** When it is worked between two times (ms), and the first time after them; none at all: not within a year. */
export function windowsOf({ zone, hours }: Pick<Schedule, 'zone' | 'hours'>, from: number, to: number): Window[] {
  const today = Math.floor(shown(zone, from) / DAY) * DAY
  const out: Window[] = []
  const add = (w: Window) => {
    const last = out.at(-1)
    if (last && last.call === w.call && w.from <= last.to) last.to = Math.max(last.to, w.to)
    else out.push(w)
  }
  // the day before too: a slot may end after midnight
  for (let k = -1; k <= LOOK_AHEAD; k++) {
    const day = today + k * DAY
    const slots = slotsOn(hours, day)
    if (!slots.length) continue
    // where two overlap, worked anyway goes before on call
    const edges = [...new Set(slots.flatMap(([a, b]) => [a, b]))].sort((a, b) => a - b)
    for (let i = 1; i < edges.length; i++) {
      const [a, b] = [edges[i - 1]!, edges[i]!]
      const here = slots.filter((s) => s[0] <= a && s[1] >= b)
      if (here.length) add({ from: local(zone, day + a * MINUTE), to: local(zone, day + b * MINUTE), call: here.every((s) => s[2] === 'call') })
    }
    if (out.length && out.at(-1)!.from > to) break
  }
  return out.filter((w) => w.to > from)
}

/** Windows are worked out this far around now: a passage of days, left within the forecast. */
const BEFORE_MS = 2 * DAY
const AFTER_MS = 21 * DAY

/** When a planned route's bridges and locks are worked, by their ids in "On the way"; those without known times are missing. */
export async function openingWindows(pool: Pool, routeId: string, now = Date.now()): Promise<Map<string, Window[][]>> {
  const { rows } = await pool.query<{ id: string; zone: string; hours: Hours }>(
    `SELECT f.id::text, s.zone, s.hours
       FROM route_features f
       CROSS JOIN LATERAL (SELECT f.details->'register' AS r
                           UNION ALL SELECT jsonb_array_elements(f.details->'register'->'others')) x
       JOIN waterway_objects o ON o.source = x.r->>'source' AND o.ref = x.r->>'ref'
       JOIN waterway_schedules s ON s.source = o.source AND s.ref = o.details->>'hours'
      WHERE f.route_id = $1 AND f.kind IN ('bridge', 'lock')`,
    [routeId],
  )
  const found = new Map<string, Window[][]>()
  for (const r of rows) found.set(r.id, [...(found.get(r.id) ?? []), windowsOf(r, now - BEFORE_MS, now + AFTER_MS)])
  return found
}
