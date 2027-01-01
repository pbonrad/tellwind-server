import type { FilterSpecification, LayerSpecification, Map as MapLibreMap, MapGeoJSONFeature } from 'maplibre-gl'
import { formatBoatLength, formatDepth, formatDistance, formatLocale, formatSpeed } from '../format/units.ts'
import { hasMessage, t } from '../i18n/index.ts'

/**
 * Seamarks on the map (0.22, planned route pages; the other maps next release): a click or tap on a seamark opens a
 * pop-up with its details (owner's decision 2026-12-18). They come from Open Waters Seamap vector tiles (OpenStreetMap's
 * seamarks): the Sea chart draws them itself; under Nautical (OpenSeaMap's raster symbols, from the same OpenStreetMap
 * nodes) the same tiles are loaded as invisible hit layers. Standard shows no seamarks and gets none.
 * Only navigation marks count (owner's decision): not moorings, shoreline constructions, piles, pontoons, buildings,
 * nor fairways (their outlines run everywhere in harbours and channels), nor ferry routes (owner's decision
 * 2026-12-19: they cross harbours and channels the same way), nor restricted areas (nature reserves among
 * them) unless entry is prohibited (owner's decision 2026-12-18, 0.23).
 * 0.23: points are clickable from `POINT_MIN_ZOOM`, exactly those the map draws at that zoom (owner's wish): the Sea
 * chart's own layers answer only for what they draw, Nautical's hit layers mirror Seamap's rule (`visibleAtZoom`).
 */
/** Lines and areas (outlines run across much of a chart further out). */
export const SEAMARK_MIN_ZOOM = 12
/** Points, as far as the map draws them (Nautical's OpenSeaMap pictures start at 9). */
export const POINT_MIN_ZOOM = 9
/**
 * Bridge and lock badges (`SeamarkBadges`) from here, and clickable (owner's wish: further out than the other seamarks).
 * Seamap thins its tiles out further out (a zoom 10 tile around Harlingen has 77 bridges), and lock chambers come
 * only partly at 11 (mapped lock seamarks from 10).
 */
export const BADGE_MIN_ZOOM = 11
/** The Sea chart style's own source; Nautical gets `SEAMARK_HITS` with the same tiles. */
const SEAMAP_SOURCE = 'seamap'
export const SEAMARK_HITS = 'seamap-hits'
export const SEAMAP_TILEJSON = 'https://tiles.openwaters.io/seamap/tiles.json'
/** Nautical's credit for the invisible seamarks (the pop-ups carry no source note: owner's decision). */
export const SEAMAP_ATTRIBUTION = '<a href="https://openwaters.io/charts/seamap/" target="_blank" rel="noopener">© Open Waters: Seamap</a>'
/** At most this many seamarks in one pop-up (a buoy and the notice beside it). */
const MAX_ENTRIES = 3

const TSS = ['separation_zone', 'separation_line', 'separation_boundary', 'separation_lane', 'separation_crossing', 'separation_roundabout', 'inshore_traffic_zone', 'precautionary_area', 'recommended_traffic_lane', 'two-way_route']
export const NAV_TYPES: readonly string[] = [
  'buoy_lateral', 'buoy_cardinal', 'buoy_isolated_danger', 'buoy_safe_water', 'buoy_special_purpose', 'buoy_installation',
  'beacon_lateral', 'beacon_cardinal', 'beacon_isolated_danger', 'beacon_safe_water', 'beacon_special_purpose',
  'light', 'light_major', 'light_minor', 'light_float', 'light_vessel', 'landmark', 'daymark', 'fog_signal',
  'notice', 'bridge', 'gate', 'lock_basin', 'harbour', 'anchorage', 'anchor_berth', 'restricted_area',
  'rock', 'wreck', 'obstruction', 'cable_overhead', 'pipeline_overhead',
  // not submarine cables or pipelines (owner's decision 2026-12-20): they cross every bay and say nothing to a sailor on the way
  // not fairways (owner's decision 2026-12-18) nor ferry routes (2026-12-19): they run everywhere in harbours and channels
  'recommended_track', 'navigation_line', ...TSS,
  'signal_station_traffic', 'signal_station_warning', 'rescue_station',
]
const NAV = new Set(NAV_TYPES)

/** Restrictions that keep a restricted area clickable (owner's decision 2026-12-18): entry prohibited. */
const NO_ENTRY = ['entry_prohibited', 'no_entry']

/** A navigation mark worth a pop-up: a restricted area only where entry is prohibited. */
export function clickable(p: SeamarkProps): boolean {
  const type = TYPE_OF(p)
  if (!type || !NAV.has(type)) return false
  if (type !== 'restricted_area') return true
  const r = (str(p['seamark:restricted_area:restriction']) ?? str(p['seamark:restriction']) ?? str(p.restriction) ?? '').toLowerCase()
  return r.split(';').some((x) => NO_ENTRY.includes(x.trim()))
}

/** `clickable` as a MapLibre filter (Nautical's hit layers). */
const CLICKABLE_FILTER = [
  'all',
  ['in', ['get', 'type'], ['literal', NAV_TYPES]],
  [
    'any',
    ['!=', ['get', 'type'], 'restricted_area'],
    ['let', 'r', ['coalesce', ['get', 'seamark:restricted_area:restriction'], ['get', 'seamark:restriction'], ['get', 'restriction'], ''], ['any', ...NO_ENTRY.map((v) => ['in', v, ['var', 'r']])]],
  ],
] as unknown as FilterSpecification

/**
 * Whether Seamap's Sea chart draws a point at the current zoom: the one rule all its seamark symbol layers share
 * (copied from https://tiles.openwaters.io/seamap/style.json, 2026-12-18): a seamark's `cell_rank` below a limit by
 * its `family` and zoom (from 13: all). Nautical's hit layers use it, so its clicks find what the chart shows.
 */
export const VISIBLE_AT_ZOOM = [
  '<',
  ['coalesce', ['get', 'cell_rank'], 0],
  [
    'step', ['zoom'],
    ['match', ['get', 'family'], 'hazard', 2, 'major_aid', 1, 'minor_aid', 1, 'harbour', 1, 'structure', 1, 999],
    9, ['match', ['get', 'family'], 'hazard', 4, 'major_aid', 3, 'minor_aid', 2, 'harbour', 1, 'structure', 2, 999],
    11, ['match', ['get', 'family'], 'hazard', 8, 'major_aid', 6, 'minor_aid', 4, 'harbour', 3, 'structure', 4, 999],
    13, 999,
  ],
] as unknown as FilterSpecification

export type SeamarkProps = Record<string, string | number | boolean | null | undefined>

/** Where boats stay: their pop-ups link to Navily (owner, 2027-01-01). */
const NAVILY_TYPES = new Set(['harbour', 'anchorage', 'anchor_berth'])

export interface SeamarkEntry {
  /** One per OpenStreetMap object (it may be cut by tiles and drawn by several layers). */
  key: string
  /** Its name, else its kind. */
  title: string
  /** Its kind under the name ("Lateral buoy, port"); null when the title is the kind. */
  kind: string | null
  lines: string[]
  osm: { type: 'node' | 'way'; id: number } | null
  /** Where the pop-up points: the seamark itself (a point), else null (the click). */
  position: [number, number] | null
  /** A harbour or anchorage: the pop-up links to Navily there. */
  navily?: true
}

type Geometry = 'Point' | 'MultiPoint' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon' | string

const str = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null
  const s = String(v).trim()
  return s ? s.slice(0, 200) : null
}
const num = (v: unknown): number | null => {
  const s = str(v)
  if (!s) return null
  const n = Number(s.replace(',', '.').replace(/\s*m$/i, ''))
  return Number.isFinite(n) ? n : null
}
/** OpenStreetMap's bridge categories that open, as the server's `seamap/features.ts` has them. */
const OPENING = new Set(['opening', 'bascule', 'swing', 'lifting', 'rolling', 'draw', 'transporter', 'tilt', 'retractable', 'pontoon', 'floating', 'moveable', 'movable'])

/**
 * Whether a bridge seamark opens, decided as the server does (`bridgeDetails`): its category, else a mapped closed or
 * open clearance (a moving bridge); a plain clearance or no clue at all counts as fixed here (it only picks the icon).
 */
export function bridgeOpens(p: SeamarkProps): boolean {
  const category = str(p['seamark:bridge:category'] ?? p.category)?.toLowerCase().split(';')[0] ?? null
  if (category) return OPENING.has(category)
  return num(p['seamark:bridge:clearance_height_closed']) !== null || num(p['seamark:bridge:clearance_height_open']) !== null
}

const first = (v: unknown) => str(v)?.split(';')[0]?.trim().toLowerCase() ?? null

/** OpenStreetMap's own value ("recreation_zone") as words, where no text of ours fits: data, like a name. */
const words = (v: string) => {
  const s = v.replace(/[_:]+/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Our text for an OpenStreetMap value, else the value as words. */
function named(prefix: string, value: string | null): string | null {
  if (!value) return null
  const key = `${prefix}.${value.toLowerCase().replace(/[\s-]+/g, '_')}`
  return hasMessage(key) ? t(key) : words(value)
}

const TYPE_OF = (p: SeamarkProps) => str(p['seamark:type']) ?? str(p.type) ?? (p.water === 'lock' ? 'lock_basin' : null)

/** A tag of the seamark's own type: `seamark:buoy_lateral:category` … */
const own = (p: SeamarkProps, type: string, tag: string) => p[`seamark:${type}:${tag}`]

const COLOUR_CODES: Record<string, string> = { white: 'W', red: 'R', green: 'G', yellow: 'Y', blue: 'Bu', orange: 'Or', violet: 'Vi', amber: 'Am' }

/**
 * The light as charts write it, one line per different light: "Fl(2) G 6s", "Iso WRG 4s" (sectors of one light),
 * "VQ(6)+LFl 10s" (white alone without its letter). Height and range are given apart (they are lengths, in the user's units).
 */
export function lightText(p: SeamarkProps): { character: string; height: number | null; range: number | null }[] {
  const prefixes = ['seamark:light']
  for (let i = 1; i <= 32; i++) if (str(p[`seamark:light:${i}:character`]) || str(p[`seamark:light:${i}:colour`])) prefixes.push(`seamark:light:${i}`)
  const lights: Array<{ base: string; colours: string[]; period: string | null; height: number | null; range: number | null }> = []
  for (const pre of prefixes) {
    const character = str(p[`${pre}:character`])
    if (!character) continue
    const group = str(p[`${pre}:group`])
    const period = str(p[`${pre}:period`])
    // the group after the first part: Fl(2), VQ(6)+LFl
    const base = group && !character.includes('(') ? character.replace(/^([A-Za-z.]+)/, `$1(${group})`) : character
    const colours = (str(p[`${pre}:colour`]) ?? '').split(';').map((c) => COLOUR_CODES[c.trim().toLowerCase()] ?? '').filter(Boolean)
    const same = lights.find((l) => l.base === base && l.period === period)
    if (same) {
      for (const c of colours) if (!same.colours.includes(c)) same.colours.push(c)
      continue
    }
    lights.push({ base, colours, period, height: num(p[`${pre}:height`]), range: num(p[`${pre}:range`]) })
  }
  if (!lights.length) {
    // Seamap's own summary ("LFl.G.10s"): its dots between parts as spaces, decimals kept
    const summary = str(p.light)
    return summary ? [{ character: summary.replace(/(?<=[A-Za-z)])\.|\.(?=[A-Za-z])/g, ' '), height: null, range: null }] : []
  }
  return lights.map((l) => ({
    // white alone goes without a letter, as on charts
    character: [l.base, l.colours.join('') === 'W' ? '' : l.colours.join(''), l.period ? `${l.period}s` : ''].filter(Boolean).join(' '),
    height: l.height,
    range: l.range,
  }))
}

/** "--0401" (OpenStreetMap's month and day) → the month's name. */
function month(v: unknown): string | null {
  const m = /^-*(\d{2})(\d{2})?$/.exec(str(v) ?? '')
  const n = m ? Number(m[1]) : NaN
  if (!(n >= 1 && n <= 12)) return null
  return new Intl.DateTimeFormat(formatLocale(), { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, n - 1, 15)))
}

/** OpenStreetMap's maxspeed ("20" km/h, "5 knots", "10 mph") in m/s. */
function maxspeed(v: unknown): number | null {
  const m = /^(\d+(?:[.,]\d+)?)\s*(knots|kn|mph|km\/h)?$/i.exec(str(v) ?? '')
  if (!m) return null
  const n = Number(m[1]!.replace(',', '.'))
  const unit = m[2]?.toLowerCase()
  return unit === 'knots' || unit === 'kn' ? (n * 1852) / 3600 : unit === 'mph' ? (n * 1609.344) / 3600 : n / 3.6
}

/** Colours with their pattern: "Black, yellow (horizontal bands)". */
function colours(colour: unknown, pattern: unknown): string | null {
  const list = (str(colour) ?? '').split(/[;_]/).map((c) => c.trim().toLowerCase()).filter(Boolean)
  if (!list.length) return null
  const unique = list.filter((c, i) => list.indexOf(c) === i)
  const text = unique.map((c, i) => (i === 0 ? named('seamark.colour', c)! : named('seamark.colour', c)!.toLowerCase())).join(', ')
  const pat = first(pattern)
  return pat && unique.length > 1 ? `${text} (${named('seamark.pattern', pat)!.toLowerCase()})` : text
}

/** What one seamark's pop-up says. */
export function seamarkInfo(p: SeamarkProps, geometry: Geometry, position: [number, number] | null = null): SeamarkEntry {
  const type = TYPE_OF(p) ?? 'unknown'
  const category = first(p.category) ?? first(own(p, type, 'category'))
  const typeName = named('seamark.type', type)!
  const lines: string[] = []
  let kind: string
  const harbourKind = `way.harbourKind.${category}`
  if (type === 'harbour') kind = hasMessage(harbourKind) ? t(harbourKind) : typeName
  else if (type === 'notice') kind = category ? t('seamark.noticeOf', { notice: named('seamark.notice', category)! }) : typeName
  else kind = category ? `${typeName}, ${named('seamark.cat', category)!.toLowerCase()}` : typeName

  const name = str(p.name) ?? str(p['seamark:name']) ?? (type === 'lock_basin' ? (str(p.wikipedia)?.replace(/^\w+:/, '') ?? null) : null)

  // the look: shape and colours, then the topmark
  const look = [named('seamark.shape', first(p.shape) ?? first(own(p, type, 'shape'))), colours(p.color ?? own(p, type, 'colour'), p.color_pattern ?? own(p, type, 'colour_pattern'))].filter(Boolean)
  if (look.length) lines.push(look.map((s, i) => (i ? s!.toLowerCase() : s)).join(', '))
  const topShape = first(p.topmark_shape) ?? first(p['seamark:topmark:shape'])
  if (topShape) {
    const topColour = colours(p.topmark_color ?? p['seamark:topmark:colour'], p.topmark_color_pattern ?? p['seamark:topmark:colour_pattern'])
    lines.push(t('seamark.topmark', { topmark: [named('seamark.topmarkShape', topShape), topColour?.toLowerCase()].filter(Boolean).join(', ') }))
  }
  for (const l of lightText(p)) {
    const extra = [l.height !== null ? t('seamark.lightHeight', { height: formatBoatLength(l.height) }) : null, l.range !== null ? t('seamark.lightRange', { range: formatDistance(l.range * 1852) }) : null]
    lines.push([t('seamark.light', { light: l.character }), ...extra].filter(Boolean).join(' · '))
  }

  // what the kind brings
  if (type === 'bridge') {
    const closed = num(p['seamark:bridge:clearance_height_closed'])
    const fixed = num(p['seamark:bridge:clearance_height'])
    const open = num(p['seamark:bridge:clearance_height_open'])
    if (closed !== null) lines.push(t('way.clearanceClosed', { clearance: formatBoatLength(closed) }))
    else if (fixed !== null) lines.push(t('way.clearance', { clearance: formatBoatLength(fixed) }))
    if (open !== null) lines.push(t('way.clearanceOpen', { clearance: formatBoatLength(open) }))
  }
  if (type === 'cable_overhead' || type === 'pipeline_overhead') {
    const h = num(own(p, type, 'vertical_clearance_safe')) ?? num(own(p, type, 'vertical_clearance'))
    if (h !== null) lines.push(t('way.clearance', { clearance: formatBoatLength(h) }))
  }
  const width = num(own(p, type, 'clearance_width'))
  if (width !== null) lines.push(t('way.width', { width: formatBoatLength(width) }))
  if (type === 'restricted_area') {
    const restrictions = (str(own(p, type, 'restriction')) ?? '').split(';').map((r) => r.trim()).filter(Boolean)
    if (restrictions.length) lines.push(restrictions.map((r, i) => (i ? named('seamark.restriction', r)!.toLowerCase() : named('seamark.restriction', r))).join(', '))
    const speed = maxspeed(p.maxspeed)
    if (speed !== null) lines.push(t('seamark.maxspeed', { speed: formatSpeed(speed) }))
  }
  if (type === 'notice') {
    const info = str(p['seamark:notice:information'])
    if (info) lines.push(category === 'make_radio_contact' && /^\d+$/.test(info) ? t('way.vhf', { channel: info }) : info)
  }
  if (type === 'rock' || type === 'wreck' || type === 'obstruction') {
    const level = first(own(p, type, 'water_level'))
    if (level) lines.push(named('seamark.waterLevel', level)!)
    const depth = num(p.depth) ?? num(own(p, type, 'depth'))
    if (depth !== null) lines.push(t('seamark.depthOver', { depth: formatDepth(depth) }))
  }
  if (type === 'navigation_line' || type === 'recommended_track') {
    const orientation = num(own(p, type, 'orientation'))
    if (orientation !== null) lines.push(t('seamark.orientation', { bearing: `${Math.round(orientation)}°` }))
  }
  if (type === 'rescue_station' && str(p.operator)) lines.push(str(p.operator)!)
  const vhf = str(p.vhf) ?? str(own(p, type, 'vhf')) ?? str(p['seamark:communication:channel'])
  if (vhf) lines.push(t('way.vhf', { channel: vhf }))
  const from = month(p['seamark:period_start'])
  const to = month(p['seamark:period_end'])
  if (from && to) lines.push(t('seamark.seasonal', { from, to }))
  const hours = str(p.opening_hours) ?? str(own(p, type, 'opening_hours'))
  if (hours) lines.push(t('way.openingHours', { hours }))
  // a notice's own information is its VHF channel or text above, not a note
  const note = str(p['seamark:information']) ?? (type === 'notice' ? null : str(own(p, type, 'information')))
  if (note) lines.push(note)

  const id = Number(p.osm_id)
  const osm = Number.isSafeInteger(id) && id > 0 ? { type: geometry === 'Point' || geometry === 'MultiPoint' ? ('node' as const) : ('way' as const), id } : null
  // a badge (SeamarkBadges) is the same seamark as its bridge or lock: one entry
  return { key: str(p.badge_key) ?? (osm ? `${type}:${osm.id}` : `${type}:${name ?? ''}:${position?.join(',') ?? ''}`), title: name ?? kind, kind: name ? kind : null, lines, osm, position, ...(NAVILY_TYPES.has(type) ? { navily: true as const } : {}) }
}

/** The layers a click looks at: the Sea chart's own seamark layers, else Nautical's invisible ones. */
export function seamarkLayers(map: MapLibreMap): string[] {
  const layers = map.getStyle()?.layers ?? []
  return layers
    .filter((l) => 'source' in l && !SEAMARK_HOVER_LAYERS.includes(l.id as never) && (l.id === 'seamark-badges' || l.source === SEAMARK_HITS || (l.source === SEAMAP_SOURCE && (l as { 'source-layer'?: string })['source-layer'] === 'seamark')))
    .map((l) => l.id)
}

/** Invisible layers with Seamap's navigation marks, for a style that draws OpenSeaMap's symbols as pictures (Nautical). */
export function seamarkHitLayers(): LayerSpecification[] {
  // the points from POINT_MIN_ZOOM keep the source's tiles loaded for the badges too (they read it on Nautical)
  const base = { source: SEAMARK_HITS, 'source-layer': 'seamark' }
  return [
    { ...base, id: 'seamark-hits-points', type: 'circle', minzoom: POINT_MIN_ZOOM, filter: ['all', ['==', ['geometry-type'], 'Point'], CLICKABLE_FILTER, VISIBLE_AT_ZOOM], paint: { 'circle-radius': 8, 'circle-opacity': 0, 'circle-stroke-opacity': 0 } },
    { ...base, id: 'seamark-hits-lines', type: 'line', minzoom: SEAMARK_MIN_ZOOM, filter: ['all', ['!=', ['geometry-type'], 'Point'], CLICKABLE_FILTER], paint: { 'line-width': 8, 'line-opacity': 0 } },
  ] as LayerSpecification[]
}

/** The highlight of the seamark pointed at or opened: a ring, its line, its area tinted with its outline. */
export const SEAMARK_HOVER_LAYERS = ['seamark-hover-fill', 'seamark-hover-casing', 'seamark-hover-line', 'seamark-hover-ring'] as const
const NOTHING: FilterSpecification = ['==', ['get', 'osm_id'], -1]

/**
 * Layers on the seamarks' own source, showing one OpenStreetMap object (`showSeamark`). Drawn from the tiles, so a
 * large area cut into tiles shows no tile edges: MapLibre draws each tile only inside its bounds.
 */
export function seamarkHoverLayers(source: string): LayerSpecification[] {
  const base = { source, 'source-layer': 'seamark', minzoom: POINT_MIN_ZOOM, filter: NOTHING }
  const areas: FilterSpecification = ['==', ['geometry-type'], 'Polygon']
  const notPoints: FilterSpecification = ['!=', ['geometry-type'], 'Point']
  const points: FilterSpecification = ['==', ['geometry-type'], 'Point']
  return [
    { ...base, id: 'seamark-hover-fill', type: 'fill', metadata: { only: areas }, paint: { 'fill-color': '#111827', 'fill-opacity': 0.1 } },
    { ...base, id: 'seamark-hover-casing', type: 'line', metadata: { only: notPoints }, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.9 } },
    { ...base, id: 'seamark-hover-line', type: 'line', metadata: { only: notPoints }, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#111827', 'line-width': 2.5 } },
    { ...base, id: 'seamark-hover-ring', type: 'circle', metadata: { only: points }, paint: { 'circle-radius': 12, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#111827', 'circle-stroke-width': 2.5 } },
  ] as LayerSpecification[]
}

/** Highlights one seamark: its OpenStreetMap object, and its badge (`SeamarkBadges`) by its key. `null`: none. */
export function showSeamark(map: MapLibreMap, osmId: number | null, key: string | null = null): void {
  if (map.getLayer('seamark-badge-ring')) map.setFilter('seamark-badge-ring', ['==', ['get', 'badge_key'], key ?? ''])
  for (const id of SEAMARK_HOVER_LAYERS) {
    const layer = map.getLayer(id)
    if (!layer) continue
    const only = (layer.metadata as { only?: FilterSpecification } | undefined)?.only
    map.setFilter(id, osmId === null ? NOTHING : (['all', ['==', ['get', 'osm_id'], osmId], ...(only ? [only] : [])] as FilterSpecification))
  }
}

/** Pixels from a point to a segment. */
function toSegment(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const k = dx || dy ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy))) : 0
  return Math.hypot(px - (a.x + k * dx), py - (a.y + k * dy))
}

/** Tile units (of 4096) from a tile's edge: an area is cut at most this far outside its tile (Seamap: 64). */
const CLIP_BUFFER = 128

/** How far a value (in tiles) lies from the nearest tile edge, in tile units: tile edges at every zoom the map reads. */
function nearTileEdge(tiles: number): boolean {
  for (let z = SEAMARK_MIN_ZOOM - 1; z <= 16; z++) {
    const units = tiles * 2 ** z * 4096
    const r = ((units % 4096) + 4096) % 4096
    if (Math.min(r, 4096 - r) <= CLIP_BUFFER) return true
  }
  return false
}

/**
 * A side the tile's cut made, not the area's own outline: exactly north–south or east–west, at a tile's edge (a large
 * area, e.g. the IJsselmeer's nature reserve, is a square of tile size inside each tile).
 */
export function isTileCut(a: number[], b: number[]): boolean {
  if (a[0] === b[0]) return nearTileEdge((a[0]! + 180) / 360)
  if (a[1] === b[1]) {
    const r = (a[1]! * Math.PI) / 180
    return nearTileEdge((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2)
  }
  return false
}

/** Pixels from the click to a feature: its point, its line, or an area's outline (inside a large area is not on it). */
function pixelsTo(map: MapLibreMap, f: MapGeoJSONFeature, x: number, y: number): number {
  const g = f.geometry
  const project = (c: number[]) => map.project([c[0]!, c[1]!])
  const areas = g.type === 'Polygon' || g.type === 'MultiPolygon'
  const lines = (rings: number[][][]) => {
    let best = Infinity
    for (const ring of rings) {
      const pts = ring.map(project)
      for (let i = 0; i + 1 < pts.length; i++) {
        // an area's outline, not where the tile cut it
        if (areas && isTileCut(ring[i]!, ring[i + 1]!)) continue
        best = Math.min(best, toSegment(x, y, pts[i]!, pts[i + 1]!))
      }
      if (pts.length === 1) best = Math.min(best, Math.hypot(x - pts[0]!.x, y - pts[0]!.y))
    }
    return best
  }
  switch (g.type) {
    case 'Point':
      return lines([[g.coordinates]])
    case 'MultiPoint':
      return lines(g.coordinates.map((c: number[]) => [c]))
    case 'LineString':
      return lines([g.coordinates])
    case 'MultiLineString':
    case 'Polygon':
      return lines(g.coordinates)
    case 'MultiPolygon':
      return lines(g.coordinates.flat())
    default:
      return Infinity
  }
}

/**
 * The navigation marks within `reach` pixels of a click (lines and area outlines within half that): points first, nearest first,
 * each OpenStreetMap object once, at most `MAX_ENTRIES`.
 */
export function seamarksAt(map: MapLibreMap, x: number, y: number, reach: number): SeamarkEntry[] {
  const zoom = map.getZoom()
  if (zoom < POINT_MIN_ZOOM) return []
  // further out only points (those the map draws) and the bridge and lock badges
  const pointsOnly = zoom < SEAMARK_MIN_ZOOM
  const layers = seamarkLayers(map)
  if (!layers.length) return []
  const hits = map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers })
  const found = new Map<string, { entry: SeamarkEntry; point: boolean; off: number }>()
  for (const f of hits) {
    const p = f.properties as SeamarkProps
    if (!clickable(p)) continue
    const badge = f.layer?.id === 'seamark-badges'
    const point = f.geometry.type === 'Point'
    if (pointsOnly && !point && !badge) continue
    // a badge (SeamarkBadges) counts wherever it was hit: the whole disc
    const off = badge ? 0 : pixelsTo(map, f, x, y)
    // lines and outlines run across much of a chart (anchorages, recommended tracks): half the reach, so the
    // weather at a point stays easy to pick between them; a buoy is aimed at and gets it all
    if (off > (point ? reach : reach / 2)) continue
    const entry = seamarkInfo(p, f.geometry.type, point ? [(f.geometry as { coordinates: number[] }).coordinates[0]!, (f.geometry as { coordinates: number[] }).coordinates[1]!] : null)
    const known = found.get(entry.key)
    // the seamark's point before its other parts, else the nearest part
    if (!known || (point && !known.point) || (point === known.point && off < known.off)) found.set(entry.key, { entry, point, off })
  }
  return [...found.values()]
    .sort((a, b) => Number(b.point) - Number(a.point) || a.off - b.off)
    .slice(0, MAX_ENTRIES)
    .map((f) => f.entry)
}
