import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import { FINE_ZOOM, OVERVIEW_ZOOM } from './tiles.ts'
import { areaOf, inside, type Area } from '../seamap/land.ts'

/**
 * From a survey's reference level to the lowest tide. Seascape's depths keep each survey's own level: mean sea level
 * or a national one (NAP in the Netherlands), where the water can be metres lower than the number says, or the
 * lowest astronomical tide (LAT), which needs nothing. How far LAT lies below mean sea level comes from the grid
 * `server/data/msl-lat.gz` (signalk-router-data, commit 10604f7, SHA-256 872f0cb5…; CC BY 4.0, attribution in its
 * header and in NOTICE): official grids of France, Denmark and the Netherlands, else a global tide model.
 *
 * Checked on 2026-12-24 against published chart datums: the official grids are within 0.2 m nearly everywhere, the
 * model reads up to 0.6 m too little in Britain. Hence the additions and uncertainties below.
 */

/**
 * Surveys that already refer to the lowest tide. Every other one, also one not known here, is corrected.
 * Compared on 2026-12-25 with EMODnet's own answers (rest.emodnet-bathymetry.eu, lowest astronomical tide): of 160 places
 * Litto3D covers in Brittany 150 agree with them and none is off by the tide (owner: false "tight" off Saint-Malo, where
 * 6.6 m were taken off twice), while the English surveys and the Vaklodingen are off by it, so they are corrected.
 */
const LOW_WATER_SURVEYS = new Set(['emodnet', 'dgm_w', 'infomar_10m', 'infomar_25m', 'litto3d_bretagne'])

/** Below this the sea has almost no tide (m). */
export const TIDELESS_M = 0.2

export interface Correction {
  /** To be taken off the surveyed depth (cm). */
  cm: number
  /** How far that may be wrong (cm): only widens "tight". */
  uncertainty: number
}

export const NO_CORRECTION: Correction = { cm: 0, uncertainty: 0 }
/**
 * Lakes and tideless seas: their level varies too. The IJsselmeer is kept between NAP −0.10 and −0.30 m in summer
 * and at about −0.25 m on average in winter (Rijkswaterstaat's level decision of 2018).
 */
export const TIDELESS: Correction = { cm: 30, uncertainty: 10 }
/** Whether a stored depth was corrected as a lake's or a tideless sea's: its uncertainty tells. */
export const isTideless = (uncertainty: number): boolean => uncertainty === TIDELESS.uncertainty

interface Grid {
  name: string
  lon0: number
  lat0: number
  di: number
  dj: number
  ni: number
  nj: number
  scale: number
  nodata: number
  offset: number
}

let loaded: { bytes: Buffer; view: DataView; grids: Grid[] } | undefined

/** The file: a line "MSLLAT2", a line of JSON describing the grids, then their values (uint16, little endian). */
function grids() {
  if (loaded) return loaded
  const bytes = gunzipSync(readFileSync(new URL('../../data/msl-lat.gz', import.meta.url)))
  const first = bytes.indexOf(10)
  const second = bytes.indexOf(10, first + 1)
  if (bytes.toString('latin1', 0, first) !== 'MSLLAT2') throw new Error('msl-lat.gz: unknown format')
  const header = JSON.parse(bytes.toString('utf8', first + 1, second)) as { grids: Omit<Grid, 'offset'>[] }
  let offset = second + 1
  const list = header.grids.map((g) => {
    const at = offset
    offset += 2 * g.ni * g.nj
    return { ...g, offset: at }
  })
  if (offset > bytes.length) throw new Error('msl-lat.gz: too short')
  loaded = { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), grids: list }
  return loaded
}

export interface LowWater {
  /** How far the lowest tide lies below mean sea level (m). */
  value: number
  /** From a country's official grid, not the tide model. */
  official: boolean
}

/**
 * The lowest tide at a position, from the first grid with a value near it: between the four values around it, those
 * without one left out; beside the coast the nearest one within two cells. Null: no value (inland, or a gap).
 */
export function lowWaterAt(lat: number, lon: number): LowWater | null {
  const { view, grids: list } = grids()
  for (const g of list) {
    const world = g.ni * g.di > 359.9
    const east = world ? (((lon - g.lon0) % 360) + 360) % 360 : lon - g.lon0
    const x = east / g.di
    const y = (lat - g.lat0) / g.dj
    const i = Math.floor(x)
    const j = Math.floor(y)
    const at = (p: number, q: number): number | null => {
      const c = world ? ((p % g.ni) + g.ni) % g.ni : p
      if (c < 0 || q < 0 || c >= g.ni || q >= g.nj) return null
      const v = view.getUint16(g.offset + 2 * (q * g.ni + c), true)
      return v === g.nodata ? null : v * g.scale
    }
    const official = g.name !== 'eot20' && g.name !== 'ram'
    let sum = 0
    let weights = 0
    for (const p of [0, 1]) {
      for (const q of [0, 1]) {
        const v = at(i + p, j + q)
        if (v === null) continue
        const w = (p ? x - i : 1 - x + i) * (q ? y - j : 1 - y + j)
        sum += v * w
        weights += w
      }
    }
    if (weights > 1e-9) return { value: sum / weights, official }
    let nearest: number | null = null
    let off = Infinity
    for (let p = -2; p < 4; p++) {
      for (let q = -2; q < 4; q++) {
        const v = at(i + p, j + q)
        const d = (i + p - x) ** 2 + (j + q - y) ** 2
        if (v !== null && d < off) {
          off = d
          nearest = v
        }
      }
    }
    if (nearest !== null) return { value: nearest, official }
  }
  return null
}

/** The correction of a survey that does not refer to the lowest tide; null: not known, so the depth isn't either. */
export function correctionFor(low: LowWater | null, inLake: boolean): Correction | null {
  if (inLake) return TIDELESS
  if (!low) return null
  if (low.value < TIDELESS_M) return TIDELESS
  if (low.official) return { cm: Math.max(TIDELESS.cm, Math.round(low.value * 100)), uncertainty: 20 }
  // the tide model reads too little by 0.3 m as a rule, and more where the tide is larger
  return { cm: Math.round(low.value * 100) + 30, uncertainty: Math.round(low.value * 20) }
}

interface Surveyed {
  lowWater: boolean
  cell: number
  fine: boolean
  extent: number
  area: Area
}

/**
 * An ordinary high water as a share of how far the lowest tide lies below mean sea level: it stands that much above it. Compared on
 * 2026-12-27 with 64 gauges from Portugal to Denmark: the average high water of a month is 0.65 of it in the middle, less than 0.47 at
 * 5 of them only (small tides in Denmark and Ireland, Bournemouth); neaps are lower, so half of it rather promises too little.
 */
const ORDINARY_HIGH = 0.5

/** How much higher (cm) the water stands at an ordinary high water than a depth at the lowest tide says; 0 where there is no tide or it is not known. */
export function highWaterRise(lat: number, lon: number, uncertainty: number): number {
  if (isTideless(uncertainty)) return 0
  const low = lowWaterAt(lat, lon)
  if (!low || low.value < TIDELESS_M) return 0
  // what a depth lost for a lowest tide read too high is no less water (planned/water.ts); a survey from the lowest tide lost nothing
  const margin = uncertainty > 0 ? correctionFor(low, false)!.cm - low.value * 100 : 0
  return Math.round(low.value * (1 + ORDINARY_HIGH) * 100 + margin)
}

/** What is known about the depths at a position. */
export interface Survey {
  /** They already refer to the lowest tide. */
  lowWater: boolean
  /** How far apart its depths lie (m); 0: closer than a depth tile's pixels. */
  cell: number
  /** Detailed enough for a second look at `FINE_ZOOM`. */
  fine?: true
}

/** Official soundings (soundings/): close together, at the national level. */
export const SOUNDED: Survey = { lowWater: false, cell: 0 }
/** The world's ocean map (GEBCO), where there is no survey. */
const OCEAN: Survey = { lowWater: false, cell: 450 }
/** A survey's cell from the finest zoom Seascape makes of it: 10 for EMODnet (115 m) and the Danish and Norwegian 50 m models. */
const cellOf = (maxZoom: number) => (maxZoom >= 11 ? 0 : maxZoom === 10 ? 115 : 450)

/**
 * The survey at a position, from Seascape's coverage tiles. Surveys overlap, and the tiles do not say which one a depth
 * comes from: one that has to be corrected to the lowest tide decides (rather too shallow than too deep), and the
 * finest one for the cell. Outside all surveys and in a tile that cannot be read: the ocean map.
 */
export class Surveys {
  readonly #tiles = new Map<string, Surveyed[]>()

  constructor(tiles: Tile[]) {
    for (const t of tiles) if (t.data) this.#tiles.set(`${t.x}/${t.y}`, areasOf(t.data))
  }

  at(lat: number, lon: number): Survey {
    const n = 2 ** OVERVIEW_ZOOM
    const x = mercatorX(lon, n)
    const y = mercatorY(lat, n)
    const areas = this.#tiles.get(`${Math.floor(x)}/${Math.floor(y)}`) ?? []
    const here = areas.filter((a) => inside(a.area, (x - Math.floor(x)) * a.extent, (y - Math.floor(y)) * a.extent))
    if (!here.length) return OCEAN
    return { lowWater: here.every((a) => a.lowWater), cell: Math.min(...here.map((a) => a.cell)), ...(here.some((a) => a.fine) && { fine: true as const }) }
  }
}

function areasOf(data: Uint8Array): Surveyed[] {
  try {
    const layer = new VectorTile(new PbfReader(data)).layers.coverage
    return Array.from({ length: layer?.length ?? 0 }, (_, i) => {
      const f = layer!.feature(i)
      return { lowWater: LOW_WATER_SURVEYS.has(String(f.properties.source_id)), cell: cellOf(Number(f.properties.source_maxzoom)), fine: Number(f.properties.source_maxzoom) >= FINE_ZOOM, extent: f.extent, area: areaOf(f) }
    })
  } catch {
    return []
  }
}
