/**
 * Builds `server/data/countries.json.gz`, the country map that border crossings along routes and tracks are worked out
 * from (release 0.23, owner's decision 2026-12-18): Natural Earth's 1:10m countries (public domain,
 * https://www.naturalearthdata.com), simplified to about 100 m, rounded to 4 decimals, delta-encoded and gzipped (1.6 MB).
 *
 *   node scripts/countries/build.mjs [path-or-url of ne_10m_admin_0_countries.geojson]
 *
 * Keeps one field per country: `ISO_A2_EH` (plain `ISO_A2` is -99 for France, Norway and a few others). Countries
 * without a two-letter code (-99: Northern Cyprus, Somaliland …) are left out: a point there counts as no country.
 * Output: `{ source, countries: [{ code, polygons: [[ring, …], …] }] }`, rings as [lon, lat] pairs.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { area, encode, ENCODING, round, simplify } from './geometry.mjs'

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson'
/** Douglas–Peucker tolerance in degrees (about 100 m north–south). */
const TOLERANCE = 0.001
/** Rings smaller than this (in square degrees, about 0.1 km² at 54° N) go: rocks and islets. */
const MIN_AREA = 0.00002

const here = path.dirname(new URL(import.meta.url).pathname)
const out = path.resolve(here, '../../server/data/countries.json.gz')
const from = process.argv[2] ?? SOURCE
const raw = from.startsWith('http') ? await (await fetch(from)).text() : fs.readFileSync(from, 'utf8')
const geo = JSON.parse(raw)


const countries = new Map()
for (const f of geo.features) {
  const code = f.properties.ISO_A2_EH
  if (!/^[A-Z]{2}$/.test(code ?? '')) continue
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
  const list = countries.get(code) ?? []
  for (const poly of polys) {
    const rings = []
    for (const [n, ring] of poly.entries()) {
      if (area(ring) < MIN_AREA) {
        if (n === 0) break // the outer ring: the whole polygon goes
        continue
      }
      const s = simplify(ring, TOLERANCE).map(([x, y]) => [round(x), round(y)])
      if (s.length >= 4) rings.push(s)
      else if (n === 0) break
    }
    if (rings.length) list.push(rings)
  }
  if (list.length) countries.set(code, list)
}

const result = {
  source: 'Natural Earth 1:10m admin 0 countries (public domain), simplified',
  encoding: ENCODING,
  countries: [...countries].map(([code, polygons]) => ({ code, polygons: polygons.map((rings) => rings.map(encode)) })),
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(result), { level: 9 }))
console.error(`${result.countries.length} countries, ${(fs.statSync(out).size / 1e6).toFixed(2)} MB → ${path.relative(process.cwd(), out)}`)
