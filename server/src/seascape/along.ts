import { setImmediate } from 'node:timers/promises'
import { mercatorX, mercatorY, tilesAlong, type TileId } from '../geo/tiles.ts'
import { correctionFor, lowWaterAt, NO_CORRECTION, Surveys, type Correction } from './datum.ts'
import { decodeDepths, DEPTH_ZOOM, DRYING, LAND, OVERVIEW_ZOOM, TILE_PIXELS as N, UNKNOWN, type SeascapeTiles } from './tiles.ts'
import { Lakes } from './waters.ts'

/**
 * Depths along a planned route (release 0.33): every 25 m the shallowest depth within 25 m of the line, taken down to
 * the lowest tide (datum.ts). They only mark a route (owner's decision 2026-12-24):
 * - shallow: less than the draft at the lowest tide
 * - tight: less than half a metre more than the draft, plus how far the correction may be wrong
 * Not for navigation: the surveys are coarse and some are old, and a rock may be missing.
 */
export const SAMPLE_M = 25
const NEAR_M = 25
/** Under the keel, below which it is tight (m). */
export const SPARE_M = 0.5
/** Stretches of one kind closer together than this are one. */
export const JOIN_M = 200
/** Tight for less than this is left out; too shallow never. */
export const SHORTEST_TIGHT_M = 100

export interface DepthSamples {
  /** The line's length (m); the samples lie evenly along it, the first at its start, the last at its end. */
  length: number
  /** Depth at the lowest tide (cm; 0 or less: falls dry), null: not known. */
  depths: (number | null)[]
  /** How far the correction may be wrong (cm). */
  uncertainty: number[]
}

export interface Stretch {
  kind: 'tight' | 'shallow'
  /** Metres from the line's start. */
  from: number
  to: number
  /** Least depth at the lowest tide (m; 0 or less: falls dry), and where along the line. */
  depth: number
  depthAt: number
}

/** Metres per degree of latitude and longitude at a latitude (WGS 84, as PostGIS measures). */
function perDegree(lat: number): [number, number] {
  const f = (lat * Math.PI) / 180
  const e2 = 0.00669437999014
  const w = 1 - e2 * Math.sin(f) ** 2
  return [((6_378_137 * (1 - e2)) / w ** 1.5) * (Math.PI / 180), (6_378_137 / Math.sqrt(w)) * Math.cos(f) * (Math.PI / 180)]
}

function legLength(a: number[], b: number[]): number {
  const [lat, lon] = perDegree((a[1]! + b[1]!) / 2)
  return Math.hypot((b[1]! - a[1]!) * lat, (b[0]! - a[0]!) * lon)
}

/** How far along the line each of its points is; the last is its length. */
export function distances(line: number[][]): number[] {
  const out = [0]
  for (let i = 1; i < line.length; i++) out.push(out[i - 1]! + legLength(line[i - 1]!, line[i]!))
  return out
}

/** The part of a line from one distance to another, with the points between them. */
export function part(line: number[][], along: number[], from: number, to: number): [number, number][] {
  const at = (d: number): [number, number] => {
    let i = 1
    while (i < line.length - 1 && along[i]! < d) i++
    const leg = along[i]! - along[i - 1]!
    const t = leg > 0 ? Math.max(0, Math.min(1, (d - along[i - 1]!) / leg)) : 0
    const [a, b] = [line[i - 1]!, line[i]!]
    return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t]
  }
  const between = line.filter((_, i) => along[i]! > from && along[i]! < to) as [number, number][]
  return [at(from), ...between, at(to)]
}

const DECODED = 6

/** Reads depths off tiles; keeps what was worked out about the lakes. */
export class Depths {
  readonly #tiles: SeascapeTiles
  readonly #lakes: Lakes

  constructor(tiles: SeascapeTiles) {
    this.#tiles = tiles
    this.#lakes = new Lakes(tiles)
  }

  /** The depths along a line ([lon, lat]). Throws when tiles could not be fetched, or once `signal` is aborted. */
  async along(line: number[][], signal?: AbortSignal): Promise<DepthSamples> {
    const wanted = tilesAlong(line, 2 * NEAR_M, DEPTH_ZOOM)
    const [depthTiles, coverage] = await Promise.all([
      this.#tiles.depths(DEPTH_ZOOM, wanted, signal),
      this.#tiles.coverage(tilesAlong(line, 2 * NEAR_M, OVERVIEW_ZOOM), signal),
    ])
    const bytes = new Map(depthTiles.map((t) => [`${t.x}/${t.y}`, t.data]))
    const surveys = new Surveys(coverage)

    interface Open {
      depths: Int16Array | null
      lake?: ((x: number, y: number) => boolean) | null
    }
    const open = new Map<string, Open>()
    const tileAt = async (t: TileId): Promise<Open> => {
      const key = `${t.x}/${t.y}`
      let it = open.get(key)
      if (it) return it
      signal?.throwIfAborted()
      const data = bytes.get(key)
      it = { depths: data ? await decodeDepths(data) : null }
      open.set(key, it)
      if (open.size > DECODED) open.delete(open.keys().next().value!)
      return it
    }

    // the correction hardly changes within 16 pixels (about 400 m); null: the survey needs none
    const corrections = new Map<string, ReturnType<typeof lowWaterAt> | 'none'>()

    const along = distances(line)
    const length = along[along.length - 1]!
    const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
    const size = 2 ** DEPTH_ZOOM * N
    const out: DepthSamples = { length, depths: [], uncertainty: [] }
    let leg = 1
    for (let k = 0; k <= parts; k++) {
      const d = (length * k) / parts
      // a long passage has tens of thousands of samples: other requests come in between
      if (k % 4000 === 3999) await setImmediate()
      while (leg < line.length - 1 && along[leg]! < d) leg++
      const [a, b] = [line[leg - 1]!, line[leg]!]
      const legM = along[leg]! - along[leg - 1]!
      const t = legM > 0 ? (d - along[leg - 1]!) / legM : 0
      const lon = a[0]! + (b[0]! - a[0]!) * t
      const lat = a[1]! + (b[1]! - a[1]!) * t
      const px = mercatorX(lon, size)
      const py = mercatorY(lat, size)
      const own = { x: Math.floor(px / N), y: Math.floor(py / N) }
      const [ox, oy] = [Math.floor(px) - own.x * N, Math.floor(py) - own.y * N]
      const tile = await tileAt(own)
      const here = tile.depths?.[oy * N + ox] ?? UNKNOWN
      if (here === LAND || here === UNKNOWN) {
        out.depths.push(null)
        out.uncertainty.push(0)
        continue
      }
      let least = here === DRYING ? 0 : here
      const r = NEAR_M / (perDegree(lat)[1] * (360 / size))
      for (let y = Math.floor(py - r); y <= Math.floor(py + r); y++) {
        for (let x = Math.floor(px - r); x <= Math.floor(px + r); x++) {
          const [tx, ty] = [Math.floor(x / N), Math.floor(y / N)]
          const other = tx === own.x && ty === own.y ? tile : await tileAt({ x: tx, y: ty })
          const v = other.depths?.[(y - ty * N) * N + x - tx * N] ?? UNKNOWN
          if (v === DRYING) least = 0
          else if (v !== LAND && v !== UNKNOWN && v < least) least = v
        }
      }
      const block = `${Math.floor(px / 16)}/${Math.floor(py / 16)}`
      let low = corrections.get(block)
      if (low === undefined) corrections.set(block, (low = surveys.lowWater(lat, lon) ? 'none' : lowWaterAt(lat, lon)))
      let correction: Correction | null
      if (low === 'none') correction = NO_CORRECTION
      else {
        if (tile.lake === undefined) tile.lake = await this.#lakes.inTile(own, tile.depths!)
        correction = correctionFor(low, tile.lake?.(ox, oy) ?? false)
      }
      out.depths.push(correction ? least - correction.cm : null)
      out.uncertainty.push(correction?.uncertainty ?? 0)
    }
    return out
  }
}

/** Where the water is tight or too shallow for a draft (m), in route order, and how much of the line has no depth (m). */
export function stretches(samples: DepthSamples, draft: number): { stretches: Stretch[]; noDepth: number } {
  const { length, depths, uncertainty } = samples
  const n = depths.length
  const step = n > 1 ? length / (n - 1) : 0
  const need = Math.round(draft * 100)
  const kindOf = (i: number): Stretch['kind'] | null => {
    const d = depths[i]
    if (d === null || d === undefined) return null
    return d < need ? 'shallow' : d < need + SPARE_M * 100 + uncertainty[i]! ? 'tight' : null
  }
  const kinds = depths.map((_, i) => kindOf(i))
  // each sample stands for half a step to both sides
  const from = (i: number) => Math.max(0, (i - 0.5) * step)
  const to = (i: number) => Math.min(length, (i + 0.5) * step)
  const runs = (kind: Stretch['kind'], taken: Uint8Array | null): [number, number][] => {
    const out: [number, number][] = []
    let blocked = true
    for (let i = 0; i < n; i++) {
      if (taken?.[i]) blocked = true
      else if (kinds[i] === kind) {
        const last = out[out.length - 1]
        if (last && !blocked && from(i) - to(last[1]) < JOIN_M) last[1] = i
        else out.push([i, i])
        blocked = false
      }
    }
    return out
  }
  const shallow = runs('shallow', null)
  // what a too shallow stretch covers is not tight as well
  const taken = new Uint8Array(n)
  for (const [a, b] of shallow) taken.fill(1, a, b + 1)
  const tight = runs('tight', taken).filter(([a, b]) => to(b) - from(a) >= SHORTEST_TIGHT_M)
  const stretch = (kind: Stretch['kind'], [a, b]: [number, number]): Stretch => {
    let at = a
    for (let i = a; i <= b; i++) if (depths[i] != null && (depths[at] == null || depths[i]! < depths[at]!)) at = i
    return { kind, from: from(a), to: to(b), depth: depths[at]! / 100, depthAt: at * step }
  }
  const missing = depths.reduce((sum: number, d, i) => (d === null ? sum + to(i) - from(i) : sum), 0)
  return {
    stretches: [...shallow.map((r) => stretch('shallow', r)), ...tight.map((r) => stretch('tight', r))].sort((a, b) => a.from - b.from),
    noDepth: missing,
  }
}
