import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { distances, part, perDegree } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import { sameWater, shipRouteAt, shipRoutes, type ShipRoute } from './ship-routes.ts'

type Place = [number, number]

/**
 * Traffic separation schemes in the Seamap tiles (OpenStreetMap), as the router needs them (routing/schemes.ts). A lane is a line
 * drawn the way its traffic goes (checked 2026-12-28 on 49 lanes from Scilly to the Kadetrinne: the separation zone lies to port of 30, of none to starboard only).
 * How wide it is only the zones and outer boundaries beside it tell. May be missing or out of date: not for navigation.
 */
export interface MappedSchemes {
  lanes: Place[][]
  /** Separation zones, each with its rings (even-odd). */
  zones: Place[][][]
  /** Every line a lane may end at to its sides: the edges of zones, separation lines and outer boundaries. */
  edges: Place[][]
}

export function schemesIn(tiles: Tile[], zoom: number): MappedSchemes {
  const n = 2 ** zoom
  const found: MappedSchemes = { lanes: [], zones: [], edges: [] }
  for (const t of tiles) {
    if (!t.data) continue
    const layer = new VectorTile(new PbfReader(t.data)).layers.seamark
    for (let i = 0; i < (layer?.length ?? 0); i++) {
      const f = layer!.feature(i)
      const type = String(f.properties['seamark:type'] ?? f.properties.type ?? '')
      if (f.type === 1 || !/^separation_(lane|zone|line|boundary)$/.test(type)) continue
      const lines = f.loadGeometry().map((l) => l.map((p): Place => [mercatorLon(t.x + p.x / f.extent, n), mercatorLat(t.y + p.y / f.extent, n)]))
      if (type === 'separation_lane') {
        if (f.type === 2) found.lanes.push(...lines)
        continue
      }
      if (type === 'separation_zone' && f.type === 3) found.zones.push(lines)
      found.edges.push(...lines)
    }
  }
  return found
}

/** Tiles are read this far around a line: what bounds a lane may lie that far to its side (m). */
export const LANES_WITHIN_M = 9260
const SAMPLE_M = 100
/** Between two lanes without a mapped zone between them: still the same crossing (m). */
const JOIN_LANES_M = 1000

/** `type` null: only OpenStreetMap knows it. */
export interface LanesStretch extends ShipRoute {
  /** From the line's start along it (m). */
  from: number
  to: number
  /** Its middle and its line, [lon, lat]. */
  middle: Place
  line: Place[]
}

type Leg = readonly [Place, Place]

/** Where two legs cross, as a share of the first; null: they do not. */
function crossing([a, b]: Leg, [c, d]: Leg): number | null {
  const [px, py, qx, qy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]]
  const det = px * qy - py * qx
  if (!det) return null
  const t = ((c[0] - a[0]) * qy - (c[1] - a[1]) * qx) / det
  const s = ((c[0] - a[0]) * py - (c[1] - a[1]) * px) / det
  return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? t : null
}

/**
 * Where a line ([lon, lat]) lies in the lanes of traffic separation schemes ("On the way", 0.38; owner, 2026-12-28: one entry for a scheme, only for how
 * long), with the separation zones between them; in order along it. Lanes as in routing/schemes.ts. What each really is, official data says where it knows
 * (ship-routes.ts): a clearway beside a scheme is an entry of its own.
 */
export function lanesAlong(line: number[][], tiles: Tile[], zoom: number, official = shipRoutes()): LanesStretch[] {
  const mapped = schemesIn(tiles, zoom)
  if (!mapped.lanes.length) return []
  const along = distances(line)
  const length = along.at(-1)!
  const [latM, lonM] = perDegree(line[0]![1]!)
  // in metres, near enough over a lane's width
  const flat = ([lon, lat]: readonly number[]): Place => [lon! * lonM, lat! * latM]
  const legs = (lines: Place[][]): Leg[] => lines.flatMap((l) => l.slice(1).map((b, k): Leg => [flat(l[k]!), flat(b)]))
  const edges = legs(mapped.edges)
  const zones = mapped.zones.map((rings) => rings.map((r) => r.map(flat)))
  /** How far it is from a place to the first edge, (`ux`, `uy`) a metre long; Infinity: none in reach. */
  const toEdge = (p: Place, ux: number, uy: number) => {
    const far: Leg = [p, [p[0] + ux * LANES_WITHIN_M, p[1] + uy * LANES_WITHIN_M]]
    return edges.reduce((best, e) => Math.min(best, (crossing(far, e) ?? Infinity) * LANES_WITHIN_M), Infinity)
  }
  const lanes = legs(mapped.lanes)
  const inLane = (p: Place) =>
    lanes.some(([a, b]) => {
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
      const leg = Math.hypot(dx, dy)
      if (!leg) return false
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / leg ** 2
      if (t < 0 || t > 1) return false
      // to the left of the lane's line
      const off = (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / leg
      if (Math.abs(off) > LANES_WITHIN_M) return false
      const foot: Place = [a[0] + t * dx, a[1] + t * dy]
      const [ux, uy] = [(-dy / leg) * (off < 0 ? -1 : 1), (dx / leg) * (off < 0 ? -1 : 1)]
      const here = toEdge(foot, ux, uy)
      // with no outer boundary on the map it is as wide there as on its other side; with nothing at all it is none
      const side = here < Infinity ? here : toEdge(foot, -ux, -uy)
      return side < Infinity && Math.abs(off) <= side
    })
  const inZone = (p: Place) =>
    zones.some((rings) => {
      let odd = false
      for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i]![1] > p[1] !== r[j]![1] > p[1] && p[0] < ((r[j]![0] - r[i]![0]) * (p[1] - r[i]![1])) / (r[j]![1] - r[i]![1]) + r[i]![0]) odd = !odd
      return odd
    })
  const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
  const step = length / parts
  /** Each lane by itself; `joined`: the same crossing as the one before. */
  const runs: { from: number; to: number; joined: boolean }[] = []
  /** Since the last lane there was nothing but zones. */
  let zone = false
  for (let k = 0; k < parts; k++) {
    const p = flat(part(line, along, (k + 0.5) * step, (k + 0.5) * step)[0]!)
    if (inLane(p)) {
      const last = runs.at(-1)
      if (last && k * step - last.to < step / 2) last.to = (k + 1) * step
      else runs.push({ from: k * step, to: (k + 1) * step, joined: last !== undefined && (zone || k * step - last.to <= JOIN_LANES_M) })
      zone = true
    } else if (zone && !inZone(p)) zone = false
  }
  const stretch = ({ from, to }: { from: number; to: number }) => ({ from, to, middle: part(line, along, (from + to) / 2, (from + to) / 2)[0]! as Place, line: part(line, along, from, to) as Place[] })
  const known = (s: ReturnType<typeof stretch>) => shipRouteAt(s, mapped.lanes, official)
  const crossings: { from: number; to: number; type: ShipRoute['type'] }[] = []
  for (const r of runs) {
    const { type } = known(stretch(r))
    const last = crossings.at(-1)
    if (last && r.joined && sameWater(last.type, type)) {
      last.to = r.to
      last.type ??= type
    } else crossings.push({ from: r.from, to: r.to, type })
  }
  return crossings.map((c) => {
    const s = stretch(c)
    return { ...s, ...known(s) }
  })
}
