import { mercatorLat, mercatorLon } from '../geo/tiles.ts'
import { TILE_PIXELS as N } from '../seascape/tiles.ts'
import { Cog, type Fetch } from './cog.ts'
import { LOOKS, NONE, type SoundingSource } from './soundings.ts'

/**
 * Rijkswaterstaat's soundings of the Dutch channels, rivers and lakes ("bodemhoogte 1 m", CC0): the last ones of each square
 * metre, in m above NAP, a file for each region, renewed every week. Their "Vaklodingen" that Seascape has are years old
 * in the channels of the Wadden Sea. Read here from the copies with cells of 8 m.
 */
export const SOUNDINGS_URL = 'https://downloads.rijkswaterstaatdata.nl/bodemhoogte_1mtr'
/** Those in NAP; the same sea areas in LAT are left out. */
const REGIONS = ['MN_noord', 'MN_zuid', 'NN_lemmer_delfzijl', 'NN_waddenzee', 'ON_noord', 'ON_oost', 'ON_zuid', 'WNN_n', 'WNZ_noord', 'WNZ_zuid', 'ZD_noord', 'ZD_noordzee_midden', 'ZD_noordzee_noord', 'ZD_noordzee_zuid', 'ZD_zuid', 'ZN_midden', 'ZN_west', 'ZN_zuid_oost']
/** West, south, east, north. */
const BOX = [2.5, 50.6, 7.3, 55.8] as const
const CELL_M = 8
/** The files are looked for again after so long. */
const KNOWN_MS = 86_400_000

// Schreutelkamp and Strang van Hees: within a metre on land, enough for cells of 8 m
const X = [[0, 1, 190_094.945], [1, 1, -11_832.228], [2, 1, -114.221], [0, 3, -32.391], [1, 0, -0.705], [3, 1, -2.34], [1, 3, -0.608], [0, 2, -0.008], [2, 3, 0.148]] as const
const Y = [[1, 0, 309_056.544], [0, 2, 3638.893], [2, 0, 73.077], [1, 2, -157.984], [3, 0, 59.788], [0, 1, 0.433], [2, 2, -6.439], [1, 1, -0.032], [0, 4, 0.092], [1, 4, -0.054]] as const

/** The Dutch national grid (m). */
export function rdOf(lon: number, lat: number): { x: number; y: number } {
  const [p, q] = [0.36 * (lat - 52.1551744), 0.36 * (lon - 5.38720621)]
  const sum = (terms: readonly (readonly [number, number, number])[]) => terms.reduce((s, [i, j, c]) => s + c * p ** i * q ** j, 0)
  return { x: 155_000 + sum(X), y: 463_000 + sum(Y) }
}

export function netherlandsSoundings(url = SOUNDINGS_URL, get?: Fetch): SoundingSource {
  let regions: { files: Promise<Cog[]>; until: number } | null = null
  const files = () => {
    if (!regions || regions.until < Date.now()) {
      const opened = Promise.all(REGIONS.map((r) => Cog.open(`${url}/${r}_NAP.tif`, CELL_M, get))).then((all) => all.filter((f) => f !== null))
      const known = { files: opened, until: Date.now() + KNOWN_MS }
      regions = known
      opened.catch(() => regions === known && (regions = null))
    }
    return regions.files
  }
  return {
    covers: (z, x, y) => {
      const n = 2 ** z
      return mercatorLon(x + 1, n) > BOX[0] && mercatorLon(x, n) < BOX[2] && mercatorLat(y, n) > BOX[1] && mercatorLat(y + 1, n) < BOX[3]
    },
    tile: async (z, x, y) => {
      const n = 2 ** z * N
      /** Places in the tile on the national grid, every 32 pixels; between them as on a plane (off by less than a centimetre). */
      const STEP = 32
      const side = N / STEP + 1
      const nodes = Array.from({ length: side * side }, (_, k) => rdOf(mercatorLon(x * N + (k % side) * STEP, n), mercatorLat(y * N + Math.floor(k / side) * STEP, n)))
      const [west, east] = [Math.min(...nodes.map((p) => p.x)), Math.max(...nodes.map((p) => p.x))]
      const [south, north] = [Math.min(...nodes.map((p) => p.y)), Math.max(...nodes.map((p) => p.y))]
      let looks: ((x: number, y: number) => number | null)[]
      try {
        looks = (await Promise.all((await files()).map((f) => f.within(west, south, east, north)))).filter((f) => f !== null)
      } catch (err) {
        // a file may have been renewed meanwhile: its contents are looked up again next time
        regions = null
        throw err
      }
      if (!looks.length) return null
      const out = new Int16Array(N * N * LOOKS * LOOKS).fill(NONE)
      let any = false
      for (let py = 0; py < N; py++) {
        for (let px = 0; px < N; px++) {
          const node = nodes[Math.floor(py / STEP) * side + Math.floor(px / STEP)]!
          const [right, down] = [nodes[Math.floor(py / STEP) * side + Math.floor(px / STEP) + 1]!, nodes[(Math.floor(py / STEP) + 1) * side + Math.floor(px / STEP)]!]
          for (let k = 0; k < LOOKS * LOOKS; k++) {
            const [u, v] = [((px % STEP) + ((k % LOOKS) + 0.5) / LOOKS) / STEP, ((py % STEP) + (Math.floor(k / LOOKS) + 0.5) / LOOKS) / STEP]
            const [rx, ry] = [node.x + (right.x - node.x) * u + (down.x - node.x) * v, node.y + (right.y - node.y) * u + (down.y - node.y) * v]
            let highest = -Infinity
            for (const look of looks) highest = Math.max(highest, look(rx, ry) ?? -Infinity)
            if (highest === -Infinity) continue
            out[(py * LOOKS + Math.floor(k / LOOKS)) * N * LOOKS + px * LOOKS + (k % LOOKS)] = Math.max(-3000, Math.min(30_000, Math.floor(-highest * 100)))
            any = true
          }
        }
      }
      return any ? out : null
    },
  }
}
