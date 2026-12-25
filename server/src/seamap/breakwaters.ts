import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { distances, nearestOn, perDegree } from '../geo/line.ts'
import type { Tile } from '../geo/tiles.ts'
import { SEAMAP_ZOOM } from './tiles.ts'

/**
 * Breakwaters, moles, groynes and training walls (2026-12-25: off Lelystad every suggestion went straight through 1.8 km of
 * stones that the depths show as a few shallow spots): `shoreline_construction` in the Seamap tiles, a line or an area.
 * They close the way of a suggestion (routing/walls.ts), and a planned route that crosses one is told so.
 * Not piers and fenders: inside harbours a berth is right beside them, and a drawn line often starts across one.
 */
const KINDS = new Set(['breakwater', 'mole', 'groyne', 'training_wall'])
/** Crossed again within so much (m) it is the same place: in and out of an area, or a corner. */
const SAME_M = 100

type Place = [number, number]

export interface Breakwater {
  osmId: number | null
  name: string | null
  legs: [Place, Place][]
}

export function breakwatersIn(tile: Tile): Breakwater[] {
  if (!tile.data) return []
  const found: Breakwater[] = []
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.seamark
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i)
      const p = f.properties
      if ((p['seamark:type'] ?? p.type) !== 'shoreline_construction' || f.type === 1) continue
      if (!KINDS.has(String(p['seamark:shoreline_construction:category'] ?? p.category))) continue
      const { geometry: g } = f.toGeoJSON(tile.x, tile.y, SEAMAP_ZOOM)
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []
      const osm = Number(p.osm_id)
      const name = p['seamark:name'] ?? p.name
      found.push({
        osmId: Number.isSafeInteger(osm) && osm > 0 ? osm : null,
        name: typeof name === 'string' && name.trim() ? name.trim() : null,
        legs: lines.flatMap((line) => line.slice(1).map((b, k): [Place, Place] => [line[k] as Place, b as Place])),
      })
    }
  } catch {
    // a tile that cannot be read says nothing
  }
  return found
}

/** Whether a place lies within so many metres of a breakwater in these tiles. */
export function besideBreakwaters(tiles: Tile[], metres: number): (lon: number, lat: number) => boolean {
  const legs = tiles.flatMap(breakwatersIn).flatMap((b) => b.legs).map(([a, b]) => {
    const [latM, lonM] = perDegree(a[1])
    // a little wider than asked for: most legs are far away, which their box tells
    const [dx, dy] = [(metres * 1.1) / lonM, (metres * 1.1) / latM]
    return { a, b, west: Math.min(a[0], b[0]) - dx, east: Math.max(a[0], b[0]) + dx, south: Math.min(a[1], b[1]) - dy, north: Math.max(a[1], b[1]) + dy }
  })
  return (lon, lat) => legs.some((l) => lon >= l.west && lon <= l.east && lat >= l.south && lat <= l.north && nearestOn(l.a, l.b, [lon, lat]).off <= metres)
}

/** How far along a–b (0..1) it crosses c–d; null: it does not. On any flat map. */
export function crossing(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number | null {
  const [rx, ry, sx, sy] = [bx - ax, by - ay, dx - cx, dy - cy]
  const det = rx * sy - ry * sx
  if (!det) return null
  const t = ((cx - ax) * sy - (cy - ay) * sx) / det
  const u = ((cx - ax) * ry - (cy - ay) * rx) / det
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null
}

export interface BreakwaterCrossing {
  osmId: number | null
  name: string | null
  /** From the line's start along it (m). */
  along: number
  position: Place
}

/** Where a line ([lon, lat]) crosses breakwaters, in order along it. */
export function breakwatersAlong(line: number[][], tiles: Tile[]): BreakwaterCrossing[] {
  const along = distances(line)
  const all: BreakwaterCrossing[] = []
  for (const { osmId, name, legs } of tiles.flatMap(breakwatersIn)) {
    for (let k = 1; k < line.length; k++) {
      const [[ax, ay], [bx, by]] = [line[k - 1] as Place, line[k] as Place]
      const [west, east, south, north] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)]
      for (const [c, d] of legs) {
        if (Math.max(c[0], d[0]) < west || Math.min(c[0], d[0]) > east || Math.max(c[1], d[1]) < south || Math.min(c[1], d[1]) > north) continue
        const t = crossing(ax, ay, bx, by, c[0], c[1], d[0], d[1])
        if (t !== null) all.push({ osmId, name, along: along[k - 1]! + t * (along[k]! - along[k - 1]!), position: [ax + t * (bx - ax), ay + t * (by - ay)] })
      }
    }
  }
  const out: BreakwaterCrossing[] = []
  for (const c of all.sort((a, b) => a.along - b.along)) {
    const same = out.findLast((o) => o.osmId === c.osmId)
    if (!same || c.along - same.along > SAME_M) out.push(c)
  }
  return out
}
