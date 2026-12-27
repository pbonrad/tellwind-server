import type { RouteWeather } from '../api/schema.gen.ts'

/**
 * When the boat passes a place of the route at the departure of `answer` (ms): between the forecast's points around it, with
 * the wait at each lock and bridge; at one, when it gets there. `distance`: from the route's start (m), also when it is
 * sailed from its end.  Null where it sets out, and past a lock or bridge that is closed for longer than it waits (0.37).
 */
export function passingTimes({ points, pace, depart, arrive, distance: length, reverse }: Pick<RouteWeather, 'points' | 'pace' | 'depart' | 'arrive' | 'distance' | 'reverse'>): (distance: number) => number | null {
  const [start, end] = [Date.parse(depart), Date.parse(arrive)]
  const closed = pace.stops.find((s) => s.closed)
  const known = [
    ...points.map((p) => ({ along: p.along, at: Date.parse(p.ts) })),
    ...pace.stops.flatMap((s) => [{ along: s.along, at: Date.parse(s.ts) }, { along: s.along, at: Date.parse(s.ts) + (s.wait + s.seconds) * 1000 }]),
    { along: length, at: end },
  ].sort((a, b) => a.along - b.along || a.at - b.at)
  return (distance) => {
    const along = reverse ? length - distance : distance
    if (along <= 0 || (closed && along > closed.along)) return null
    const i = known.findIndex((k) => k.along >= along)
    if (i < 0) return end
    const next = known[i]!
    const before = known[i - 1] ?? { along: 0, at: start }
    const span = next.along - before.along
    return span > 0 ? before.at + ((next.at - before.at) * (along - before.along)) / span : next.at
  }
}
