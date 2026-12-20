import type { GeoJSONSource, Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import type { Position } from '../api/schema.gen.ts'
import { iconPath } from '../components/Icon.tsx'
import { BADGE_MIN_ZOOM, bridgeOpens, SEAMARK_HITS, type SeamarkProps } from './seamarks.ts'

export { BADGE_MIN_ZOOM }

/**
 * Bridges and locks marked on the map (0.22, owner's wish 2026-12-18: on the charts they are hard to find): a small
 * quiet badge with the bridge or lock icon on each, from zoom `BADGE_MIN_ZOOM`, on the maps with seamark pop-ups. A
 * click opens the seamark's pop-up (`SeamarkPick`). Made from the Seamap tiles the map has loaded: one badge per bridge
 * (its spans together) and per lock (its chambers together), as the route's "On the way" groups them; none beside the
 * route's own bridge and lock markers. MapLibre leaves out badges that would overlap until zoomed in, a bridge that opens last (`symbol-sort-key`).
 */
export const BADGE_SOURCE = 'seamark-badges'
export const BADGE_LAYER = 'seamark-badges'
export const BADGE_RING = 'seamark-badge-ring'
/** As the server groups them (`seamap/features.ts`): spans of one named bridge, unnamed spans, chambers of one lock. */
const SAME_NAMED_M = 300
const SAME_UNNAMED_M = 60
const SAME_LOCK_M = 250
/** A bridge's seamark on (or at) another object: the same bridge whatever their names (Sonderborg: the seamark node
 * "Kong Christian X's Bro" says it opens, the road's way "Kong Christian D. X's Bro" says nothing). */
const SAME_SPOT_M = 30
/** No badge this close to one of the route's own markers. */
const EXCLUDE_M = 150

export interface BadgeInput {
  properties: SeamarkProps
  geometry: { type: string; coordinates: unknown }
  /** Which layer of the tiles it came from: `water` holds the lock chambers (`water=lock`). */
  layer: 'seamark' | 'water'
}

type LngLat = [number, number]

function metresApart(a: LngLat, b: LngLat): number {
  const dy = (a[1] - b[1]) * 111_320
  const dx = (a[0] - b[0]) * 111_320 * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180)
  return Math.hypot(dx, dy)
}

/** A place for the badge: the point, a line's middle, an area's middle (of its corners: tile cuts don't move it far). */
function placeOf(g: BadgeInput['geometry']): LngLat | null {
  const flat = (c: unknown): number[][] => (Array.isArray(c) && typeof c[0] === 'number' ? [c as number[]] : Array.isArray(c) ? (c as unknown[]).flatMap(flat) : [])
  const pts = flat(g.coordinates)
  if (!pts.length) return null
  if (g.type === 'Point') return [pts[0]![0]!, pts[0]![1]!]
  if (g.type === 'LineString') {
    const mid = pts[Math.floor(pts.length / 2)]!
    return [mid[0]!, mid[1]!]
  }
  const xs = pts.map((p) => p[0]!)
  const ys = pts.map((p) => p[1]!)
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
}

interface Member {
  kind: 'bridge' | 'lock'
  props: SeamarkProps
  at: LngLat
  point: boolean
  /** Its lines and outlines (a point: one of one), to measure how near a point lies to it. */
  lines: LngLat[][]
}

const nameOf = (p: SeamarkProps) => (p.name ?? p['seamark:name'] ?? null) as string | null
const osmOf = (p: SeamarkProps) => {
  const n = Number(p.osm_id)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/** The lines and outlines of a geometry, a point as a line of one. */
function linesOf(g: BadgeInput['geometry']): LngLat[][] {
  const depth = (c: unknown): number => (Array.isArray(c) ? 1 + depth(c[0]) : 0)
  const out: LngLat[][] = []
  const walk = (c: unknown) => {
    if (!Array.isArray(c)) return
    if (depth(c) === 1) out.push([[c[0] as number, c[1] as number]])
    else if (depth(c) === 2) out.push((c as number[][]).map((p) => [p[0]!, p[1]!] as LngLat))
    else for (const x of c) walk(x)
  }
  walk(g.coordinates)
  return out
}

/** Metres from a point to the nearest of some lines (flat enough at these distances). */
function metresToLines(p: LngLat, lines: LngLat[][]): number {
  let best = Infinity
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const a = line[i]!
      const b = line[Math.min(i + 1, line.length - 1)]!
      const k = Math.cos((p[1] * Math.PI) / 180)
      const [ax, ay, bx, by, px, py] = [a[0] * k, a[1], b[0] * k, b[1], p[0] * k, p[1]]
      const l = (bx - ax) ** 2 + (by - ay) ** 2
      const t = l ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l)) : 0
      best = Math.min(best, metresApart(p, [(ax + t * (bx - ax)) / k, ay + t * (by - ay)]))
    }
  }
  return best
}

/** Two bridges at one spot: a point on or beside the other one. */
function sameSpot(a: Member, b: Member): boolean {
  if (a.point) return metresToLines(a.at, b.lines) <= SAME_SPOT_M
  if (b.point) return metresToLines(b.at, a.lines) <= SAME_SPOT_M
  return false
}

/** One badge per bridge and lock, away from the route's own markers (`exclude`): GeoJSON points for the map. */
export function badgeFeatures(inputs: BadgeInput[], exclude: Position[] = []) {
  const members: Member[] = []
  for (const f of inputs) {
    const p = f.properties
    const type = String(p['seamark:type'] ?? p.type ?? '')
    const kind = f.layer === 'water' ? (p.water === 'lock' ? 'lock' : null) : type === 'bridge' ? 'bridge' : type === 'lock_basin' ? 'lock' : null
    const at = kind ? placeOf(f.geometry) : null
    if (kind && at) members.push({ kind, props: p, at, point: f.geometry.type === 'Point', lines: linesOf(f.geometry) })
  }
  // the same OpenStreetMap object (cut by tiles) once, at the middle of its pieces
  const byOsm = new Map<string, Member[]>()
  const rest: Member[] = []
  for (const m of members) {
    const id = osmOf(m.props)
    if (id === null) rest.push(m)
    else byOsm.set(`${m.kind}:${id}`, [...(byOsm.get(`${m.kind}:${id}`) ?? []), m])
  }
  const objects = [
    ...[...byOsm.values()].map((ms) => ({ ...ms[0]!, lines: ms.flatMap((m) => m.lines), at: [ms.reduce((s, m) => s + m.at[0], 0) / ms.length, ms.reduce((s, m) => s + m.at[1], 0) / ms.length] as LngLat })),
    ...rest,
  ]
  // spans of one bridge, chambers of one lock
  const groups: Member[][] = []
  for (const o of objects) {
    const group = groups.find((g) =>
      g.some((m) => {
        if (m.kind !== o.kind) return false
        const d = metresApart(m.at, o.at)
        if (o.kind === 'lock') return d <= SAME_LOCK_M
        if (sameSpot(m, o)) return true
        if (nameOf(m.props) !== nameOf(o.props)) return false
        return nameOf(o.props) ? d <= SAME_NAMED_M : d <= SAME_UNNAMED_M
      }),
    )
    if (group) group.push(o)
    else groups.push([o])
  }
  const features = []
  for (const g of groups) {
    // its details from the member that has most: a span that opens (a bridge with fixed spans and one that opens, such
    // as the Schellingwouderbrug: its icon and pop-up say it opens, with the VHF channel), a mapped seamark with an id
    // and a name, a point
    const opens = (m: Member) => Number(m.kind === 'bridge' && bridgeOpens(m.props))
    const best = [...g].sort((a, b) => opens(b) - opens(a) || Number(osmOf(b.props) !== null) - Number(osmOf(a.props) !== null) || Number(!!nameOf(b.props)) - Number(!!nameOf(a.props)) || Number(b.point) - Number(a.point))[0]!
    const at: LngLat = best.kind === 'lock' ? [g.reduce((s, m) => s + m.at[0], 0) / g.length, g.reduce((s, m) => s + m.at[1], 0) / g.length] : best.at
    if (exclude.some((e) => metresApart(at, [e.longitude, e.latitude]) <= EXCLUDE_M)) continue
    const name = nameOf(best.props) ?? g.map((m) => nameOf(m.props)).find(Boolean) ?? null
    const props: Record<string, string | number> = {}
    for (const [k, v] of Object.entries(best.props)) if (v !== null && v !== undefined) props[k] = typeof v === 'boolean' ? String(v) : v
    if (name) props.name = name
    // a chamber from the water layer: a lock as a seamark
    if (best.kind === 'lock') props.type = props['seamark:type'] = 'lock_basin'
    const id = osmOf(best.props)
    // a bridge that opens has its own picture (the span that speaks for it opens when any does)
    props.badge = opens(best) ? 'bridgeOpening' : best.kind
    props.badge_key = id !== null ? `${props.type}:${id}` : `${props.type}:badge:${at[0].toFixed(5)},${at[1].toFixed(5)}`
    features.push({ type: 'Feature' as const, properties: props, geometry: { type: 'Point' as const, coordinates: at } })
  }
  return features
}

/** The badge pictures: a white disc with a grey ring and the icon (drawn, no files to load). */
function badgeImage(icon: 'bridge' | 'bridgeOpening' | 'lock'): ImageData | null {
  try {
    const ratio = 2
    // a little larger than the route's own markers (24 px), quieter in grey (owner's wish: bigger than 22 px)
    const size = 28 * ratio
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx || typeof Path2D === 'undefined') return null
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, size / 2 - 2 * ratio, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.lineWidth = 1.5 * ratio
    ctx.strokeStyle = '#64748b'
    ctx.stroke()
    // the 24-unit icon in 17 px
    const scale = (17 * ratio) / 24
    ctx.translate((size - 24 * scale) / 2, (size - 24 * scale) / 2)
    ctx.scale(scale, scale)
    ctx.lineWidth = 2
    ctx.lineCap = ctx.lineJoin = 'round'
    ctx.strokeStyle = '#334155'
    ctx.stroke(new Path2D(iconPath(icon)))
    return ctx.getImageData(0, 0, size, size)
  } catch {
    return null
  }
}

const EMPTY = { type: 'FeatureCollection' as const, features: [] }

/** Puts the badges on the map and keeps them up to date as tiles come in and the map moves. */
export function SeamarkBadges({ map, exclude }: { map: MapLibreMap; exclude: Position[] }) {
  const excludeRef = useRef(exclude)
  excludeRef.current = exclude
  const updateRef = useRef<() => void>(() => {})
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const tiles = () => (map.getSource('seamap') ? 'seamap' : map.getSource(SEAMARK_HITS) ? SEAMARK_HITS : null)
    const install = () => {
      if (!tiles()) return
      for (const icon of ['bridge', 'bridgeOpening', 'lock'] as const) {
        const image = map.hasImage(`tw-${icon}`) ? null : badgeImage(icon)
        if (image) map.addImage(`tw-${icon}`, image, { pixelRatio: 2 })
      }
      if (!map.getSource(BADGE_SOURCE)) map.addSource(BADGE_SOURCE, { type: 'geojson', data: EMPTY })
      if (!map.getLayer(BADGE_RING)) {
        map.addLayer({ id: BADGE_RING, type: 'circle', source: BADGE_SOURCE, minzoom: BADGE_MIN_ZOOM, filter: ['==', ['get', 'badge_key'], ''], paint: { 'circle-radius': 18, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#111827', 'circle-stroke-width': 2.5 } })
      }
      if (!map.getLayer(BADGE_LAYER)) {
        map.addLayer({
          id: BADGE_LAYER,
          type: 'symbol',
          source: BADGE_SOURCE,
          minzoom: BADGE_MIN_ZOOM,
          layout: { 'icon-image': ['match', ['get', 'badge'], 'lock', 'tw-lock', 'bridgeOpening', 'tw-bridgeOpening', 'tw-bridge'], 'icon-allow-overlap': false, 'icon-padding': 1, 'symbol-sort-key': ['match', ['get', 'badge'], 'bridgeOpening', 0, 1] },
        })
      }
      later()
    }
    const update = () => {
      const source = map.getSource(BADGE_SOURCE) as GeoJSONSource | undefined
      const from = tiles()
      if (!source || !from) return
      if (map.getZoom() < BADGE_MIN_ZOOM) return source.setData(EMPTY)
      const inputs: BadgeInput[] = [
        ...map.querySourceFeatures(from, { sourceLayer: 'seamark', filter: ['in', ['get', 'type'], ['literal', ['bridge', 'lock_basin']]] }).map((f) => ({ properties: f.properties as SeamarkProps, geometry: f.geometry as BadgeInput['geometry'], layer: 'seamark' as const })),
        ...map.querySourceFeatures(from, { sourceLayer: 'water', filter: ['==', ['get', 'water'], 'lock'] }).map((f) => ({ properties: f.properties as SeamarkProps, geometry: f.geometry as BadgeInput['geometry'], layer: 'water' as const })),
      ]
      source.setData({ type: 'FeatureCollection', features: badgeFeatures(inputs, excludeRef.current) })
    }
    updateRef.current = update
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(update, 200)
    }
    const onData = (e: MapSourceDataEvent) => {
      if (e.sourceId === tiles() && e.isSourceLoaded) later()
    }
    // after a style change (its layers are gone); idempotent. `isStyleLoaded()` waits for every tile: not that
    map.on('styledata', install)
    map.on('moveend', later)
    map.on('sourcedata', onData)
    install()
    return () => {
      clearTimeout(timer)
      map.off('styledata', install)
      map.off('moveend', later)
      map.off('sourcedata', onData)
      updateRef.current = () => {}
      // the map may be gone already (the page left)
      try {
        for (const id of [BADGE_LAYER, BADGE_RING]) if (map.getLayer(id)) map.removeLayer(id)
        if (map.getSource(BADGE_SOURCE)) map.removeSource(BADGE_SOURCE)
      } catch {
        // nothing to remove
      }
    }
  }, [map])
  // the route's markers changed: badges again
  const key = exclude.map((e) => `${e.latitude},${e.longitude}`).join(';')
  useEffect(() => {
    updateRef.current()
  }, [key])
  return null
}
