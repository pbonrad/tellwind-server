import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { distances, part, perDegree } from '../geo/line.ts'

type Place = [number, number]

/**
 * What a ships' route really is (owner, 2026-12-30: IJmuiden to Lowestoft showed four "Traffic lanes" and none was a scheme's). OpenStreetMap tags
 * clearways and recommended routes as lanes of a separation scheme too, so it says where a lane lies, and official data what it is; deep-water routes,
 * of which it has only the edges, come from the official data alone. In the image (`server/data/ship-routes.json.gz`, built by `scripts/ship-routes/build.mjs`):
 * Rijkswaterstaat's for Dutch waters, the UK Hydrographic Office's and Shom's for British and French ones; the Baltic's are fetched (helcom.ts). May be out of date: not for navigation.
 */
export interface ShipRoute {
  /** A traffic separation scheme, a clearway, recommended or two-way route, a deep-water route; null: no official data. */
  type: 'scheme' | 'shipping' | 'deep' | null
  /** The scheme's without "TSS", or the route's as it follows "Shipping route" and "Deep-water route" (owner, 2026-12-30: "near IJmuiden"); null: not known, or several meet there. */
  name: string | null
}

export interface ShipRoutes {
  /** The lines beside lanes. */
  edges: { type: 'scheme' | 'shipping'; name: string | null; line: Place[] }[]
  /** Separation zones with their rings (even-odd). */
  zones: { name: string | null; rings: Place[][] }[]
  /** The lanes and zones of schemes as areas, where a country has them, and two-way routes (`shipping`). */
  areas: { type: 'scheme' | 'shipping'; name: string | null; rings: Place[][] }[]
  /** Deep-water routes, each a polygon's rings; parts may touch or lie over each other. */
  deep: { name: string | null; rings: Place[][] }[]
}

let bundled: ShipRoutes | undefined
export const shipRoutes = (): ShipRoutes => (bundled ??= JSON.parse(gunzipSync(readFileSync(new URL('../../data/ship-routes.json.gz', import.meta.url))).toString('utf8')) as ShipRoutes)

/** An official edge is a lane's when it lies this near to where the line enters or leaves it (m) and runs within so many radians of its direction; one that ends more than `past` (m) before is none. */
const EDGE = { near: 556, turned: (25 * Math.PI) / 180, past: 100 }
/** Parts of a deep-water route with less than this between them are one (m), and less than this of a lane beside one is no entry. */
const SLIVER_M = 500
/** Lanes are a scheme's when this share of them lies in its areas; one with less than `named` of them does not count for the name. */
const AREAS = { most: 0.5, named: 0.1 }

/** The name all agree on; null: they do not, or have none. */
const oneName = (names: (string | null)[]): string | null => (new Set(names).size === 1 ? names[0]! : null)

/** Where along a line it lies in a polygon (m), in order. */
function within(line: number[][], along: number[], rings: Place[][]): { from: number; to: number }[] {
  const all = rings.flat()
  const [west, east] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))]
  const [south, north] = [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))]
  const inside = (x: number, y: number) => {
    let odd = false
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i]![1] > y !== r[j]![1] > y && x < ((r[j]![0] - r[i]![0]) * (y - r[i]![1])) / (r[j]![1] - r[i]![1]) + r[i]![0]) odd = !odd
    return odd
  }
  const found: { from: number; to: number }[] = []
  for (let k = 1; k < line.length; k++) {
    const [ax, ay, bx, by] = [line[k - 1]![0]!, line[k - 1]![1]!, line[k]![0]!, line[k]![1]!]
    if (Math.max(ax, bx) < west || Math.min(ax, bx) > east || Math.max(ay, by) < south || Math.min(ay, by) > north) continue
    const cuts = [0, 1]
    for (const r of rings) {
      for (let i = 1; i < r.length; i++) {
        const [cx, cy, ex, ey] = [r[i - 1]![0], r[i - 1]![1], r[i]![0] - r[i - 1]![0], r[i]![1] - r[i - 1]![1]]
        const det = (bx - ax) * ey - (by - ay) * ex
        if (!det) continue
        const t = ((cx - ax) * ey - (cy - ay) * ex) / det
        const s = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det
        if (t > 0 && t < 1 && s >= 0 && s <= 1) cuts.push(t)
      }
    }
    cuts.sort((a, b) => a - b)
    const leg = along[k]! - along[k - 1]!
    for (let i = 1; i < cuts.length; i++) {
      const [s, t] = [cuts[i - 1]!, cuts[i]!]
      if (t > s && inside(ax + ((s + t) / 2) * (bx - ax), ay + ((s + t) / 2) * (by - ay))) found.push({ from: along[k - 1]! + s * leg, to: along[k - 1]! + t * leg })
    }
  }
  return found
}

/** How a line runs past a place: how near (m), and there in which direction (radians); only legs whose direction is `ok` count, and at its ends only what is no more than `past` (m) beyond. */
function passing([lon, lat]: Place, line: Place[], ok: (direction: number) => boolean = () => true, past = Infinity): { off: number; direction: number } {
  const [latM, lonM] = perDegree(lat)
  let best = { off: Infinity, direction: 0 }
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = [(line[i - 1]![0] - lon) * lonM, (line[i - 1]![1] - lat) * latM]
    const [dx, dy] = [(line[i]![0] - line[i - 1]![0]) * lonM, (line[i]![1] - line[i - 1]![1]) * latM]
    const size = dx * dx + dy * dy
    if (!size) continue
    const direction = Math.atan2(dy, dx)
    if (!ok(direction)) continue
    const foot = -(ax * dx + ay * dy) / size
    if ((i === 1 && -foot * Math.sqrt(size) > past) || (i === line.length - 1 && (foot - 1) * Math.sqrt(size) > past)) continue
    const t = Math.max(0, Math.min(1, foot))
    const off = Math.hypot(ax + t * dx, ay + t * dy)
    if (off < best.off) best = { off, direction }
  }
  return best
}

/**
 * What the lanes a line crosses are (`stretch`: where it lies in them), by the first of these that applies (checked 2026-12-30 with 200 crossings from
 * the Channel to the German Bight, against the schemes as OpenStreetMap groups them; and as many in British and French ones): most of it lies in a scheme's areas; it goes through a scheme's separation zone; both ends lie at edges
 * of one kind; an end lies at the edge of a scheme's zone (one lane alone, beside a clearway: IJmuiden West Outer); one end lies at an edge.
 * Else, and where the ends disagree, it is not known: old official data never makes a lane something it may not be.
 */
export function shipRouteAt(stretch: { middle: Place; line: Place[] }, lanes: Place[][], official: ShipRoutes = shipRoutes()): ShipRoute {
  const { line, middle } = stretch
  const along = distances(line)
  const scheme = (names: (string | null)[]): ShipRoute => ({ type: 'scheme', name: oneName(names) })
  const length = along.at(-1)!
  const areas = official.areas.map((a) => ({ type: a.type, name: a.name, share: within(line, along, a.rings).reduce((sum, w) => sum + w.to - w.from, 0) / length }))
  const shareOf = (type: 'scheme' | 'shipping') => areas.reduce((sum, a) => sum + (a.type === type ? a.share : 0), 0)
  for (const type of ['scheme', 'shipping'] as const) if (shareOf(type) >= AREAS.most) return { type, name: oneName(areas.filter((a) => a.type === type && a.share >= AREAS.named).map((a) => a.name)) }
  const crossed = official.zones.filter((z) => within(line, along, z.rings).length)
  if (crossed.length) return scheme(crossed.map((z) => z.name))
  const lane = lanes.map((l) => passing(middle, l)).reduce((a, b) => (b.off < a.off ? b : a), { off: Infinity, direction: 0 })
  const beside = (edge: Place[], end: Place) =>
    passing(end, edge, (d) => {
      const turned = Math.abs(d - lane.direction) % Math.PI
      return Math.min(turned, Math.PI - turned) <= EDGE.turned
    }, EDGE.past).off <= EDGE.near
  const ends = [line[0]!, line.at(-1)!]
  const edges = ends.map((end) => official.edges.filter((e) => beside(e.line, end)))
  const [first, last] = edges.map((at) => new Set(at.map((e) => e.type)))
  const both = [...first!].filter((t) => last!.has(t))
  // more than one kind at both: not known
  if (both.length > 1) return { type: null, name: null }
  const zones = official.zones.filter((z) => z.rings.some((r) => ends.some((end) => beside(r, end))))
  /** A clearway's name: the one its edges at both ends share, or the one edge there is has; never one of two. */
  const clearway = (): ShipRoute => {
    const [a, b] = edges.map((at) => at.filter((e) => e.type === 'shipping').map((e) => e.name))
    return { type: 'shipping', name: oneName(a!.length && b!.length ? a!.filter((n) => b!.includes(n)) : [...a!, ...b!]) }
  }
  if (both[0] === 'shipping') return clearway()
  if (zones.length) return scheme(zones.map((z) => z.name))
  const either = new Set([...first!, ...last!])
  const type = both[0] ?? (either.size === 1 ? [...either][0]! : null)
  return type === 'shipping' ? clearway() : { type, name: null }
}

/** Whether two lanes beside each other may be one entry: a clearway beside a scheme is not. */
export const sameWater = (a: ShipRoute['type'], b: ShipRoute['type']): boolean => a === null || b === null || a === b

export interface Stretch extends ShipRoute {
  from: number
  to: number
  middle: Place
  line: Place[]
}

/** Stretches in order, those with less than a sliver between them as one. */
function joined<T extends { from: number; to: number }>(stretches: T[], join: (into: T, next: T) => void = () => undefined): T[] {
  const out: T[] = []
  for (const s of stretches.toSorted((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last && s.from - last.to < SLIVER_M) {
      last.to = Math.max(last.to, s.to)
      join(last, s)
    } else out.push({ ...s })
  }
  return out
}

/**
 * The lanes along a line, in order, with what only the official data knows: schemes without a lane on the map (the Corsica Channel), two-way
 * routes and deep-water routes. Where a deep-water route and a lane both lie, it is the deep-water route.
 */
export function withOfficial(line: number[][], lanes: Stretch[], official: ShipRoutes = shipRoutes()): Stretch[] {
  const along = distances(line)
  const stretch = (from: number, to: number, route: ShipRoute): Stretch => ({
    type: route.type,
    name: route.name,
    from,
    to,
    middle: part(line, along, (from + to) / 2, (from + to) / 2)[0]!,
    line: part(line, along, from, to),
  })
  const named = (areas: { name: string | null; rings: Place[][] }[]) =>
    joined(areas.flatMap((a) => within(line, along, a.rings).map((w) => ({ ...w, names: [a.name] }))), (into, next) => (into.names = [...into.names, ...next.names]))
  const only = (type: 'scheme' | 'shipping', known: Stretch[]) =>
    named(official.areas.filter((a) => a.type === type))
      .filter((s) => s.to - s.from >= SLIVER_M && !known.some((l) => l.from < s.to + SLIVER_M && l.to > s.from - SLIVER_M))
      .map((s) => stretch(s.from, s.to, { type, name: oneName(s.names) }))
  const mapped = [...lanes, ...only('scheme', lanes)]
  const deep = named(official.deep)
  const beside = [...mapped, ...only('shipping', mapped)].flatMap((l) => {
    const over = deep.filter((d) => d.to > l.from && d.from < l.to)
    if (!over.length) return [l]
    const starts = [l.from, ...over.map((d) => d.to)]
    const ends = [...over.map((d) => d.from), l.to]
    return starts.flatMap((from, i) => (ends[i]! - from >= SLIVER_M ? [stretch(from, ends[i]!, l)] : []))
  })
  return [...beside, ...deep.map((d) => stretch(d.from, d.to, { type: 'deep', name: oneName(d.names) }))].sort((a, b) => a.from - b.from)
}
