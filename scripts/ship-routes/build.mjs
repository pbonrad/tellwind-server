/**
 * Builds `server/data/ship-routes.json.gz` for `server/src/seamap/ship-routes.ts`: what the ships' lanes on the map really are
 * (owner, 2026-12-30). OpenStreetMap tags clearways and recommended routes as lanes of a separation scheme too.
 *
 *   node scripts/ship-routes/build.mjs
 *
 * Sources, all open data, none for navigation:
 * - Rijkswaterstaat, "Scheepvaart verkeersscheidingsstelsel Noordzee" (CC0, PDOK): the edges of lanes, clearways and recommended
 *   routes, and the separation zones with their scheme's name. Edited 2013 and 2016, no updates planned.
 * - UK Hydrographic Office, "Ships Routeing Measures" (Open Government Licence v3.0, renewed once a year): lanes and zones of the schemes, two-way and deep-water routes.
 * - Shom, "Dispositifs de séparation du trafic" (Licence Ouverte 2.0): lanes and zones of the schemes the British data does not have, two-way routes.
 *
 * A description or name it does not know stops the build: look at it and add it below, never guess.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const DUTCH = 'https://api.pdok.nl/rws/scheepvaart-verkeersscheidingsstelsel-noordzee/ogc/v1/collections/'
const BRITISH = 'https://datahub.admiralty.co.uk/server/rest/services/Hosted/Ships_Routeing_Measures/FeatureServer/2/query?where=1%3D1&outFields=*&outSR=4326&f=geojson'
const FRENCH = 'https://services.data.shom.fr/INSPIRE/wfs?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeNames=DST_BDD_WFS:'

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
/**
 * The clearways and recommended routes by a short English name (owner, 2026-12-30: named where we know it), shown after "Shipping route".
 * null: the schemes there have none yet either (SCHEMES).
 */
const CLEARWAYS = {
  'Aanbevolen route Nabij Breeveertien': 'near Breeveertien',
  'Vrije Scheepvaartzone en voorzorgsgebied Maas naar Rijnveld': 'Maas – Rijnveld',
  'Vrije Scheepvaartzone nabij De Ruyter': 'near De Ruyter',
  'Vrije Scheepvaartzone nabij IJmuiden': 'near IJmuiden',
  'Vrije Scheepvaartzone nabij Rijnveld': 'near Rijnveld',
  'Vrije Scheepvaartzone van Maas Noord VSS naar Voorzorgsgebied oversteek IJmuiden': 'Maas North – IJmuiden',
  'Vrije Scheepvaartzone van Maas Noord West VSS naar Rijnveld': 'Maas North-West – Rijnveld',
  'Vrije Scheepvaartzone van Nabij Texel naar Vrije Scheepvaartzone Nabij IJmuiden': 'Off Texel – IJmuiden',
  'Vrije Scheepvaartzone van nabij Texel VSS naar NHN': 'Off Texel – North Hinder North',
  'Vrije Scheepvaartzone van nabij Texel VSS naar Noord Hinder Noord': 'Off Texel – North Hinder North',
  'Vrije Scheepvaartzone van Noord Hinder Noord naar Rijnveld': 'North Hinder North – Rijnveld',
  'Vrije Scheepvaartzone van Voorzorgsgebied Friesland naar Vlieland Noord VSS': null,
}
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

/** The same for the British and French data, which name some by a whole sentence. undefined: not used. */
const SCHEMES_ABROAD = {
  "Off Land's End, Between Seven Stones and Longships": "Off Land's End",
  'AT WEST HINDER': 'At West Hinder',
  'In Liverpool Bay': 'Liverpool Bay',
  'In the Approaches to the River Humber': 'Humber',
  'In the North Channel': 'North Channel',
  'In the Strait of Dover and Adjacent Waters': 'Dover Strait',
  // zones between the three Sunk schemes, which have their own
  'In the Sunk area and in the Northern Approaches to the Thames Estuary': undefined,
  'In the approaches to Hook fo Holland and at North Hinder': 'North Hinder South',
  'In the approaches to Hook of Holland and at North Hinder': 'North Hinder South',
  'Off Botney Ground': 'Off Botney Ground',
  'Off Casquets': 'Off Casquets',
  'Off Neist Point in The Minches': 'Off Neist Point',
  'Off Skerries': 'Off Skerries',
  'Off Smalls': 'Off Smalls',
  'South of the Scilly Isles': 'South of Scilly',
  'West of the Scilly Isles': 'West of Scilly',
  'TSS Sunk East': 'Sunk East',
  'TSS Sunk North': 'Sunk North',
  'TSS Sunk South': 'Sunk South',
  // two-way routes; the French ones have only the name of all the measures there
  'Long Sand Head Two-way route': 'Long Sand Head',
  "Mesures d'organisation du trafic dans les Bouches de Bonifacio": null,
  "Dispositif de Séparation du Trafic au large de l'Ile d'Ouessant": 'Off Ushant',
  'Dispositif de séparation du trafic au large des Casquets': 'Off Casquets',
  'Dispositif de séparation du trafic du Canal de Corse': 'Corsica Channel',
  // one name for all from Dover to North Hinder: by where the middle lies
  'Dispositif de séparation du trafic Dans le Pas de Calais et les eaux adjacentes': ([lon, lat]) => (lon < 2 ? 'Dover Strait' : lat > 51.6 ? 'North Hinder South' : lat < 51.4 ? 'At West Hinder' : null),
}

/** The British deep-water routes, as shown after "Deep-water route". */
const DEEP_BRITISH = {
  'Deep Water route west of the Hebrides': 'west of the Hebrides',
  'Deep-water route from North Hinder to Indefatigable Bank': 'from North Hinder to Indefatigable Bank',
  'Deep-water route from North Hinder to Off Brown Ridge': 'from North Hinder to Off Brown Ridge',
  // the same water twice
  'In the Dover Straits': 'in the Dover Strait',
  'In the Strait of Dover and Adjacent Waters': 'in the Dover Strait',
}

/**
 * Dutch deep-water routes the British data does not have, each from the lines on its two sides; `from`: only north of there, where that data ends.
 * Not the approaches to the Scheldt (its two lines lie one behind the other, not opposite) nor the one to Europoort (one line only).
 */
const DEEP = [
  { name: 'Brown Ridge', sides: ['Diepwaterroute Brown Ridge westzijde 1', 'Diepwaterroute Brown Ridge oostzijde 1'] },
  { name: 'Botney Ground', sides: ['Diepwaterroute Botney Ground westzijde', 'Diepwaterroute Botney Ground oostzijde'], from: 53.3 },
  { name: 'Friesland', sides: ['Diepwaterroute Friesland noordzijde', 'Diepwaterroute Friesland zuidzijde'] },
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

const [lines, zoned, british, twoWay, ...french] = await Promise.all([read(`${DUTCH}begrenzing/items?f=json&limit=1000`), read(`${DUTCH}seperatiezones/items?f=json&limit=1000`), read(BRITISH), read(`${FRENCH}twrtpt`), read(`${FRENCH}tsslpt`), read(`${FRENCH}tsezne`)])

const active = lines.filter((f) => f.properties.status === 'Actief' && !ABROAD.includes(f.properties.systeem))
const edges = active.flatMap((f) => {
  const what = f.properties.omschrijving.trim()
  // the border between IJmuiden North and the clearway beside it is an edge of both
  if (what === 'Vrije Scheepvaartzone nabij IJmuiden' && f.properties.entiteit === 'begrenzing') return []
  const rule = EDGES.find(([is]) => is.test(what))
  if (!rule) throw new Error(`Unknown line: "${what}" (${f.properties.systeem}, ${f.properties.gebied})`)
  if (rule[1] === 'shipping' && !(what in CLEARWAYS)) throw new Error(`Unknown clearway: "${what}"`)
  return rule[1] ? f.geometry.coordinates.map((line) => ({ type: rule[1], name: CLEARWAYS[what] ?? null, line: round(line) })) : []
})

const zones = zoned.flatMap((f) => {
  const { entiteit_separatiezone: kind, naam_separatiezone: name } = f.properties
  // '-': no name; special areas and areas to be avoided are none
  if (kind !== 'Seperatiezone' || name.trim() === '-') return []
  if (!(name.trim() in SCHEMES)) throw new Error(`Unknown scheme: "${name.trim()}"`)
  return polygons(f.geometry).map((rings) => ({ name: SCHEMES[name.trim()], rings }))
})

const abroad = (features, name, type = 'scheme') =>
  features.flatMap((f) => {
    const what = f.properties[name].trim()
    if (!(what in SCHEMES_ABROAD)) throw new Error(`Unknown scheme: "${what}"`)
    const scheme = SCHEMES_ABROAD[what]
    const middle = (rings) => [0, 1].map((k) => (Math.min(...rings[0].map((p) => p[k])) + Math.max(...rings[0].map((p) => p[k]))) / 2)
    return scheme === undefined ? [] : polygons(f.geometry).map((rings) => ({ type, name: typeof scheme === 'function' ? scheme(middle(rings)) : scheme, rings }))
  })
const inside = ([x, y], rings) => rings.flatMap((r) => r.slice(1).map((b, i) => [r[i], b])).filter(([a, b]) => a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]).length % 2 === 1
/** Whether most of a polygon lies in others: of a grid of places in it, more than half do. */
const covered = ({ rings }, others) => {
  const [xs, ys] = [0, 1].map((k) => rings[0].map((p) => p[k]))
  const [west, south, east, north] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
  const places = Array.from({ length: 900 }, (_, i) => [west + ((i % 30) + 0.5) * ((east - west) / 30), south + (Math.floor(i / 30) + 0.5) * ((north - south) / 30)]).filter((p) => inside(p, rings))
  return places.filter((p) => others.some((o) => inside(p, o.rings))).length > places.length / 2
}
const known = abroad(british.filter((f) => /^Traffic Separation (Scheme Lanes|Zones)$/.test(f.properties.feature_ty)), 'inform')
const areas = [...known, ...abroad(french.flat(), 'nom').filter((a) => !covered(a, known)), ...abroad(british.filter((f) => f.properties.feature_ty === 'Two-way Routes'), 'inform', 'shipping'), ...abroad(twoWay, 'nom', 'shipping').map((a) => ({ ...a, name: null }))]
if (known.length < 80 || areas.length === known.length) throw new Error(`Only ${known.length} British and ${areas.length - known.length} French areas`)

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
  ...british.filter((f) => f.properties.feature_ty === 'Deep Water Route Part').flatMap((f) => {
    const what = f.properties.inform.trim()
    if (!(what in DEEP_BRITISH)) throw new Error(`Unknown deep-water route: "${what}"`)
    return polygons(f.geometry).map((rings) => ({ name: DEEP_BRITISH[what], rings }))
  }),
  ...DEEP.map(({ name, sides, from = -90 }) => {
    const [a, b] = sides.map((s) => side(s).filter(([, lat]) => lat >= from))
    if (a.length < 2 || b.length < 2) throw new Error(`${sides[0]}: too short`)
    // up one side and down the other
    const ring = [...a, ...(far(a.at(-1), b[0]) < far(a.at(-1), b.at(-1)) ? b : b.toReversed())]
    const closed = [...ring, ring[0]]
    if (tangled(closed)) throw new Error(`${sides[0]}: not the two sides of one route`)
    return { name, rings: [closed] }
  }),
]
if (deep.length < 10) throw new Error(`Only ${deep.length} deep-water routes`)

const out = path.resolve(import.meta.dirname, '../../server/data/ship-routes.json.gz')
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ edges, zones, areas, deep }), { level: 9 }))
console.log(`${out}: ${edges.length} edges, ${zones.length} zones, ${known.length} British and ${areas.length - known.length} French areas and two-way routes, ${deep.length} deep-water areas, ${Math.round(fs.statSync(out).size / 1024)} kB`)
