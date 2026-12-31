import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { distances, part } from '../geo/line.ts'
import { mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import { areaOf, inside, type Area } from './land.ts'
import { SEAMAP_ZOOM } from './tiles.ts'

/**
 * Areas a boat may not, or not always, enter (release 0.33, owner's decision 2026-12-24), from the Seamap tiles (OpenStreetMap).
 * What counts is what is restricted, not that something is: most "restricted areas" are nature reserves as large as the
 * IJsselmeer, or forbid anchoring, fishing or dredging. Those are no news here.
 * - `closed`: entry prohibited (no_entry, entry_prohibited, no_boating …, access=no)
 * - `limited`: restricted_entry, only at certain times or with permission (firing ranges, seal sanctuaries). When is not mapped.
 *   Also swimming areas and marine farms (mussels, oysters, fish; 0.38) without an entry of their own: better gone round, though the map prohibits nothing.
 * - neither: Germany's general protection areas in the Wadden Sea (`OPEN_ZONE`), whatever their tag says.
 * May be missing or out of date: not for navigation.
 */
export type Entry = 'closed' | 'limited'

export interface RestrictedArea {
  /** The same area in several tiles has the same id. */
  osmId: number | null
  entry: Entry
  name: string | null
  /** What it is for: military, firing, nature_reserve, bird_sanctuary, seal_sanctuary, safety …; as mapped. */
  categories: string[]
}

const TYPES = ['restricted_area', 'military_area', 'marine_farm']
const CLOSED = ['no_entry', 'entry_prohibited', 'prohibited_entry', 'no_boating', 'no_navigation', 'navigation_prohibited']
const LIMITED = ['restricted_entry', 'entry_restricted']

/**
 * The "Allgemeines Schutzgebiet" of the German Wadden Sea parks (NordSBefV §§ 6, 7): no drying out and a speed limit, but open to boats.
 * Mapped as restricted_entry all the same (72 areas, 2026-12-31). By this legal term only: other reserves mapped so do limit entry
 * (Hiddensee: not under engine; Bollen van het Nieuwe Zand: closed in winter). The "Besonderes Schutzgebiet" is mapped no_entry and stays closed.
 */
const OPEN_ZONE = /^Allgemeines Schutzgebiet\b/

const SAMPLE_M = 10
/** Less is the edge of an area cut by a hand's breadth on the map. */
export const SHORTEST_AREA_M = 50
/** The same area again after less than this is one stretch (m). */
const JOIN_AREA_M = 200

/** Whether these properties restrict entering; null: they do not. */
export function restrictionOf(p: Record<string, unknown>): Omit<RestrictedArea, 'osmId'> | null {
  const type = String(p['seamark:type'] ?? p.type ?? '')
  if (!TYPES.includes(type)) return null
  const list = (v: unknown) => (typeof v === 'string' ? v.split(';').map((x) => x.trim()).filter(Boolean) : [])
  const says = [...list(p[`seamark:${type}:restriction`]), ...list(p.restriction)]
  const farm = type === 'marine_farm'
  const categories = [...new Set([...list(p[`seamark:${type}:category`]), ...list(p.category)])]
  const entry = says.some((r) => CLOSED.includes(r)) || p.access === 'no' ? 'closed' : says.some((r) => LIMITED.includes(r)) || farm || categories.includes('swimming_area') ? 'limited' : null
  if (!entry) return null
  const name = p['seamark:name'] ?? p.name
  if (entry === 'limited' && categories.includes('nature_reserve') && typeof name === 'string' && OPEN_ZONE.test(name)) return null
  return { entry, name: typeof name === 'string' && name ? name : null, categories: farm ? ['marine_farm'] : categories }
}

/** Firing ranges and the like: open to boats whenever they are not in use, and often miles wide. */
export const openAtTimes = (a: RestrictedArea) => a.entry === 'limited' && a.categories.some((c) => c === 'military' || c === 'firing')

/** Swimming areas and marine farms: gone round, but not where a channel is marked through one (Oosterschelde). */
export const passableIn = (a: RestrictedArea) => a.entry === 'limited' && a.categories.some((c) => c === 'swimming_area' || c === 'marine_farm')

export interface TileAreas {
  extent: number
  areas: (RestrictedArea & Area)[]
}

const rank = (a: RestrictedArea) => (a.entry === 'closed' ? 0 : openAtTimes(a) ? 2 : 1)

/** The areas in one tile, the strictest first. */
export function restrictedIn(tile: Tile): TileAreas | null {
  if (!tile.data) return null
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.seamark
    if (!layer) return null
    const areas: TileAreas['areas'] = []
    for (let i = 0; i < layer.length; i++) {
      const f: VectorTileFeature = layer.feature(i)
      const what = f.type === 3 ? restrictionOf(f.properties) : null
      if (what) areas.push({ ...what, osmId: typeof f.properties.osm_id === 'number' ? f.properties.osm_id : null, ...areaOf(f) })
    }
    return { extent: layer.extent, areas: areas.sort((a, b) => rank(a) - rank(b)) }
  } catch {
    // a tile that cannot be read says nothing
    return null
  }
}

/** The restricted area a place lies in, a closed one before a limited one; null: none known. */
export function restrictedAt(tiles: Tile[]): (lon: number, lat: number) => RestrictedArea | null {
  const at = areasAt(tiles)
  return (lon, lat) => at(lon, lat)[0] ?? null
}

/** All restricted areas a place lies in, the strictest first. */
export function areasAt(tiles: Tile[]): (lon: number, lat: number) => RestrictedArea[] {
  const byId = new Map(tiles.map((t) => [`${t.x}/${t.y}`, t]))
  const read = new Map<string, TileAreas | null>()
  const world = 2 ** SEAMAP_ZOOM
  return (lon, lat) => {
    const [x, y] = [mercatorX(lon, world), mercatorY(lat, world)]
    const key = `${Math.floor(x)}/${Math.floor(y)}`
    let tile = read.get(key)
    if (tile === undefined) {
      const t = byId.get(key)
      read.set(key, (tile = t ? restrictedIn(t) : null))
    }
    if (!tile) return []
    const [px, py] = [(x - Math.floor(x)) * tile.extent, (y - Math.floor(y)) * tile.extent]
    return tile.areas.filter((a) => inside(a, px, py))
  }
}

export interface AreaStretch extends RestrictedArea {
  /** From the line's start along it (m). */
  from: number
  to: number
  /** Its middle and its line, [lon, lat]. */
  middle: [number, number]
  line: [number, number][]
}

/** Where a line ([lon, lat]) lies in restricted areas, in order along it. */
export function restrictedAlong(line: number[][], tiles: Tile[]): AreaStretch[] {
  const at = restrictedAt(tiles)
  const along = distances(line)
  const length = along[along.length - 1]!
  const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
  const step = length / parts
  const runs: (RestrictedArea & { from: number; to: number })[] = []
  const last = new Map<string, (typeof runs)[number]>()
  let leg = 1
  for (let k = 0; k < parts; k++) {
    const d = (k + 0.5) * step
    while (leg < line.length - 1 && along[leg]! < d) leg++
    const [a, b] = [line[leg - 1]!, line[leg]!]
    const legM = along[leg]! - along[leg - 1]!
    const t = legM > 0 ? (d - along[leg - 1]!) / legM : 0
    const area = at(a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t)
    if (!area) continue
    const key = `${area.osmId}/${area.entry}`
    const run = last.get(key)
    if (run && k * step - run.to < JOIN_AREA_M) run.to = (k + 1) * step
    else {
      const { osmId, entry, name, categories } = area
      const next = { osmId, entry, name, categories, from: k * step, to: (k + 1) * step }
      runs.push(next)
      last.set(key, next)
    }
  }
  return runs
    .filter((r) => r.to - r.from >= SHORTEST_AREA_M)
    .map((r) => ({ ...r, middle: part(line, along, (r.from + r.to) / 2, (r.from + r.to) / 2)[0]!, line: part(line, along, r.from, r.to) }))
}
