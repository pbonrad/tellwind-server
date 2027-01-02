import type { Latest as NewestRecord, Position } from '../api/schema.gen.ts'
import { PATHS } from '../dashboard/values.ts'

/**
 * Live on board (2027-01-02): what the boat's own Signal K streams, as the dashboard's components take it. Pure; the
 * connection is in `link.ts`. Ages are measured on the boat's clock: the device's may be off.
 */

/** An instrument silent for longer shows no value rather than an old one. */
export const VALUE_MS = 10_000
/** "Live" as long as an instrument sends this often. */
export const LIVE_MS = 5_000
/** Battery monitors send seldom. */
const BATTERY_MS = 5 * 60_000
/** Ships at anchor report every 3 minutes; faded and then gone after these. */
export const SHIP_OLD_MS = 6 * 60_000
const SHIP_GONE_MS = 10 * 60_000
/** Slower is lying still (m/s, half a knot). */
const STILL = 0.25

const ANGLES: ReadonlySet<string> = new Set([PATHS.cog, PATHS.headingTrue, PATHS.headingMagnetic, PATHS.awa, PATHS.twa, PATHS.twd])
const INSTRUMENTS: ReadonlySet<string> = new Set(Object.values(PATHS).filter((p) => p !== PATHS.roll))
const BATTERY = /^electrical\.batteries\.[^.]+\.(capacity\.stateOfCharge|voltage|current)$/
type Latest = NonNullable<NewestRecord>
const POSITION = 'navigation.position'

interface Value {
  value: unknown
  /** When it came (this device's clock). */
  at: number
}
interface Vessel {
  values: Map<string, Value>
  /** When its position was taken (the boat's clock). */
  fixed: number | null
}
export interface Stream {
  /** The boat's own context, `vessels.urn:…`, from the greeting. */
  self: string | null
  vessels: Map<string, Vessel>
  /** The newest time the boat has sent, and when it came. */
  clock: { boat: number; at: number } | null
}

export const newStream = (): Stream => ({ self: null, vessels: new Map(), clock: null })

interface Delta {
  self?: string
  context?: string
  updates?: Array<{ timestamp?: string; values?: Array<{ path: string; value: unknown; timestamp?: string }> }>
}

/** What is asked for: the boat's instruments every second, the other ships every two. */
export const SUBSCRIPTIONS = [
  { context: 'vessels.self', subscribe: [POSITION, ...INSTRUMENTS, 'electrical.batteries.*'].map((path) => ({ path, period: 1000 })) },
  {
    context: 'vessels.*',
    subscribe: ['', POSITION, PATHS.cog, PATHS.sog, PATHS.headingTrue, 'navigation.state', 'design.aisShipType'].map((path) => ({ path, period: 2000 })),
  },
]

/** Takes one message of the stream in; anything that is not understood is left out. */
export function receive(stream: Stream, message: unknown, now: number): void {
  if (typeof message !== 'object' || message === null) return
  const d = message as Delta
  if (typeof d.self === 'string') stream.self = d.self.startsWith('vessels.') ? d.self : `vessels.${d.self}`
  if (!Array.isArray(d.updates)) return
  const context = !d.context || d.context === 'vessels.self' ? stream.self : d.context
  if (!context?.startsWith('vessels.')) return
  let vessel = stream.vessels.get(context)
  if (!vessel) stream.vessels.set(context, (vessel = { values: new Map(), fixed: null }))
  for (const u of d.updates) {
    for (const v of Array.isArray(u?.values) ? u.values : []) {
      if (typeof v?.path !== 'string') continue
      const ts = Date.parse(v.timestamp ?? u.timestamp ?? '')
      if (Number.isFinite(ts) && (!stream.clock || ts > stream.clock.boat)) stream.clock = { boat: ts, at: now }
      if (v.path === POSITION) vessel.fixed = Number.isFinite(ts) ? ts : null
      // the vessel's own facts come under an empty path, a few at a time
      const facts = v.path === '' && typeof v.value === 'object' ? { ...(vessel.values.get('')?.value as object | undefined), ...v.value } : v.value
      vessel.values.set(v.path, { value: facts, at: now })
    }
  }
}

const positionOf = (v: unknown): Position | null => {
  const p = v as Partial<Position> | null | undefined
  return typeof p?.latitude === 'number' && typeof p.longitude === 'number' && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180
    ? { latitude: p.latitude, longitude: p.longitude }
    : null
}
const numberOf = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Is the boat itself sending, not only the connection open? */
export function isLive(stream: Stream, now: number): boolean {
  const own = stream.self ? stream.vessels.get(stream.self) : undefined
  return !!own && [...own.values].some(([path, v]) => (path === POSITION || INSTRUMENTS.has(path)) && v.value !== null && now - v.at <= LIVE_MS)
}

/** True wind from the apparent and the boat's speed: the plugin's calculation (signalk-tellwind, trueWind.ts). */
function trueWind(awa: number, aws: number, speed: number) {
  const x = Math.cos(awa) * aws - speed
  const y = Math.sin(awa) * aws
  return { angle: aws < 1e-9 ? awa : Math.atan2(y, x), speed: Math.hypot(x, y) }
}

/** The boat now, in the shape of its newest record. */
export function ownLatest(stream: Stream, now: number): Latest {
  const own = stream.self ? stream.vessels.get(stream.self) : undefined
  const live = new Map<string, number>()
  let position: Position | null = null
  for (const [path, v] of own?.values ?? []) {
    const battery = BATTERY.test(path)
    if (now - v.at > (battery ? BATTERY_MS : VALUE_MS)) continue
    if (path === POSITION) position = positionOf(v.value)
    else if (battery || INSTRUMENTS.has(path)) {
      const n = numberOf(v.value)
      if (n !== null) live.set(path, n)
    }
  }
  const [awa, aws] = [live.get(PATHS.awa), live.get(PATHS.aws)]
  const speed = live.get(PATHS.stw) ?? live.get(PATHS.sog)
  if (awa !== undefined && aws !== undefined && speed !== undefined) {
    const wind = trueWind(awa, aws, speed)
    if (!live.has(PATHS.tws)) live.set(PATHS.tws, wind.speed)
    if (!live.has(PATHS.twa)) live.set(PATHS.twa, wind.angle)
  }
  const ts = new Date(now).toISOString()
  return {
    ts,
    intervalSeconds: 1,
    values: Object.fromEntries([...live].map(([path, n]) => [path, ANGLES.has(path) ? { mean: n, spread: 0, n: 1 } : { avg: n, min: n, max: n, n: 1 }])),
    position: position && { ...position, ts },
  }
}

export interface Ship {
  id: string
  /** Its name, else its MMSI. */
  name: string | null
  type: string | null
  position: Position
  /** Where its bow points: the heading, under way else the course; null = not known. */
  direction: number | null
  course: number | null
  speed: number | null
  lying: 'anchored' | 'moored' | 'still' | null
  /** How old its position is (ms). */
  age: number
}

const textOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** The other ships with a position of the last minutes; older ones are forgotten. */
export function shipsOf(stream: Stream, now: number): Ship[] {
  const clock = stream.clock ? stream.clock.boat + (now - stream.clock.at) : now
  const ships: Ship[] = []
  for (const [id, { values, fixed }] of stream.vessels) {
    if (id === stream.self) continue
    const seen = values.get(POSITION)
    const age = seen ? Math.max(now - seen.at, fixed === null ? 0 : clock - fixed) : Infinity
    if (seen && age > SHIP_GONE_MS) {
      stream.vessels.delete(id)
      continue
    }
    const get = (path: string) => values.get(path)?.value
    const position = positionOf(seen?.value)
    if (!position) continue
    const speed = numberOf(get(PATHS.sog))
    const course = numberOf(get(PATHS.cog))
    const state = get('navigation.state')
    const still = (speed ?? 0) < STILL
    const facts = get('') as { name?: unknown; mmsi?: unknown } | undefined
    ships.push({
      id,
      name: textOf(facts?.name) ?? textOf(facts?.mmsi) ?? /mmsi:(\d+)$/.exec(id)?.[1] ?? null,
      type: textOf((get('design.aisShipType') as { name?: unknown } | null | undefined)?.name),
      position,
      direction: numberOf(get(PATHS.headingTrue)) ?? (still ? null : course),
      course: still ? null : course,
      speed,
      lying: !still ? null : state === 'anchored' || state === 'moored' ? state : 'still',
      age,
    })
  }
  return ships
}
