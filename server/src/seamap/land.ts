import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { mercatorLat, mercatorLon, mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import { distances, nearestOn, part, perDegree } from '../geo/line.ts'
import { SEAMAP_ZOOM } from './tiles.ts'
import { canalsThroughLakes, GATE_M, gatesIn, LEAD_M } from './waterways.ts'

/**
 * Where a planned route crosses land (release 0.33, owner's decision 2026-12-24): from the `land` areas (OpenStreetMap) of
 * the Seamap tiles read for its bridges. Rivers, canals and harbours are cut out of them, down to town canals, unlike in the
 * depth surveys, where all of these look like land. Checked on 2026-12-24: canals of twelve towns are free of it but for
 * culverts and brooks; dikes with a road on them are 85 m wide and more.
 * Land a canal's own line leads through is a bridge over it, and that by a lock's gate the lock (0.34, Loch Oich and Crinan).
 * Not known where there is no tile (nothing mapped there): nothing said.
 */
const SAMPLE_M = 10
/** Less is a lock's gate, a pier or a pontoon drawn as land, unless there is open water on both sides (`OPEN_WATER`). */
export const SHORTEST_LAND_M = 50
/**
 * Narrower land counts where the water is open before and after it (Cherbourg, 2026-12-25: 3.6 km of breakwater, 15 m wide,
 * on the map as land only): no land within `clear` of a place on the line `off` from it (m). In harbours and canals there is some.
 */
const OPEN_WATER = { off: 100, clear: 75 }
/** Land on both sides of less water than this is one crossing (a ditch, a pond). */
const JOIN_LAND_M = 100

export interface LandStretch {
  /** From the line's start along it (m). */
  from: number
  to: number
  /** Its middle and its line, [lon, lat]. */
  middle: [number, number]
  line: [number, number][]
}

export interface Area {
  rings: { x: number; y: number }[][]
  box: [number, number, number, number]
  /** The edges of a large one by the band of its height they cross, once it was asked about: a coast has thousands of them. */
  bands?: Float64Array[]
}

/** With fewer edges than this all of them are looked at. */
const MANY_EDGES = 32
const EDGES_IN_BAND = 8

/** ax, ay, bx, by of each edge, in every band it touches. */
function bandsOf({ rings, box }: Area, edges: number): Float64Array[] {
  const count = Math.min(1024, Math.ceil(edges / EDGES_IN_BAND))
  const bands: number[][] = Array.from({ length: count }, () => [])
  const band = (y: number) => Math.min(count - 1, Math.floor(((y - box[1]) / (box[3] - box[1])) * count))
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i]!, ring[j]!]
      if (a.y === b.y) continue
      for (let k = band(Math.min(a.y, b.y)); k <= band(Math.max(a.y, b.y)); k++) bands[k]!.push(a.x, a.y, b.x, b.y)
    }
  }
  return bands.map((b) => Float64Array.from(b))
}

/** A polygon with its box, in the tile's units. */
export function areaOf(f: VectorTileFeature): Area {
  const rings = f.loadGeometry()
  const box: Area['box'] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of rings.flat()) {
    if (p.x < box[0]) box[0] = p.x
    if (p.y < box[1]) box[1] = p.y
    if (p.x > box[2]) box[2] = p.x
    if (p.y > box[3]) box[3] = p.y
  }
  return { rings, box }
}

function landAreas(data: Uint8Array): { extent: number; areas: Area[] } | null {
  try {
    const layer = new VectorTile(new PbfReader(data)).layers.land
    if (!layer) return null
    const areas: Area[] = []
    for (let i = 0; i < layer.length; i++) {
      const f: VectorTileFeature = layer.feature(i)
      if (f.type !== 3) continue
      areas.push(areaOf(f))
    }
    return { extent: layer.extent, areas }
  } catch {
    // a tile that cannot be read says nothing
    return null
  }
}

/** The edges of the land in a tile, [lon, lat]; also those where the tile cuts it. */
export function landEdgesIn(tile: Tile): [[number, number], [number, number]][] {
  const land = tile.data ? landAreas(tile.data) : null
  if (!land) return []
  const world = 2 ** SEAMAP_ZOOM
  const place = (p: { x: number; y: number }): [number, number] => [mercatorLon(tile.x + p.x / land.extent, world), mercatorLat(tile.y + p.y / land.extent, world)]
  return land.areas.flatMap(({ rings }) => rings.flatMap((ring) => ring.slice(1).map((p, k): [[number, number], [number, number]] => [place(ring[k]!), place(p)])))
}

/** Even-odd over all rings: holes are water. */
export function inside(area: Area, x: number, y: number): boolean {
  const { rings, box } = area
  if (x < box[0] || y < box[1] || x > box[2] || y > box[3]) return false
  let within = false
  if (!area.bands) {
    const edges = rings.reduce((sum, r) => sum + r.length, 0)
    area.bands = edges < MANY_EDGES || box[3] === box[1] ? [] : bandsOf(area, edges)
  }
  const { bands } = area
  if (bands.length) {
    const near = bands[Math.min(bands.length - 1, Math.floor(((y - box[1]) / (box[3] - box[1])) * bands.length))]!
    for (let k = 0; k < near.length; k += 4) {
      const [ax, ay, bx, by] = [near[k]!, near[k + 1]!, near[k + 2]!, near[k + 3]!]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within
    }
    return within
  }
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i]!, ring[j]!]
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within
    }
  }
  return within
}

/** Whether a place lies on land, from these tiles; null where there is no tile. */
export function landIn(tiles: Tile[]): (lon: number, lat: number) => boolean | null {
  const bytes = new Map(tiles.map((t) => [`${t.x}/${t.y}`, t.data]))
  const read = new Map<string, ReturnType<typeof landAreas>>()
  const world = 2 ** SEAMAP_ZOOM
  return (lon, lat) => {
    const [x, y] = [mercatorX(lon, world), mercatorY(lat, world)]
    const key = `${Math.floor(x)}/${Math.floor(y)}`
    let tile = read.get(key)
    if (tile === undefined) {
      const data = bytes.get(key)
      read.set(key, (tile = data ? landAreas(data) : null))
    }
    if (!tile) return null
    const [px, py] = [(x - Math.floor(x)) * tile.extent, (y - Math.floor(y)) * tile.extent]
    return tile.areas.some((a) => inside(a, px, py))
  }
}

/** Where a line ([lon, lat]) crosses land, in order along it. */
export function landAlong(line: number[][], tiles: Tile[]): LandStretch[] {
  const onLand = landIn(tiles)
  const canals = canalsThroughLakes(tiles, SEAMAP_ZOOM)
  const gates = gatesIn(tiles, SEAMAP_ZOOM)
  const along = distances(line)
  const length = along[along.length - 1]!
  const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
  const step = length / parts
  const runs: { from: number; to: number; land: number }[] = []
  let leg = 1
  // each sample stands for the step around it
  for (let k = 0; k < parts; k++) {
    const d = (k + 0.5) * step
    while (leg < line.length - 1 && along[leg]! < d) leg++
    const [a, b] = [line[leg - 1]!, line[leg]!]
    const legM = along[leg]! - along[leg - 1]!
    const t = legM > 0 ? (d - along[leg - 1]!) / legM : 0
    const p: [number, number] = [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t]
    if (!onLand(...p) || canals.some(([from, to]) => nearestOn(from, to, p).off <= LEAD_M) || gates.some((g) => nearestOn(g, g, p).off <= GATE_M)) continue
    const last = runs[runs.length - 1]
    if (last && k * step - last.to < JOIN_LAND_M) {
      last.to = (k + 1) * step
      last.land += step
    } else runs.push({ from: k * step, to: (k + 1) * step, land: step })
  }
  /** Whether there is water all around a place so far along the line; not beyond its ends, nor where nothing is mapped. */
  const open = (d: number) => {
    if (d < 0 || d > length) return false
    const [lon, lat] = part(line, along, d, d)[0]!
    const [latM, lonM] = perDegree(lat)
    if (onLand(lon, lat) !== false) return false
    for (let k = 0; k < 16; k++) {
      const angle = (k / 8) * Math.PI
      const r = k % 2 ? OPEN_WATER.clear : OPEN_WATER.clear / 2
      if (onLand(lon + (Math.cos(angle) * r) / lonM, lat + (Math.sin(angle) * r) / latM) !== false) return false
    }
    return true
  }
  return runs
    .filter((r) => r.land >= SHORTEST_LAND_M || (open(r.from - OPEN_WATER.off) && open(r.to + OPEN_WATER.off)))
    .map((r) => ({ from: r.from, to: r.to, middle: part(line, along, (r.from + r.to) / 2, (r.from + r.to) / 2)[0]!, line: part(line, along, r.from, r.to) }))
}
