/**
 * Builds the country map at sea (owner's decisions 2026-12-20), all three files from the same lines, so what the maps draw
 * is what the server goes by:
 * - `server/data/waters.json.gz`: each country's internal waters and territorial sea, for `server/src/geo/countries.ts`;
 * - `web/public/sea-borders.json`: where two countries' waters meet;
 * - `web/public/territorial-limits.json`: where a country's waters end and international waters begin (12 nm in most places).
 *
 *   node scripts/countries/waters.mjs [folder]     (needs countries.json.gz: run build.mjs first)
 *
 * Source: Marine Regions, Maritime Boundaries Geodatabase v4 (Flanders Marine Institute, CC BY 4.0), from its public web
 * service (250 MB; the build itself takes about 80 s); with a folder the two layers are kept there as `world_<layer>.json` and read again.
 * Neighbours share their points (where one has a point the other lacks, it is added), so every shared stretch is simplified
 * once, for both. Between two countries finely
 * (~30 m); coasts and outer limits coarsely (~200 m). Territories go by the
 * code Natural Earth uses for them, else by their sovereign's (Canary Islands: ES).
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { area, countryName, encode, ENCODING, join, round, simplify } from './geometry.mjs'

const LAYERS = ['eez_12nm', 'eez_internal_waters']
const SERVICE = 'https://geo.vliz.be/geoserver/MarineRegions/wfs?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json&typeNames=MarineRegions:'
const CODES = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson'
const FINE = 0.0003
const COARSE = 0.002
/** Holes and polygons smaller than this (square degrees, ~10 km²) that touch no other country's waters go: islets. */
const MIN_AREA = 0.0015
/** An outer limit lies further than this off any coast; what is nearer is coast itself. */
const OFF_COAST_M = 2 * 1852
/** Holes in a country's waters smaller than this (square degrees, ~350 km²) are land or sandbanks, not open sea. */
const MIN_HOLE = 0.05
/** Limits shorter than this (degrees, ~5 km) are left out. */
const MIN_LIMIT = 0.05

const since = performance.now()
const step = (what) => console.error(`${((performance.now() - since) / 1000).toFixed(1)} s ${what}`)
const root = path.resolve(import.meta.dirname, '../..')
const folder = process.argv[2]
const addTo = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]))

async function layer(name) {
  const file = folder && path.join(folder, `world_${name}.json`)
  if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).features
  const res = await fetch(SERVICE + name)
  if (!res.ok) throw new Error(`${name}: ${res.status}`)
  const body = Buffer.from(await res.arrayBuffer())
  if (file) fs.writeFileSync(file, body)
  return JSON.parse(body.toString('utf8')).features
}
const [features, codes] = await Promise.all([
  Promise.all(LAYERS.map(layer)).then((l) => l.flat()),
  fetch(CODES).then(async (r) => new Map((await r.json()).features.map((f) => [f.properties.ISO_A3_EH, f.properties.ISO_A2_EH]))),
])

step('read')
// ---- rings as vertex ids: points within ~1 m are one ----
const ids = new Map()
const points = []
const idOf = ([x, y]) => {
  const key = Math.round((x + 180) * 1e5) * 2e7 + Math.round((y + 90) * 1e5)
  let id = ids.get(key)
  if (id === undefined) ids.set(key, (id = points.push([x, y]) - 1))
  return id
}
const rings = [] // { code, polygon, outer, ids }
let polygons = 0
for (const f of features) {
  const p = f.properties
  const code = codes.get(p.iso_ter1) ?? codes.get(p.iso_sov1)
  if (!/^[A-Z]{2}$/.test(code ?? '')) {
    console.error(`left out: ${p.geoname} (${p.iso_ter1} / ${p.iso_sov1})`)
    continue
  }
  for (const poly of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) {
    const polygon = polygons++
    poly.forEach((ring, n) => {
      const list = ring.map(idOf).filter((id, i, all) => id !== all[i - 1])
      if (list.length > 1 && list[0] === list.at(-1)) list.pop()
      if (list.length >= 3) rings.push({ code, polygon, sea: p.pol_type === '12NM', outer: n === 0, ids: list, area: area(ring) })
    })
  }
}

// ---- who lies on the other side of each edge ----
const edgeKey = (a, b) => (a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a)
if (points.length > 2 ** 26) throw new Error('too many points')
const first = new Map()
const second = new Map()
const pairEdges = () => rings.forEach((ring, r) => {
  ring.ids.forEach((a, i) => {
    const k = edgeKey(a, ring.ids[(i + 1) % ring.ids.length])
    if (first.has(k)) second.set(k, r)
    else first.set(k, r)
  })
})
pairEdges()
step('edges paired')

// a point of one country on an edge of another (within ~5 m) goes into that edge, so the two match
const NEAR = 5e-5
const BIG = 0.25 // cells where two countries' waters come together …
const SMALL = 0.02 // … and the points in them
const cell = (x, y, size) => Math.floor((x + 180) / size) * 1e5 + Math.floor((y + 90) / size)
const mixed = new Map() // big cell → its country, or true with more than one
for (const ring of rings) {
  for (const id of ring.ids) {
    const c = cell(...points[id], BIG)
    const was = mixed.get(c)
    if (was === undefined) mixed.set(c, ring.code)
    else if (was !== ring.code) mixed.set(c, true)
  }
}
const near = new Map() // small cell → [point, country]
for (const ring of rings) {
  for (const id of ring.ids) if (mixed.get(cell(...points[id], BIG)) === true) addTo(near, cell(...points[id], SMALL), [id, ring.code])
}
let added = 0
for (const ring of rings) {
  const out = []
  ring.ids.forEach((a, i) => {
    out.push(a)
    const b = ring.ids[(i + 1) % ring.ids.length]
    const [[ax, ay], [bx, by]] = [points[a], points[b]]
    if (second.has(edgeKey(a, b)) || Math.abs(bx - ax) > 5) return
    if (mixed.get(cell(ax, ay, BIG)) !== true && mixed.get(cell(bx, by, BIG)) !== true) return
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2
    const on = new Map()
    for (let cx = Math.floor((Math.min(ax, bx) - NEAR + 180) / SMALL); cx <= Math.floor((Math.max(ax, bx) + NEAR + 180) / SMALL); cx++) {
      for (let cy = Math.floor((Math.min(ay, by) - NEAR + 90) / SMALL); cy <= Math.floor((Math.max(ay, by) + NEAR + 90) / SMALL); cy++) {
        for (const [id, code] of near.get(cx * 1e5 + cy) ?? []) {
          if (code === ring.code || id === a || id === b) continue
          const [x, y] = points[id]
          const t = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2
          if (t > 0 && t < 1 && Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y) < NEAR) on.set(id, t)
        }
      }
    }
    for (const [id] of [...on].sort((p, q) => p[1] - q[1])) out.push(id)
    added += on.size
  })
  ring.ids = out.filter((id, i) => id !== out[(i + 1) % out.length])
}
console.error(`${added} points added where neighbours' lines didn't match`)
first.clear()
second.clear()
pairEdges()
step('edges matched')
const across = (r, a, b) => {
  const k = edgeKey(a, b)
  const s = second.get(k)
  return s === undefined ? -1 : s === r ? first.get(k) : s
}

// ---- each ring in stretches with one neighbour, simplified the same way from both sides ----
const seaBorders = new Map()
const outer = [] // [code, points]
const kept = new Map() // polygon → { code, rings }
rings.forEach((ring, r) => {
  const n = ring.ids.length
  const side = ring.ids.map((a, i) => across(r, a, ring.ids[(i + 1) % n]))
  const foreign = side.some((s) => s >= 0 && rings[s].code !== ring.code)
  if (!foreign && ring.area < MIN_AREA) return
  if (!ring.outer && !kept.has(ring.polygon)) return // its outline went
  let start = side.findIndex((s, i) => s !== side[(i + n - 1) % n])
  if (start < 0) start = ring.ids.indexOf(ring.ids.reduce((m, v) => Math.min(m, v)))
  const out = []
  for (let i = 0; i < n; ) {
    const s = side[(start + i) % n]
    const stretch = [ring.ids[(start + i) % n]]
    while (i < n && side[(start + i) % n] === s) stretch.push(ring.ids[(start + ++i) % n])
    const border = s >= 0 && rings[s].code !== ring.code
    const flip = stretch[0] > stretch.at(-1) || (stretch[0] === stretch.at(-1) && stretch[1] > stretch.at(-2))
    if (flip) stretch.reverse()
    let line = simplify(stretch.map((id) => points[id]), border ? FINE : COARSE)
    if (border && ring.code < rings[s].code) {
      addTo(seaBorders, `${ring.code}-${rings[s].code}`, line)
    }
    if (s < 0 && ring.sea && (ring.outer || ring.area > MIN_HOLE)) outer.push([ring.code, line])
    if (flip) line = line.toReversed()
    out.push(...line.slice(0, -1))
  }
  if (out.length < 3) return
  out.push(out[0])
  const entry = kept.get(ring.polygon) ?? { code: ring.code, rings: [] }
  entry.rings.push(out)
  kept.set(ring.polygon, entry)
})

step('simplified')
const countries = new Map()
for (const { code, rings } of kept.values()) addTo(countries, code, rings.map(encode))
const SOURCE = 'Marine Regions (Flanders Marine Institute), Maritime Boundaries Geodatabase: Territorial Seas (12NM) v4, https://doi.org/10.14284/633, and Internal Waters v4, https://doi.org/10.14284/631; CC BY 4.0, simplified; not for navigation, no legal value'
const write = (file, body) => {
  fs.writeFileSync(path.join(root, file), body)
  const size = file.endsWith('.gz') ? body.length : zlib.gzipSync(body, { level: 9 }).length
  console.error(`${file}: ${(body.length / 1e6).toFixed(2)} MB, gzipped ${(size / 1e6).toFixed(2)} MB`)
}
const waters = { source: SOURCE, encoding: ENCODING, countries: [...countries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, polygons]) => ({ code, polygons })) }
write('server/data/waters.json.gz', zlib.gzipSync(JSON.stringify(waters), { level: 9 }))

const geojson = (features) => JSON.stringify({ type: 'FeatureCollection', source: SOURCE, features })
const lines = (properties, list) => ({ type: 'Feature', properties, geometry: { type: 'MultiLineString', coordinates: list.map((l) => l.map((p) => p.map(round))) } })
write('web/public/sea-borders.json', geojson([...seaBorders].sort(([a], [b]) => (a < b ? -1 : 1)).map(([pair, list]) => lines({ a: pair.slice(0, 2), b: pair.slice(3), name: [pair.slice(0, 2), pair.slice(3)].map(countryName).sort().join(' – ') }, join(list)))))

// ---- the outer limits: what is no coast, with international waters on the other side (asked of the server's own rule) ----
const { countryAt, nearestCoast } = await import('../../server/src/geo/countries.ts')
const isLimit = ([ax, ay], [bx, by]) => {
  if (Math.abs(ax) > 179.99 && Math.abs(bx) > 179.99) return false // where the data is cut at the date line
  const [x, y] = [(ax + bx) / 2, (ay + by) / 2]
  if (nearestCoast(y, x, OFF_COAST_M)) return false
  const k = Math.max(0.05, Math.cos((y * Math.PI) / 180))
  const len = Math.hypot((bx - ax) * k, by - ay) || 1
  const [ox, oy] = [((by - ay) / len / k) * 0.003, (-((bx - ax) * k) / len) * 0.003] // ~300 m to either side
  if ((countryAt(y + oy, x + ox) === null) === (countryAt(y - oy, x - ox) === null)) return false
  return true
}
const length = (l) => l.slice(1).reduce((sum, p, i) => sum + Math.hypot((p[0] - l[i][0]) * Math.cos((p[1] * Math.PI) / 180), p[1] - l[i][1]), 0)
const limits = new Map()
for (const [code, line] of outer) {
  let part = []
  const flush = () => {
    if (part.length > 1) addTo(limits, code, part)
    part = []
  }
  for (let i = 1; i < line.length; i++) {
    if (!isLimit(line[i - 1], line[i])) flush()
    else part.push(...(part.length ? [line[i]] : [line[i - 1], line[i]]))
  }
  flush()
}
step('outer limits')
write('web/public/territorial-limits.json', geojson([...limits].sort(([a], [b]) => (a < b ? -1 : 1)).map(([country, list]) => lines({ country, name: `${countryName(country)} · territorial waters` }, join(list).filter((l) => length(l) > MIN_LIMIT)))))
