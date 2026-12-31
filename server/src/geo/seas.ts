import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { decodeRing, inRing } from './countries.ts'

/** The English name of the sea, bay or strait a place lies in, to read, not to rely on: Natural Earth (public domain), `server/data/seas.json.gz`, built by `scripts/countries/seas.mjs`. */
let seas: { name: string; polygons: Float64Array[][] }[] | undefined

function load() {
  const file = new URL('../../data/seas.json.gz', import.meta.url)
  const data = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as { seas: { name: string; polygons: number[][][] }[] }
  return data.seas.map(({ name, polygons }) => ({ name, polygons: polygons.map((rings) => rings.map(decodeRing)) }))
}

/** A bay without a name of its own on this map, as Kiel's: the nearest one this near (m). */
const NEAR_M = 60 * 1852

/** null: on land, inland, or too close to a coast for this map. */
export function seaAt([lon, lat]: [number, number]): string | null {
  seas ??= load()
  // the smallest first
  return seas.find((s) => s.polygons.some(([outline, ...holes]) => inRing(outline!, lon, lat) && !holes.some((h) => inRing(h, lon, lat))))?.name ?? null
}

/** The nearest named sea, for places in none; null: none near. */
export function seaNear([lon, lat]: [number, number]): string | null {
  seas ??= load()
  const k = Math.cos((lat * Math.PI) / 180)
  let [name, least]: [string | null, number] = [null, NEAR_M / 111_320]
  for (const s of seas) {
    for (const [outline] of s.polygons) {
      for (let i = 0; i < outline!.length; i += 2) {
        const off = Math.hypot((outline![i]! - lon) * k, outline![i + 1]! - lat)
        if (off < least) [name, least] = [s.name, off]
      }
    }
  }
  return name
}
