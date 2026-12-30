import type { Pool } from '../db.ts'
import { VERSION } from '../version.ts'
import { shipRoutes, type ShipRoutes } from './ship-routes.ts'

/**
 * Ships' routes in the Baltic (owner, 2026-12-30): HELCOM's "IMO ships routeing guide", from the IMO's guide of 2008 with later additions. Free for
 * non-commercial use only, with the source named, so never in the repository or the image: the server fetches it (100 kB, all of it, never for a
 * place) once a planned route lies there, and keeps it. Nothing open covers the Belts, the Sound and the Kadetrinne (looked at that day: Finland's
 * licence excludes route planning, Germany's service is gone, Denmark's needs a key and has the Kattegat only). Not for navigation.
 */
export const HELCOM_URL = 'https://maps.helcom.fi/arcgis/rest/services/MADS/Shipping/MapServer/195/query?where=1%3D1&outFields=Name,ZoneType&outSR=4326&geometryPrecision=5&f=geojson'
const SOURCE = 'helcom'
/** West, south, east, north: from the Belts to the Bothnian Bay. */
const BALTIC = [9.4, 53.9, 30.3, 66] as const
const RENEW_MS = 180 * 86_400_000
const TIMEOUT_MS = 30_000
/** 165 areas in 2026: with far fewer something is wrong there. */
const LEAST = 100

const TYPES: Record<string, 'scheme' | 'shipping' | 'deep'> = {
  'traffic lane': 'scheme',
  'traffic separation zone': 'scheme',
  'roundabout separation zone': 'scheme',
  'two-way route': 'shipping',
  'recommended route': 'shipping',
  'deep-water route': 'deep',
}
/** Names as written there → as shown. */
const NAMES: Record<string, string> = {
  'approaching gulf of gdansk - east': 'Gulf of Gdańsk East',
  'approaching gulf of gdansk - west': 'Gulf of Gdańsk West',
  'between korsoer and sprogoe': 'Between Korsør and Sprogø',
  'off bornholmsgat': 'In Bornholmsgat',
  'off falsterbo': 'Off Falsterborev',
  'off rügen': 'North of Rügen',
  'in the sound': 'In the Sound',
  midsjobankarna: 'Midsjöbankarna',
  'noraa kvarken': 'Norra Kvarken',
  'off porkkala lighthouse': 'Off Porkkala',
  'off kalbadagrund lighthouse': 'Off Kalbådagrund',
  'off köpu peninsula (hiiumaa island)': 'Off Köpu',
  'off hankoniemi peninsula': 'Off Hankoniemi',
  'south hoburgs bank': 'South Hoburgs Bank',
}

function nameOf(raw: unknown): string | null {
  const name = String(raw ?? '')
    .trim()
    // "Off Falsterbo Part 2" is one of the lanes of that scheme
    .replace(/ part( \d+)?$/i, '')
  return name ? (NAMES[name.toLowerCase()] ?? name.slice(0, 80)) : null
}

/** A two-way, recommended or deep-water route's name as it follows "Shipping route" and "Deep-water route". */
const routeNameOf = (raw: unknown): string | null =>
  nameOf(raw)
    ?.replace(/^Recommended track /i, '')
    .replace(/^off gotland island$/i, 'off Gotland')
    .replace(/^(Off|Between|In|At|[A-Z][a-z-]+ of)\b/, (w) => w.toLowerCase()) ?? null

/** What HELCOM answered as areas; throws when that is not what it was. */
export function parseHelcom(body: unknown): ShipRoutes {
  const features = (body as { features?: unknown }).features
  if (!Array.isArray(features) || features.length < LEAST) throw new Error('HELCOM: not the ships\' routes expected')
  const routes: ShipRoutes = { edges: [], zones: [], areas: [], deep: [] }
  for (const f of features as { properties?: Record<string, unknown>; geometry?: { type?: string; coordinates?: unknown } }[]) {
    const type = TYPES[String(f.properties?.ZoneType ?? '').trim().toLowerCase()]
    if (!type) continue
    const polygons = f.geometry?.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates : []
    for (const rings of polygons as [number, number][][][]) {
      // one lane off Falsterbo has none there (2026)
      if (!rings.length) continue
      if (!rings.every((r) => r.length > 3 && r.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])))) throw new Error('HELCOM: an area without a shape')
      if (type === 'deep') routes.deep.push({ name: routeNameOf(f.properties?.Name), rings })
      else routes.areas.push({ type, name: (type === 'scheme' ? nameOf : routeNameOf)(f.properties?.Name), rings })
    }
  }
  if (!routes.areas.length) throw new Error('HELCOM: no lanes')
  return routes
}

async function fetchHelcom(): Promise<unknown> {
  const res = await fetch(HELCOM_URL, { headers: { 'User-Agent': `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)` }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HELCOM: ${res.status}`)
  return res.json()
}

export class BalticRoutes {
  readonly #pool: Pool
  readonly #fetch: () => Promise<unknown>

  constructor(pool: Pool, get = fetchHelcom) {
    this.#pool = pool
    this.#fetch = get
  }

  /** Fetches them when a planned route lies in the Baltic and they are missing or old; the routes there are looked at again when they changed. */
  async refresh(now = new Date()): Promise<void> {
    const { rows } = await this.#pool.query<{ due: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM planned_routes WHERE geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)::geography)
          AND NOT EXISTS (SELECT 1 FROM ship_routes WHERE source = $1 AND fetched_at > $2) AS due`,
      [SOURCE, new Date(now.getTime() - RENEW_MS), ...BALTIC],
    )
    if (!rows[0]!.due) return
    const data = JSON.stringify(parseHelcom(await this.#fetch()))
    await this.#pool.query(
      `WITH old AS (SELECT data FROM ship_routes WHERE source = $1),
            stored AS (INSERT INTO ship_routes (source, fetched_at, data) VALUES ($1, $2, $3::jsonb)
                       ON CONFLICT (source) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data)
       UPDATE planned_routes SET features_checked_at = NULL
        WHERE geom && ST_MakeEnvelope($4, $5, $6, $7, 4326)::geography AND NOT EXISTS (SELECT 1 FROM old WHERE data = $3::jsonb)`,
      [SOURCE, now, data, ...BALTIC],
    )
  }
}

/** The official ships' routes for a line: those in the image and, in the Baltic, those fetched. */
export async function officialRoutes(pool: Pool, line: number[][]): Promise<ShipRoutes> {
  const bundled = shipRoutes()
  const [west, south, east, north] = BALTIC
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [lon, lat] of line) [w, s, e, n] = [Math.min(w, lon!), Math.min(s, lat!), Math.max(e, lon!), Math.max(n, lat!)]
  if (w > east || e < west || s > north || n < south) return bundled
  const { rows } = await pool.query<{ data: ShipRoutes }>('SELECT data FROM ship_routes WHERE source = $1', [SOURCE])
  return rows[0] ? { ...bundled, areas: [...bundled.areas, ...rows[0].data.areas], deep: [...bundled.deep, ...rows[0].data.deep] } : bundled
}
