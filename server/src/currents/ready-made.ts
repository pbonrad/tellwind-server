import { strFromU8, unzipSync } from 'fflate'
import { download } from './fetch.ts'
import type { CurrentSource } from './forecast.ts'
import { readGrib } from './grib.ts'
import { SQUARE } from './grid.ts'
import { knownConstituent } from './harmonics.ts'

/**
 * Rijkswaterstaat's currents as the project signalk-router-data prepares them (github.com/marcelrv/signalk-router-data, CC BY 4.0) for the
 * Wadden Sea and the Zeeland delta: the forecast on a grid of 250 m, renewed four times a day, and the tidal constants at points along the channels.
 * Only its files are used, none of its code (GPL).
 */
const FILES = 'https://github.com/marcelrv/signalk-router-data'
export interface Region {
  name: string
  west: number
  south: number
  east: number
  north: number
}
export const REGIONS: Region[] = [
  { name: 'wadden', west: 4.55, south: 52.88, east: 7.35, north: 53.72 },
  { name: 'delta', west: 3, south: 51.2, east: 4.42, north: 52.05 },
]
const HOUR = 3_600_000

/** The forecast, for the squares that lie in a region as a whole. */
export function readyMade(ask: typeof fetch = fetch): CurrentSource {
  const EDGE = 0.005
  // the squares within a region
  const whole = (r: Region) => {
    const [x, y] = [Math.ceil((r.west - EDGE) / SQUARE.lon), Math.ceil((r.south - EDGE) / SQUARE.lat)]
    return { x, y, nx: Math.floor((r.east + EDGE) / SQUARE.lon) - x, ny: Math.floor((r.north + EDGE) / SQUARE.lat) - y }
  }
  return {
    name: 'ready-made',
    block: (s) => REGIONS.find((r) => {
      const w = whole(r)
      return s.x >= w.x && s.x < w.x + w.nx && s.y >= w.y && s.y < w.y + w.ny
    })?.name ?? null,
    async load(block, now) {
      const region = REGIONS.find((r) => r.name === block)!
      const grid = await readGrib(await download(ask, `${FILES}/releases/download/dcsm-currents-latest/dcsm_${block}_currents.grb2`, { most: 80_000_000, timeoutMs: 180_000 }))
      // no longer renewed: Rijkswaterstaat's own server then
      if (now - grid.from > 30 * HOUR) throw new Error('Currents: the ready-made forecast is old')
      return { grid, whole: whole(region) }
    },
  }
}

/** Constants of many points: for each its longitude, latitude and mean flow (m/s), then per constituent what cosine and sine count for, u and v. */
export interface Constants {
  names: string[]
  values: Float32Array
}
export const perPoint = (names: string[]): number => 4 + 4 * names.length

export async function loadConstants(region: string, ask: typeof fetch = fetch): Promise<Constants> {
  const url = `https://raw.githubusercontent.com/marcelrv/signalk-router-data/main/regions/europe/${region}_dcsm_hd.utcef`
  return readConstants(await download(ask, url, { most: 20_000_000, timeoutMs: 60_000 }))
}

/** Reads a UTCEF file (a zip with one JSON file); throws when it is another kind. */
export function readConstants(file: Uint8Array): Constants {
  const files = unzipSync(file, { filter: (f) => f.name.endsWith('.json') && f.originalSize < 150_000_000 })
  const json = JSON.parse(strFromU8(Object.values(files)[0] ?? new Uint8Array())) as { dataset?: { features?: UtcefPoint[] } }
  const points = (json.dataset?.features ?? []).filter((f) => f.geometry?.type === 'Point' && f.properties.prediction_method === 'harmonic_constituents_currents')
  const names = [...new Set(points.flatMap((f) => Object.keys(f.properties.harmonic_constituents)))]
  if (!points.length) throw new Error('Currents: no points in the file')
  // a missing one would make the current wrong, not only less exact
  const unknown = names.find((n) => !knownConstituent(n))
  if (unknown || points.some((f) => f.properties.data_unit_speed !== 'meters_per_second')) throw new Error(`Currents: the constants cannot be read (${unknown ?? 'unit'})`)
  const values = new Float32Array(points.length * perPoint(names))
  points.forEach((f, i) => {
    const { mean_offset: mean, harmonic_constituents: h } = f.properties
    const row = i * perPoint(names)
    values.set([f.geometry.coordinates[0]!, f.geometry.coordinates[1]!, mean?.u_residual ?? 0, mean?.v_residual ?? 0], row)
    names.forEach((name, k) => {
      const c = h[name]
      if (!c) return
      const [gu, gv] = [(c.u_phase_g * Math.PI) / 180, (c.v_phase_g * Math.PI) / 180]
      values.set([c.u_amplitude * Math.cos(gu), c.u_amplitude * Math.sin(gu), c.v_amplitude * Math.cos(gv), c.v_amplitude * Math.sin(gv)], row + 4 + 4 * k)
    })
  })
  if (!values.every(Number.isFinite)) throw new Error('Currents: the constants have gaps')
  return { names, values }
}

interface UtcefPoint {
  geometry: { type: string; coordinates: number[] }
  properties: {
    prediction_method: string
    data_unit_speed: string
    mean_offset?: { u_residual?: number; v_residual?: number }
    harmonic_constituents: Record<string, { u_amplitude: number; u_phase_g: number; v_amplitude: number; v_phase_g: number }>
  }
}
