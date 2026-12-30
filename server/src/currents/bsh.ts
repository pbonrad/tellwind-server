import { bunzip2 } from './bzip2.ts'
import type { CurrentSource } from './forecast.ts'
import { ftpFolder } from './ftp.ts'
import { readGrib1 } from './grib1.ts'
import { SQUARE, squareAt, type CurrentGrid, type SquareId } from './grid.ts'
import { joined } from './matroos.ts'

/**
 * The currents of the western Baltic, the Belts and the Kattegat's south from Germany's hydrographic office BSH ("surface currents for sailors", CC BY 4.0): tide, wind and
 * density, the mean of the uppermost 5 m, on a grid of 0.5 nm, 3 days ahead, a new forecast twice a day. A file for each area and day.
 * Compared on 2026-12-30 with 11 current meters over ten days: within 0.4 to 0.5 kn in the Belts, Open-Meteo's 0.4 to 0.8.
 * In the narrow Sound it is up to 0.9 kn off and too strong in places, so there is none of it there (owner, 2026-12-30).
 */
const FOLDER = 'ftp://ftp.bsh.de/Stroemungsvorhersagen/grib1/Ostsee/'
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Half a cell: a square may end this far outside the points. */
const EDGE = { lon: 0.007, lat: 0.0045 }

/** The small areas first: the whole western Baltic is 12 MB a day packed, they are 1 to 3. South of 54° its squares would take the Elbe from Rijkswaterstaat's model. */
const AREAS = [
  { name: 'blt', west: 9.507, south: 54.704, east: 11.299, north: 55.996 },
  { name: 'kbu', west: 9.84, south: 54.304, east: 11.326, north: 54.829 },
  { name: 'mbu', west: 10.757, south: 53.904, east: 12.521, north: 54.746 },
  { name: 'rgn', west: 12.507, south: 53.9, east: 14.493, north: 54.996 },
  { name: 'wb', west: 9.4, south: 54, east: 14.91, north: 56.446 },
].map((a) => {
  const [x, y] = [Math.ceil((a.west - EDGE.lon) / SQUARE.lon - 1e-9), Math.ceil((a.south - EDGE.lat) / SQUARE.lat - 1e-9)]
  return { name: a.name, whole: { x, y, nx: Math.floor((a.east + EDGE.lon) / SQUARE.lon + 1e-9) - x, ny: Math.floor((a.north + EDGE.lat) / SQUARE.lat + 1e-9) - y } }
})
const within = ({ x, y }: SquareId, w: { x: number; y: number; nx: number; ny: number }) => x >= w.x && x < w.x + w.nx && y >= w.y && y < w.y + w.ny
/** The Sound from Køge Bugt to Kullen, 12.4 to 13.2° E and 55.4 to 56.3° N. */
const SOUND = { x: 62, y: 554, nx: 4, ny: 9 }
/** Where no model at hand is good enough, Open-Meteo's neither: no current at all (service.ts; owner's decision 2026-12-30). */
export const inSound = (lat: number, lon: number): boolean => within(squareAt(lat, lon), SOUND)

export function bsh(folder: typeof ftpFolder = ftpFolder): CurrentSource {
  return {
    name: 'bsh',
    block: (s) => (within(s, SOUND) ? null : (AREAS.find((a) => within(s, a.whole))?.name ?? null)),
    load: (block, now, run) =>
      folder(
        FOLDER,
        async (files) => {
          const { whole } = AREAS.find((a) => a.name === block)!
          const days = newest(await files.names(), block, now)
          const newestRun = days.join()
          if (newestRun === run) return { grid: 'unchanged' as const, whole, run }
          const grids: CurrentGrid[] = []
          for (const name of days) grids.push(await readGrib1(await bunzip2(await files.get(name, 40_000_000), 80_000_000)))
          return { grid: joined(grids), whole, run: newestRun }
        },
        { timeoutMs: 240_000 },
      ),
  }
}

/** An area's files from today on, one for each day, from the latest forecast: `Current_<area>_<YYYYMMDDHH of the forecast>_<day of it>.grb.bz2`. */
export function newest(names: string[], area: string, now: number): string[] {
  const days = new Map<number, { run: string; name: string }>()
  for (const name of names) {
    const m = /^Current_([a-zA-Z]+)_(\d{4})(\d\d)(\d\d)(\d\d)_(\d\d)\.grb\.bz2$/.exec(name)
    if (!m || m[1] !== area) continue
    const [, , year, month, date, hour, ahead] = m as unknown as string[]
    const day = Date.UTC(+year!, +month! - 1, +date!) + +ahead! * DAY
    const run = `${year}${month}${date}${hour}`
    if (day + DAY > now && !(days.get(day)?.run! >= run)) days.set(day, { run, name })
  }
  const found = [...days].sort((a, b) => a[0] - b[0])
  // up to a gap; one that begins after tomorrow is of no use
  const whole = found.filter(([day], i) => day === found[0]![0] + i * DAY)
  if (!whole.length || whole[0]![0] > now + DAY) throw new Error('Currents: BSH has no forecast for these days')
  return whole.map(([, f]) => f.name)
}
