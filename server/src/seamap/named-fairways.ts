import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { distances, part } from '../geo/line.ts'
import { mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import { areaOf, inside, type Area } from './land.ts'
import { SEAMAP_ZOOM } from './tiles.ts'

/**
 * The fairways a planned route goes along, by name (owner, 2027-01-02: "e.g. Boontjes"): those mapped as an area with a name, most of them in the Netherlands. Where none is mapped, nothing is said.
 */
export interface NamedFairway {
  name: string
  /** From the line's start to where it first lies in it, and where it last does (m). */
  from: number
  to: number
  /** How much of it lies inside (m). */
  length: number
  /** Halfway, and the line from first to last, [lon, lat]. */
  middle: [number, number]
  line: [number, number][]
}

const SAMPLE_M = 20
/** Less of it is only its edge, or one crossed (m). */
export const SHORTEST_FAIRWAY_M = 500
/** The same one again after less than this is one entry (m): a mapped fairway has gaps, as in the IJsselmeer. */
const JOIN_FAIRWAY_M = 2000

interface Named extends Area {
  name: string
}

function namedIn(tile: Tile): { extent: number; fairways: Named[] } | null {
  if (!tile.data) return null
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.seamark
    const fairways: Named[] = []
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i)
      if (f.type !== 3 || (f.properties['seamark:type'] ?? f.properties.type) !== 'fairway') continue
      const name = String(f.properties['seamark:name'] ?? f.properties.name ?? '').trim()
      if (name) fairways.push({ name, ...areaOf(f) })
    }
    return fairways.length ? { extent: layer!.extent, fairways } : null
  } catch {
    // a tile that cannot be read says nothing
    return null
  }
}

/** The named fairways a line ([lon, lat]) goes along, in order; where two lie over each other, both. */
export function fairwaysAlong(line: number[][], tiles: Tile[]): NamedFairway[] {
  const world = 2 ** SEAMAP_ZOOM
  const known = new Map(tiles.flatMap((t) => {
    const named = namedIn(t)
    return named ? [[`${t.x}/${t.y}`, named] as const] : []
  }))
  if (!known.size) return []
  const along = distances(line)
  const length = along.at(-1)!
  const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
  const step = length / parts
  const runs: { name: string; from: number; to: number; length: number }[] = []
  const last = new Map<string, (typeof runs)[number]>()
  let leg = 1
  for (let k = 0; k < parts; k++) {
    const d = (k + 0.5) * step
    while (leg < line.length - 1 && along[leg]! < d) leg++
    const [a, b] = [line[leg - 1]!, line[leg]!]
    const legM = along[leg]! - along[leg - 1]!
    const t = legM > 0 ? (d - along[leg - 1]!) / legM : 0
    const [x, y] = [mercatorX(a[0]! + (b[0]! - a[0]!) * t, world), mercatorY(a[1]! + (b[1]! - a[1]!) * t, world)]
    const tile = known.get(`${Math.floor(x)}/${Math.floor(y)}`)
    if (!tile) continue
    const [px, py] = [(x - Math.floor(x)) * tile.extent, (y - Math.floor(y)) * tile.extent]
    for (const name of new Set(tile.fairways.filter((f) => inside(f, px, py)).map((f) => f.name))) {
      const run = last.get(name)
      if (run && k * step - run.to < JOIN_FAIRWAY_M) [run.to, run.length] = [(k + 1) * step, run.length + step]
      else {
        const next = { name, from: k * step, to: (k + 1) * step, length: step }
        runs.push(next)
        last.set(name, next)
      }
    }
  }
  return runs
    .filter((r) => r.length >= SHORTEST_FAIRWAY_M)
    .map((r) => ({ ...r, middle: part(line, along, (r.from + r.to) / 2, (r.from + r.to) / 2)[0]!, line: part(line, along, r.from, r.to) }))
}
