import type { WeatherService } from './provider.ts'

/**
 * Wind for the map overlay (release 0.13, owner's and crew's dashboards): a grid of points over the visible
 * map, hourly u/v for the next WIND_HOURS (a route's page asks up to WIND_MAX_HOURS, 0.21). The grid is snapped
 * to fixed spacings, so pans and other users reuse the same points; each point is fetched once per hour
 * (Open-Meteo's models change hourly) for WIND_MAX_HOURS and kept in memory.
 */
export const WIND_HOURS = 48
/**
 * As far as a route's forecast reaches (`SERIES_HOURS`), so the overlay can show a later departure (0.21). Every
 * point is fetched for this long: Open-Meteo counts a call by places and variables, not hours, so it costs the same.
 */
export const WIND_MAX_HOURS = 7 * 24
/** Grid spacings (°), finest first; never finer than the weather models (~2 km). */
export const WIND_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2] as const
/** Points per side at most. */
export const WIND_MAX_SIDE = 16
/**
 * Points per call to the service (Open-Meteo's MAX_LOCATIONS). Each chunk is kept as soon as it arrives,
 * so when the call budget stops a large grid part way, the calls already made are not lost: the next
 * request fetches only the rest (a full 16 × 16 grid is more than the wind's share of a minute).
 */
export const WIND_CHUNK = 50
const MAX_ENTRIES = 20_000
const HOUR = 3_600_000

export interface Bbox {
  west: number
  south: number
  east: number
  north: number
}

export interface WindGrid {
  lat0: number
  lon0: number
  step: number
  nx: number
  ny: number
}

export interface WindFieldDto extends WindGrid {
  times: string[]
  /** Per hour, the points row by row from (lat0, lon0) northwards and eastwards: m/s, null = no data. */
  u: Array<Array<number | null>>
  v: Array<Array<number | null>>
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

/**
 * The finest grid that covers `bbox` with at most WIND_MAX_SIDE points per side; a larger box is cut to
 * the coarsest grid's size around its centre. Undefined for a box that is not one.
 */
export function windGrid(b: Bbox): WindGrid | undefined {
  const south = Math.max(-85, b.south)
  const north = Math.min(85, b.north)
  const west = Math.max(-180, b.west)
  const east = Math.min(180, b.east)
  if (![south, north, west, east].every(Number.isFinite) || north <= south || east <= west) return undefined
  for (const step of WIND_STEPS) {
    // (54.3 / 0.05 is 1085.999…)
    const lat0 = Math.floor(south / step + 1e-9) * step
    const lon0 = Math.floor(west / step + 1e-9) * step
    const ny = Math.ceil((north - lat0) / step - 1e-9) + 1
    const nx = Math.ceil((east - lon0) / step - 1e-9) + 1
    if (nx <= WIND_MAX_SIDE && ny <= WIND_MAX_SIDE) return { lat0: round6(lat0), lon0: round6(lon0), step, nx, ny }
  }
  // too large: the coarsest grid's size around the centre
  const step = WIND_STEPS[WIND_STEPS.length - 1]!
  const lat0 = Math.floor(((south + north) / 2 - ((WIND_MAX_SIDE - 1) * step) / 2) / step) * step
  const lon0 = Math.floor(((west + east) / 2 - ((WIND_MAX_SIDE - 1) * step) / 2) / step) * step
  const clampedLat0 = Math.max(Math.floor(-85 / step) * step, Math.min(lat0, 85 - (WIND_MAX_SIDE - 1) * step))
  return { lat0: round6(clampedLat0), lon0: round6(lon0), step, nx: WIND_MAX_SIDE, ny: WIND_MAX_SIDE }
}

const tenth = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10)

export class WindFields {
  readonly #service: Pick<WeatherService, 'wind'>
  readonly #now: () => number
  /** By hour and point: the point's u/v from that hour on. */
  readonly #cache = new Map<string, { u: Array<number | null>; v: Array<number | null>; times: number[] }>()
  readonly #pending = new Map<string, Promise<void>>()

  constructor(service: Pick<WeatherService, 'wind'>, now: () => number = Date.now) {
    this.#service = service
    this.#now = now
  }

  /** `hours` from now (1 … WIND_MAX_HOURS). */
  async field(bbox: Bbox, hours = WIND_HOURS): Promise<WindFieldDto | undefined> {
    const grid = windGrid(bbox)
    if (!grid) return undefined
    const hour = Math.floor(this.#now() / HOUR) * HOUR
    const points: Array<{ lat: number; lon: number; key: string }> = []
    for (let y = 0; y < grid.ny; y++) {
      for (let x = 0; x < grid.nx; x++) {
        const lat = round6(grid.lat0 + y * grid.step)
        const lon = round6(grid.lon0 + x * grid.step)
        points.push({ lat, lon, key: `${hour} ${lat},${lon}` })
      }
    }
    const missing = points.filter((p) => !this.#cache.has(p.key) && !this.#pending.has(p.key))
    if (missing.length) {
      const fetching = (async () => {
        for (let s = 0; s < missing.length; s += WIND_CHUNK) {
          const chunk = missing.slice(s, s + WIND_CHUNK)
          const f = await this.#service.wind(chunk, WIND_MAX_HOURS)
          const times = f.times.map((t) => t.getTime())
          f.points.forEach((pt, i) => this.#cache.set(chunk[i]!.key, { u: pt.u, v: pt.v, times }))
          while (this.#cache.size > MAX_ENTRIES) this.#cache.delete(this.#cache.keys().next().value!)
        }
      })()
      for (const p of missing) this.#pending.set(p.key, fetching)
      void fetching.catch(() => {}).finally(() => missing.forEach((p) => this.#pending.delete(p.key)))
    }
    await Promise.all(new Set(points.map((p) => this.#pending.get(p.key)).filter((x) => x !== undefined)))
    const times = Array.from({ length: Math.min(Math.max(1, Math.floor(hours)), WIND_MAX_HOURS) }, (_, i) => hour + i * HOUR)
    const at = (series: 'u' | 'v') =>
      times.map((t) =>
        points.map((p) => {
          const c = this.#cache.get(p.key)
          const i = c ? c.times.indexOf(t) : -1
          return i >= 0 ? tenth(c![series][i]) : null
        }),
      )
    return { ...grid, times: times.map((t) => new Date(t).toISOString()), u: at('u'), v: at('v') }
  }
}
