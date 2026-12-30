import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { around, type GridShape } from './atlas.ts'
import type { TidalConstants } from './constants.ts'
import type { Flow } from './grid.ts'
import { knownConstituent, waves } from './harmonics.ts'

/**
 * The tidal current along the German North Sea coast, from the Ems to Amrum, for any time: constants worked out from a year of BSH's model (900 m,
 * CC BY 4.0; `server/data/german-bight.gz`, built by `scripts/currents/german-bight.py`) for the days after Rijkswaterstaat's forecast. The tide
 * alone: in a windy December within 0.2 kn of the model itself. Compared on 2026-12-30 with the current meter at Eemshaven: 0.5 kn off and about 20
 * minutes late, Open-Meteo 1.4 to 1.7 kn and the wrong way half of the time. Only within 5 nm of the coast and its flats: further out Open-Meteo is as good
 * (compared with a shore radar). No meter or radar lies in the Jade, the Weser, the Elbe or between the islands. Never for navigation.
 */
export interface TideGrid extends GridShape {
  names: string[]
  wet: number
  /** mm/s: the mean, then each constituent by cosine and sine; within each u then v of every cell. */
  values: Int16Array
}

export function readTides(file: Uint8Array): TideGrid {
  const bytes = gunzipSync(file)
  const start = bytes.indexOf(10) + 1
  const { format, source: _, ...head } = JSON.parse(bytes.toString('utf8', 0, start)) as Omit<TideGrid, 'cells' | 'values'> & { format: string; source?: string }
  if (format !== 'TIDE1' || !head.names.every(knownConstituent)) throw new Error('german-bight.gz: unknown format')
  const cells = new Int32Array(head.nx * head.ny).fill(-1)
  let n = 0
  for (let k = 0; k < cells.length; k++) if (bytes[start + k]) cells[k] = n++
  const size = (2 * head.names.length + 1) * 2 * n
  const low = start + cells.length
  if (n !== head.wet || low + 2 * size !== bytes.length) throw new Error('german-bight.gz: damaged')
  const values = new Int16Array(size)
  for (let i = 0; i < size; i++) values[i] = bytes[low + i]! | (bytes[low + size + i]! << 8)
  return { ...head, cells, values }
}

let bundled: TideGrid | undefined
/** Read when first needed. */
export const germanBight = (): TideGrid => (bundled ??= readTides(readFileSync(new URL('../../data/german-bight.gz', import.meta.url))))

/** m/s at each time (ms); null: not covered. */
export function tideAt(g: TideGrid, lat: number, lon: number, times: number[]): Flow[] | null {
  const corners = around(g, lat, lon)
  if (!corners || corners === 'dry') return null
  const terms = 2 * g.names.length + 1
  const [east, north] = [new Float64Array(terms), new Float64Array(terms)]
  for (const { k, w } of corners) {
    for (let i = 0; i < terms; i++) {
      east[i]! += (w * g.values[2 * i * g.wet + k]!) / 1000
      north[i]! += (w * g.values[(2 * i + 1) * g.wet + k]!) / 1000
    }
  }
  return times.map((t) => {
    let [u, v] = [east[0]!, north[0]!]
    waves(g.names, t).forEach((wave, i) => {
      u += east[i + 1]! * wave
      v += north[i + 1]! * wave
    })
    return [u, v]
  })
}

/** The Dutch constants, and where they have no point near enough the German coast's. */
export function withGermanBight(constants: Pick<TidalConstants, 'at'>, grid: () => TideGrid = germanBight): Pick<TidalConstants, 'at'> {
  return {
    at: async (lat, lon, times, wait) => {
      const dutch = await constants.at(lat, lon, times, wait)
      return dutch === null || dutch === 'far' ? (tideAt(grid(), lat, lon, times) ?? dutch) : dutch
    },
  }
}
