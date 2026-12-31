/**
 * Builds `server/data/seas.json.gz`, the names of seas, bays and straits said while a long passage is worked out (31 December
 * 2026): Natural Earth's 1:10m marine areas (public domain, https://www.naturalearthdata.com), in English, simplified to about
 * 1 km. Names to read, no statement about where a sea ends.
 *
 *   node scripts/countries/seas.mjs [path-or-url of ne_10m_geography_marine_polys.geojson]
 *
 * Output: `{ source, encoding, seas: [{ name, polygons: [[ring, …], …] }] }`, the smallest first: a bay before the sea it is part of.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { area, encode, ENCODING, round, simplify } from './geometry.mjs'

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_geography_marine_polys.geojson'
const TOLERANCE = 0.01
const MIN_AREA = 0.001

const out = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../server/data/seas.json.gz')
const from = process.argv[2] ?? SOURCE
const { features } = JSON.parse(from.startsWith('http') ? await (await fetch(from)).text() : fs.readFileSync(from, 'utf8'))
const seas = []
for (const { properties, geometry } of features) {
  const name = properties.name_en || properties.name
  if (!name) continue
  const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
    .filter((rings) => area(rings[0]) >= MIN_AREA)
    .map((rings) => rings.filter((r) => area(r) >= MIN_AREA).map((r) => simplify(r, TOLERANCE).map(([x, y]) => [round(x), round(y)])).filter((r) => r.length >= 4))
    .filter((rings) => rings.length)
  if (polygons.length) seas.push({ name, size: polygons.reduce((sum, [outline]) => sum + area(outline), 0), polygons: polygons.map((rings) => rings.map(encode)) })
}
seas.sort((a, b) => a.size - b.size)
const gz = zlib.gzipSync(JSON.stringify({ source: 'Natural Earth 1:10m marine areas, public domain', encoding: ENCODING, seas: seas.map(({ name, polygons }) => ({ name, polygons })) }), { level: 9 })
fs.writeFileSync(out, gz)
console.log(`${seas.length} seas, ${(gz.length / 1024).toFixed(0)} KB`)
