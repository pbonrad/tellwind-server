import { haversine, type LatLon } from '../tracks/geo.ts'

type Coordinate = [number, number]
interface Following {
  routeId: string
  reverse: boolean
  points: Coordinate[]
  /** The next waypoint. */
  at: number
}
interface Plan {
  rev: string
  destination: { routeId: string; reverse: boolean; along: number | null } | null
  command: { id: string; action: 'start' | 'stop'; routeId: string | null; reverse: boolean; along: number | null } | null
  tracks: { requestId: string; gaps: Array<{ from: string | null; to: string }> } | null
}

const EVERY = 2_000 // ms of real time between questions: a sped-up run sends a record every second
const REACHED = 150 // m
const at = (c: Coordinate) => ({ lat: c[1], lon: c[0] })

/**
 * The Demo Boat's instruments (0.26), as the plugin reports them: they follow the destination's route from leaving on
 * and do what "Send to instruments" and "Stop" ask. A search for tracks (0.29) finds `older`. No Signal K, no pilot; a server that refuses is left alone.
 */
export class SimulatedCourse {
  private following: Following | null = null
  private left = false
  private asked = -Infinity
  private boat: LatLon | null = null

  private readonly o: { url: string; key: string; boat: string; fetchFn?: typeof fetch | undefined; now?: () => number; older?: () => Array<[number, number, number]> }

  constructor(o: SimulatedCourse['o']) {
    this.o = o
  }

  /** After each record: where the boat is, its speed (m/s), and whether it is the run's last one. */
  async step(position: { latitude: number; longitude: number }, sog: number, last: boolean): Promise<void> {
    this.sail({ lat: position.latitude, lon: position.longitude })
    const now = (this.o.now ?? Date.now)()
    if (!last && now - this.asked < EVERY) return
    this.asked = now
    const plan = (await this.request('GET', `plan?features=tracks&boatId=${encodeURIComponent(this.o.boat)}`)) as Plan | undefined
    if (!plan) return
    const { command, destination, tracks } = plan
    if (tracks) {
      const missing = ([ts]: [number, number, number]) => tracks.gaps.some((g) => (g.from === null || ts >= Date.parse(g.from)) && ts <= Date.parse(g.to))
      await this.request('PUT', 'tracks', { boatId: this.o.boat, requestId: tracks.requestId, points: (this.o.older?.() ?? []).filter(missing), done: true, problem: null })
    }
    if (command) this.following = command.action === 'start' && command.routeId ? await this.start(command.routeId, command.reverse, command.along) : null
    else if (!this.left && destination) this.following = await this.start(destination.routeId, destination.reverse, destination.along)
    if (destination) this.left = true
    if (last) this.following = null // arrived
    await this.request('PUT', 'course', {
      boatId: this.o.boat,
      control: true,
      pilotInTrackMode: false,
      pilotModeUnknown: false,
      course: this.course({ lat: position.latitude, lon: position.longitude }, sog),
      command: command && { id: command.id, result: command.action === 'stop' ? 'stopped' : this.following ? 'started' : 'unknown_route' },
    })
  }

  private async start(routeId: string, reverse: boolean, along: number | null): Promise<Following | null> {
    const route = (await this.request('GET', `routes/${routeId}?boatId=${encodeURIComponent(this.o.boat)}`)) as { coordinates: Coordinate[] } | undefined
    if (!route) return null
    const points = reverse ? [...route.coordinates].reverse() : route.coordinates
    let next = 1
    let sailed = haversine(at(points[0]!), at(points[1]!))
    while (next < points.length - 1 && sailed <= (along ?? 0)) sailed += haversine(at(points[next]!), at(points[++next]!))
    return { routeId, reverse, points, at: next }
  }

  /** On to the next waypoint: looked at for every record, as a sped-up boat turns at a mark between two questions. */
  private sail(boat: LatLon): void {
    const before = this.boat ?? boat
    this.boat = boat
    const f = this.following
    while (f && f.at < f.points.length - 1 && passed(before, boat, f.points[f.at - 1]!, f.points[f.at]!)) f.at++
  }

  private course(boat: LatLon, sog: number) {
    const f = this.following
    if (!f) return null
    const [longitude, latitude] = f.points[f.at]!
    const distance = haversine(boat, { lat: latitude, lon: longitude })
    return {
      source: 'signalk',
      routeId: f.routeId,
      reverse: f.reverse,
      pointIndex: f.at,
      pointTotal: f.points.length,
      position: { latitude, longitude },
      name: null,
      distance,
      timeToGo: sog > 0.5 ? distance / sog : null,
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    try {
      const res = await (this.o.fetchFn ?? fetch)(new URL(`/api/v1/boat/${path}`, this.o.url), {
        method,
        headers: { authorization: `Bearer ${this.o.key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      return res.status === 200 ? await res.json() : undefined
    } catch {
      return undefined // the next record tries again
    }
  }
}

/** Came near the waypoint on the way from the last record, or is beyond it as seen along the leg that leads there. */
function passed(before: LatLon, boat: LatLon, from: Coordinate, to: Coordinate): boolean {
  const cos = Math.cos((to[1] * Math.PI) / 180)
  const plane = (p: LatLon) => ({ x: (p.lon - to[0]) * cos, y: p.lat - to[1] })
  const [a, b, start] = [plane(before), plane(boat), plane(at(from))]
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const length = dx * dx + dy * dy
  const f = length ? Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / length)) : 0
  if (haversine({ lat: before.lat + f * (boat.lat - before.lat), lon: before.lon + f * (boat.lon - before.lon) }, at(to)) < REACHED) return true
  return b.x * start.x + b.y * start.y < 0
}
