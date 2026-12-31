import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

/**
 * Which country a point belongs to, and where a line crosses a border (release 0.23, the "On the way" tabs; owner's
 * decision 2026-12-18), from two bundled maps, so nothing is asked of the internet:
 * - at sea the country whose internal waters or territorial sea it lies in: Marine Regions (Flanders Marine Institute,
 *   CC BY 4.0, `server/data/waters.json.gz`, built by `scripts/countries/waters.mjs`; owner's decision 2026-12-20, before
 *   that the nearest coast within 12 nm). The maps draw their sea borders from the same lines. Asked first: in
 *   river mouths its lines are the more exact ones;
 * - else on land (rivers and canals included, as Natural Earth draws them) the country it lies in: Natural Earth's 1:10m
 *   countries (public domain, `server/data/countries.json.gz`, built by `scripts/countries/build.mjs`).
 * Further out: none (international waters).
 * For the logbook, not for navigation, and no statement about where a border legally runs.
 */

/** In neither map but this near a coast, a point belongs to that coast: harbours and shores where the two maps disagree. */
export const SHORE_M = 1000
/** A line is looked at every this many metres; a change in between is narrowed down to `PRECISION_M`. */
export const STEP_M = 500
const PRECISION_M = 50
/** A stretch in another country shorter than this, between stretches in the same one, is no crossing (a line grazing a coast). */
export const BLIP_M = 1000

const M_PER_DEG = 111_320
/** Grid cells of the index, degrees. */
const CELL = 0.25

interface Polygon {
  country: number
  /** Rings as [x0, y0, x1, y1, …] in degrees; the first is the outline, the others holes. */
  rings: Float64Array[]
  bbox: [number, number, number, number]
}

interface Index {
  codes: string[]
  polygons: Polygon[]
  /** Polygons whose bbox touches a cell. */
  byCell: Map<number, number[]>
  /** Edges in a cell: [polygon, ring, i] flattened. */
  edges: Map<number, number[]>
}

let land: Index | undefined
let waters: Index | undefined

const cellOf = (x: number, y: number) => {
  const cx = Math.floor((x + 180) / CELL)
  const cy = Math.floor((y + 90) / CELL)
  return cy * 2000 + cx
}

/** A ring as `encode` in scripts/countries/geometry.mjs wrote it, in degrees. */
export function decodeRing(flat: number[]): Float64Array {
  const out = new Float64Array(flat.length)
  let x = 0
  let y = 0
  for (let i = 0; i < flat.length; i += 2) {
    x += flat[i]!
    y += flat[i + 1]!
    out[i] = x / 1e4
    out[i + 1] = y / 1e4
  }
  return out
}

/** `edges`: also index the outlines, to find the nearest coast. */
function load(name: 'countries' | 'waters', withEdges: boolean): Index {
  const file = new URL(`../../data/${name}.json.gz`, import.meta.url)
  const data = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as { countries: Array<{ code: string; polygons: number[][][] }> }
  const codes: string[] = []
  const polygons: Polygon[] = []
  const byCell = new Map<number, number[]>()
  const edges = new Map<number, number[]>()
  const add = (map: Map<number, number[]>, key: number, ...v: number[]) => {
    const list = map.get(key)
    if (list) list.push(...v)
    else map.set(key, [...v])
  }
  for (const c of data.countries) {
    const country = codes.push(c.code) - 1
    for (const encoded of c.polygons) {
      const rings = encoded.map(decodeRing)
      const outline = rings[0]!
      let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
      for (let i = 0; i < outline.length; i += 2) {
        minX = Math.min(minX, outline[i]!)
        maxX = Math.max(maxX, outline[i]!)
        minY = Math.min(minY, outline[i + 1]!)
        maxY = Math.max(maxY, outline[i + 1]!)
      }
      const p = polygons.push({ country, rings, bbox: [minX, minY, maxX, maxY] }) - 1
      for (let cy = Math.floor((minY + 90) / CELL); cy <= Math.floor((maxY + 90) / CELL); cy++) {
        for (let cx = Math.floor((minX + 180) / CELL); cx <= Math.floor((maxX + 180) / CELL); cx++) add(byCell, cy * 2000 + cx, p)
      }
      if (withEdges) rings.forEach((ring, r) => {
        for (let i = 0; i + 3 < ring.length; i += 2) {
          // each cell the edge's bbox touches (edges are short: ~100 m … a few km)
          const [x1, y1, x2, y2] = [ring[i]!, ring[i + 1]!, ring[i + 2]!, ring[i + 3]!]
          for (let cy = Math.floor((Math.min(y1, y2) + 90) / CELL); cy <= Math.floor((Math.max(y1, y2) + 90) / CELL); cy++) {
            for (let cx = Math.floor((Math.min(x1, x2) + 180) / CELL); cx <= Math.floor((Math.max(x1, x2) + 180) / CELL); cx++) add(edges, cy * 2000 + cx, p, r, i)
          }
        }
      })
    }
  }
  return { codes, polygons, byCell, edges }
}

const landIndex = () => (land ??= load('countries', true))
const watersIndex = () => (waters ??= load('waters', false))

export function inRing(ring: Float64Array, x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i]!
    const yi = ring[i + 1]!
    const xj = ring[j]!
    const yj = ring[j + 1]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Metres from (x, y) to the segment a–b, all in degrees, near (x, y). */
function toSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const k = Math.cos((y * Math.PI) / 180)
  const px = (x - ax) * k
  const py = y - ay
  const dx = (bx - ax) * k
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0
  return Math.hypot(px - t * dx, py - t * dy) * M_PER_DEG
}

function inside(ix: Index, latitude: number, longitude: number): string | null {
  for (const p of ix.byCell.get(cellOf(longitude, latitude)) ?? []) {
    const poly = ix.polygons[p]!
    const [minX, minY, maxX, maxY] = poly.bbox
    if (longitude < minX || longitude > maxX || latitude < minY || latitude > maxY) continue
    if (inRing(poly.rings[0]!, longitude, latitude) && !poly.rings.slice(1).some((h) => inRing(h, longitude, latitude))) return ix.codes[poly.country]!
  }
  return null
}

/** The ISO 3166-1 alpha-2 code of the country a point belongs to (see above), else null. */
export function countryAt(latitude: number, longitude: number): string | null {
  return inside(watersIndex(), latitude, longitude) ?? inside(landIndex(), latitude, longitude) ?? nearestCoast(latitude, longitude, SHORE_M)
}

/** The country of the nearest coast (or land border) within `within` metres, else null. */
export function nearestCoast(latitude: number, longitude: number, within: number): string | null {
  const ix = landIndex()
  const dy = within / M_PER_DEG
  const dx = dy / Math.max(0.05, Math.cos((latitude * Math.PI) / 180))
  let best = within
  let found: string | null = null
  const seen = new Set<number>()
  for (let cy = Math.floor((latitude - dy + 90) / CELL); cy <= Math.floor((latitude + dy + 90) / CELL); cy++) {
    for (let cx = Math.floor((longitude - dx + 180) / CELL); cx <= Math.floor((longitude + dx + 180) / CELL); cx++) {
      const list = ix.edges.get(cy * 2000 + cx)
      if (!list) continue
      for (let n = 0; n < list.length; n += 3) {
        const [p, r, i] = [list[n]!, list[n + 1]!, list[n + 2]!]
        const key = p * 1e7 + r * 1e6 + i
        if (seen.has(key)) continue
        seen.add(key)
        const ring = ix.polygons[p]!.rings[r]!
        const d = toSegment(longitude, latitude, ring[i]!, ring[i + 1]!, ring[i + 2]!, ring[i + 3]!)
        if (d < best) {
          best = d
          found = ix.codes[ix.polygons[p]!.country]!
        }
      }
    }
  }
  return found
}

/** International waters shorter than this between two countries' (a corner cut, a sliver in the map) are left out: one crossing. */
export const GAP_M = 1852

/** A border crossing along a line; `null` = international waters. */
export interface BorderCrossing {
  from: string | null
  to: string | null
  /** Where the line enters `to`. */
  position: { latitude: number; longitude: number }
  /** Metres along the line from its start. */
  distance: number
}

/** Metres between two [lon, lat] points (equirectangular: fine for steps of a few km). */
function metresBetween(a: number[], b: number[]): number {
  const k = Math.cos((((a[1]! + b[1]!) / 2) * Math.PI) / 180)
  return Math.hypot((b[0]! - a[0]!) * k, b[1]! - a[1]!) * M_PER_DEG
}

interface Sample {
  at: number[]
  distance: number
  code: string | null
}

/**
 * The borders a line ([lon, lat] points) crosses, in order: where it enters another country than the one it was last
 * in. With international waters in between that is two crossings: where it leaves the one country's waters and where it
 * enters the other's (owner's wish 2026-12-23). Out to sea and back into the same country is none; a stretch shorter than `BLIP_M` in another country between stretches in one is left out.
 */
export function bordersAlong(line: number[][]): BorderCrossing[] {
  if (line.length < 2) return []
  // samples every STEP_M, and every point of the line
  const samples: Sample[] = []
  let distance = 0
  const sample = (at: number[], d: number) => samples.push({ at, distance: d, code: countryAt(at[1]!, at[0]!) })
  sample(line[0]!, 0)
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!
    const b = line[i]!
    const len = metresBetween(a, b)
    const steps = Math.floor(len / STEP_M)
    for (let s = 1; s <= steps; s++) {
      const t = (s * STEP_M) / len
      if (t < 1) sample([a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t], distance + s * STEP_M)
    }
    distance += len
    sample(b, distance)
  }

  // stretches of one country (international waters left out)
  interface Stretch {
    code: string
    first: number
    last: number
  }
  const stretches: Stretch[] = []
  samples.forEach((s, i) => {
    if (s.code === null) return
    const prev = stretches[stretches.length - 1]
    if (prev && prev.code === s.code) prev.last = i
    else stretches.push({ code: s.code, first: i, last: i })
  })
  // short visits between two stretches of the same country are no crossing
  for (let i = 1; i + 1 < stretches.length; ) {
    const s = stretches[i]!
    const length = samples[s.last]!.distance - samples[s.first]!.distance
    if (stretches[i - 1]!.code === stretches[i + 1]!.code && length < BLIP_M) {
      stretches[i - 1]!.last = stretches[i + 1]!.last
      stretches.splice(i, 2)
    } else i++
  }

  const out: BorderCrossing[] = []
  for (let i = 1; i < stretches.length; i++) {
    const from = stretches[i - 1]!.code
    const to = stretches[i]!.code
    if (from === to) continue
    const { first } = stretches[i]!
    const { last } = stretches[i - 1]!
    const entry = where(first, to)
    const exit = first - last > 1 ? where(last + 1, null) : undefined
    if (exit && entry.distance - exit.distance >= GAP_M) out.push({ from, to: null, ...exit }, { from: null, to, ...entry })
    else out.push({ from, to, ...entry })
  }
  return out

  /** Where `code` begins, narrowed down between the sample before `first` and that one. */
  function where(first: number, code: string | null): Pick<BorderCrossing, 'position' | 'distance'> {
    let a = samples[first - 1]!
    let b = samples[first]!
    while (b.distance - a.distance > PRECISION_M) {
      const t = 0.5
      const at = [a.at[0]! + (b.at[0]! - a.at[0]!) * t, a.at[1]! + (b.at[1]! - a.at[1]!) * t]
      const mid: Sample = { at, distance: (a.distance + b.distance) / 2, code: countryAt(at[1]!, at[0]!) }
      if (mid.code === code) b = mid
      else a = mid
    }
    return { position: { latitude: b.at[1]!, longitude: b.at[0]! }, distance: b.distance }
  }
}
