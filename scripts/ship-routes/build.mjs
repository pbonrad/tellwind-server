/**
 * Builds `server/data/ship-routes.json.gz` for `server/src/seamap/ship-routes.ts`: what the ships' lanes on the map really are
 * (owner, 2026-12-30). OpenStreetMap tags clearways and recommended routes as lanes of a separation scheme too.
 *
 *   node scripts/ship-routes/build.mjs
 *
 * Sources, both open data, neither for navigation:
 * - Rijkswaterstaat, "Scheepvaart verkeersscheidingsstelsel Noordzee" (CC0, PDOK): the edges of lanes, clearways and recommended
 *   routes, and the separation zones with their scheme's name. Edited 2013 and 2016, no updates planned.
 * - UK Hydrographic Office, "Ships Routeing Measures" (Open Government Licence v3.0, renewed once a year): deep-water routes.
 *
 * A description or name it does not know stops the build: look at it and add it below, never guess.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const DUTCH = 'https://api.pdok.nl/rws/scheepvaart-verkeersscheidingsstelsel-noordzee/ogc/v1/collections/'
const BRITISH = 'https://datahub.admiralty.co.uk/server/rest/services/Hosted/Ships_Routeing_Measures/FeatureServer/2/query?where=1%3D1&outFields=*&outSR=4326&f=geojson'

/** The first that fits a description says what the edge belongs to; null: of no use here. */
const EDGES = [
  [/^(Vrije Scheepvaartzone|Aanbevolen route)/, 'shipping'],
  // edges between two things, junctions, precautionary areas and zones for coastal traffic: no lane's
  [/^(Scheidingslijn|Verbinding|Junction|Precautionary area|Inshore Traffic)/i, null],
  // deep-water routes are areas (below); the dredged channels and their turning basins, axes and shoulders are none
  [/iepwaterroute|^Deep-water route|^DW route|[Gg]eul|^Draaicirkel|^As van/, null],
  [/VSS$|^TSS |separatie|^Begrenzing (oostgaande|westgaande|route|Noord Hinder|Sandettie|Brown Rigde)|^Geleiding route/, 'scheme'],
  // the Belgian routes past Schouwenbank and Westpit
  [/^(Schouwenbank|Westpit|In the vicinity of Thornton)/, null],
]
const ABROAD = ['Engeland', 'Belgie', 'Duitsland', 'Frankrijk', 'Noorwegen']

/** The schemes' names on English charts. null: a scheme, but its name differs between the sources and has to be looked up on a chart first. */
const SCHEMES = {
  'IJmuiden Noord VSS': 'IJmuiden North',
  'IJmuiden West Binnen VSS': 'IJmuiden West Inner',
  'IJmuiden West Buiten VSS': 'IJmuiden West Outer',
  'Maas Noord VSS': 'Maas North',
  'Maas Noord West VSS': 'Maas North-West',
  'Maas West Binnen VSS': 'Maas West Inner',
  'Maas West Buiten VSS': 'Maas West Outer',
  'Noord Hinder Noord VSS': 'North Hinder North',
  'Off North Hinder': 'Off North Hinder',
  'Nabij Botney Gronden VSS': 'Off Botney Ground',
  'Nabij Bruine Bank VSS': 'Off Brown Ridge',
  'Nabij Texel VSS': 'Off Texel',
  'Nabij Vlieland VSS': null,
  'Vlieland Noord VSS': null,
  'Terschelling - Duitse Bocht VSS': 'Terschelling-German Bight',
  'VSS North Friesland': null,
  'West Friesland VSS': null,
  'Oost Friesland VSS': null,
}

/**
 * Dutch deep-water routes the British data does not have, each from the lines on its two sides; `from`: only north of there, where that data ends.
 * Not the approaches to the Scheldt (its two lines lie one behind the other, not opposite) nor the one to Europoort (one line only).
 */
const DEEP = [
  { sides: ['Diepwaterroute Brown Ridge westzijde 1', 'Diepwaterroute Brown Ridge oostzijde 1'] },
  { sides: ['Diepwaterroute Botney Ground westzijde', 'Diepwaterroute Botney Ground oostzijde'], from: 53.3 },
  { sides: ['Diepwaterroute Friesland noordzijde', 'Diepwaterroute Friesland zuidzijde'] },
]

async function read(url) {
  const features = []
  for (let next = url; next; ) {
    const res = await fetch(next, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`${next}: ${res.status}`)
    const page = await res.json()
    if (!page.features || page.exceededTransferLimit) throw new Error(`${next}: not all of it`)
    features.push(...page.features)
    next = page.links?.find((l) => l.rel === 'next')?.href
  }
  if (!features.length) throw new Error(`${url}: empty`)
  return features
}
const round = (line) => line.map(([lon, lat]) => [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5])
const polygons = ({ type, coordinates }) => (type === 'Polygon' ? [coordinates] : coordinates).map((rings) => rings.map(round))

const [lines, zoned, british] = await Promise.all([read(`${DUTCH}begrenzing/items?f=json&limit=1000`), read(`${DUTCH}seperatiezones/items?f=json&limit=1000`), read(BRITISH)])

const active = lines.filter((f) => f.properties.status === 'Actief' && !ABROAD.includes(f.properties.systeem))
const edges = active.flatMap((f) => {
  const what = f.properties.omschrijving.trim()
  // the border between IJmuiden North and the clearway beside it is an edge of both
  if (what === 'Vrije Scheepvaartzone nabij IJmuiden' && f.properties.entiteit === 'begrenzing') return []
  const rule = EDGES.find(([is]) => is.test(what))
  if (!rule) throw new Error(`Unknown line: "${what}" (${f.properties.systeem}, ${f.properties.gebied})`)
  return rule[1] ? f.geometry.coordinates.map((line) => ({ type: rule[1], line: round(line) })) : []
})

const zones = zoned.flatMap((f) => {
  const { entiteit_separatiezone: kind, naam_separatiezone: name } = f.properties
  // '-': no name; special areas and areas to be avoided are none
  if (kind !== 'Seperatiezone' || name.trim() === '-') return []
  if (!(name.trim() in SCHEMES)) throw new Error(`Unknown scheme: "${name.trim()}"`)
  return polygons(f.geometry).map((rings) => ({ name: SCHEMES[name.trim()], rings }))
})

const side = (what) => {
  const found = active.filter((f) => f.properties.omschrijving.trim() === what)
  if (found.length !== 1 || found[0].geometry.coordinates.length !== 1) throw new Error(`"${what}": ${found.length} lines`)
  return round(found[0].geometry.coordinates[0])
}
const left = (a, b, p) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
const cross = ([a, b], [c, d]) => left(a, b, c) * left(a, b, d) < 0 && left(c, d, a) * left(c, d, b) < 0
/** Whether a ring crosses itself: then its two sides were none. */
const tangled = (ring) => ring.slice(1).some((b, i) => ring.slice(1).some((d, j) => j > i + 1 && cross([ring[i], b], [ring[j], d])))
const far = (a, b) => Math.hypot((a[0] - b[0]) * 0.6, a[1] - b[1])
const deep = [
  ...british.filter((f) => f.properties.feature_ty === 'Deep Water Route Part').flatMap((f) => polygons(f.geometry)),
  ...DEEP.map(({ sides, from = -90 }) => {
    const [a, b] = sides.map((s) => side(s).filter(([, lat]) => lat >= from))
    if (a.length < 2 || b.length < 2) throw new Error(`${sides[0]}: too short`)
    // up one side and down the other
    const ring = [...a, ...(far(a.at(-1), b[0]) < far(a.at(-1), b.at(-1)) ? b : b.toReversed())]
    const closed = [...ring, ring[0]]
    if (tangled(closed)) throw new Error(`${sides[0]}: not the two sides of one route`)
    return [closed]
  }),
]
if (deep.length < 10) throw new Error(`Only ${deep.length} deep-water routes`)

const out = path.resolve(import.meta.dirname, '../../server/data/ship-routes.json.gz')
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ edges, zones, deep }), { level: 9 }))
console.log(`${out}: ${edges.length} edges, ${zones.length} zones, ${deep.length} deep-water areas, ${Math.round(fs.statSync(out).size / 1024)} kB`)
