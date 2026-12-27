import { download } from './fetch.ts'
import { NONE, SQUARE, type CurrentGrid, type SquareId } from './grid.ts'
import type { CurrentSource } from './forecast.ts'

/**
 * Rijkswaterstaat's forecast of the currents, from its open server (noos.matroos.rws.nl): the DCSM-FM model with tide and wind,
 * 48 hours ahead, worked out anew every 3 hours, with the 12 hours before, here on a grid of about 270 m. Asked for by blocks of 1° by 0.5°, 12 hours at a time
 * (24 were refused). It answers slowly, 5 to 25 seconds a request.
 */
const URL_ = 'https://noos.matroos.rws.nl/direct'
const MODEL = 'dcsm7_harmonie_bf_f2w_zuno'
/** Where the model has water; checked at Dover, the Solent and Cuxhaven, and nothing at Brest and Kiel. */
const AREA = { west: -2.5, south: 48.5, east: 9.4, north: 57.5 }
const BLOCK = { lon: 1, lat: 0.5 }
const POINTS = { x: 251, y: 201 }
const HOUR = 3_600_000
const PIECE = 12
const REACH = 48
/** Hours before the newest forecast, from those before it: a tide that began then has its strongest current there. */
const BEFORE = 12

const minute = (t: number) => new Date(t).toISOString().replace(/\D/g, '').slice(0, 12)
const blockOf = (s: SquareId) => [Math.floor(s.x / Math.round(BLOCK.lon / SQUARE.lon)), Math.floor(s.y / Math.round(BLOCK.lat / SQUARE.lat))] as const

export function rijkswaterstaat(ask: typeof fetch = fetch): CurrentSource {
  return {
    name: 'rijkswaterstaat',
    block: (s) => {
      const [x, y] = blockOf(s)
      const [lon, lat] = [x * BLOCK.lon, y * BLOCK.lat]
      return lon >= AREA.west - BLOCK.lon && lon <= AREA.east && lat >= AREA.south && lat < AREA.north ? `${x}/${y}` : null
    },
    async load(block, now) {
      const [x, y] = block.split('/').map(Number) as [number, number]
      const [west, south] = [x * BLOCK.lon, y * BLOCK.lat]
      // the newest forecast that has begun is at most a few hours old
      const latest = (await download(ask, `${URL_}/get_anal_times.php?database=maps2d&source=${MODEL}&tstart=${minute(now - 24 * HOUR)}&tstop=${minute(now)}`, { most: 100_000, timeoutMs: 30_000 }))
        .toString('latin1')
        .match(/^\d{12}$/gm)
        ?.at(-1)
      if (!latest) throw new Error('Currents: no forecast at Rijkswaterstaat')
      const run = Date.UTC(+latest.slice(0, 4), +latest.slice(4, 6) - 1, +latest.slice(6, 8), +latest.slice(8, 10))
      const whole = { x: x * 5, y: y * 5, nx: 5, ny: 5 }
      const pieces: CurrentGrid[] = []
      // one after the other: it is a small service
      for (let h = -BEFORE; h < REACH; h += PIECE) {
        const query = new URLSearchParams({
          source: MODEL, ...(h < 0 ? {} : { anal: latest }), field: 'velu,velv', coords: 'WGS84', format: 'nc', dtmin: '60',
          xmin: String(west), xmax: String(west + BLOCK.lon), ymin: String(south), ymax: String(south + BLOCK.lat),
          xn: String(POINTS.x), yn: String(POINTS.y), from: minute(run + h * HOUR), to: minute(run + (h + PIECE) * HOUR),
        })
        const file = await download(ask, `${URL_}/get_matroos.php?${query}`, { most: 40_000_000, timeoutMs: 90_000 }).catch((err: unknown) => {
          // the hours before can be done without
          if (h < 0) return null
          throw err
        })
        if (!file) continue
        // its answer for a block outside the model
        if (file.length < 1000 && file.includes('interpolate.pl')) return { grid: null, whole }
        pieces.push(readNetcdf(file))
      }
      return { grid: joined(pieces), whole }
    },
  }
}

/** Pieces that follow each other, the last hour of one being the first of the next. */
export function joined(pieces: CurrentGrid[]): CurrentGrid {
  const first = pieces[0]!
  const size = first.nx * first.ny
  let hours = 0
  for (const p of pieces) {
    const start = (p.from - first.from) / HOUR
    if (p.nx !== first.nx || p.ny !== first.ny || start > hours) throw new Error('Currents: the pieces do not fit together')
    hours = start + p.hours
  }
  const out: CurrentGrid = { ...first, hours, u: new Int16Array(size * hours), v: new Int16Array(size * hours) }
  for (const p of pieces) {
    out.u.set(p.u, ((p.from - first.from) / HOUR) * size)
    out.v.set(p.v, ((p.from - first.from) / HOUR) * size)
  }
  return out
}

/** The server's NetCDF (the classic kind): `velu` and `velv` by time, y and x. Anything else throws. */
export function readNetcdf(file: Buffer): CurrentGrid {
  if (file.toString('latin1', 0, 3) !== 'CDF' || file[3] !== 1) throw new Error('Currents: not a NetCDF file')
  const SIZES = [0, 1, 1, 2, 4, 4, 8]
  let p = 4
  const int = () => file.readUInt32BE((p += 4) - 4)
  const text = () => {
    const n = int()
    const s = file.toString('latin1', p, p + n)
    p += Math.ceil(n / 4) * 4
    return s
  }
  const list = <T>(item: () => T): T[] => {
    p += 4 // the kind of list
    return Array.from({ length: int() }, item)
  }
  const attributes = () =>
    list(() => {
      text()
      const type = int()
      const n = int()
      p += Math.ceil((n * SIZES[type]!) / 4) * 4
    })
  const records = int()
  const dims = list(() => ({ name: text(), size: int() }))
  attributes()
  const vars = new Map(
    list(() => {
      const name = text()
      const of = Array.from({ length: int() }, () => dims[int()]!)
      attributes()
      return [name, { of, type: int(), size: int(), at: int() }] as const
    }),
  )
  const record = [...vars.values()].reduce((sum, v) => sum + (v.of[0]?.size === 0 ? v.size : 0), 0)
  const variable = (name: string, type: number, of: string) => {
    const v = vars.get(name)
    if (!v || v.type !== type || v.of.map((d) => d.name).join() !== of) throw new Error(`Currents: ${name} is missing in the NetCDF file`)
    return v
  }
  const axis = (name: 'x' | 'y') => {
    const v = variable(name, 6, name)
    const n = v.of[0]!.size
    const [a, b] = [file.readDoubleBE(v.at), file.readDoubleBE(v.at + (n - 1) * 8)]
    if (n < 2 || !(b > a)) throw new Error('Currents: a NetCDF axis cannot be read')
    return { start: a, step: (b - a) / (n - 1), n }
  }
  const [x, y] = [axis('x'), axis('y')]
  const time = variable('time', 6, 'time')
  const minutes = Array.from({ length: records }, (_, i) => file.readDoubleBE(time.at + i * record))
  const size = x.n * y.n
  if (records < 2 || minutes.some((m, i) => m !== minutes[0]! + i * 60)) throw new Error('Currents: hours are missing in the NetCDF file')
  const read = (name: string) => {
    const v = variable(name, 5, 'time,y,x')
    const out = new Int16Array(size * records)
    for (let h = 0, i = 0; h < records; h++) {
      for (let k = 0, at = v.at + h * record; k < size; k++, at += 4) {
        const value = file.readFloatBE(at)
        // missing: -9999; no current runs at 20 m/s
        out[i++] = Math.abs(value) < 20 ? Math.round(value * 1000) : NONE
      }
    }
    return out
  }
  return { lon0: x.start, lat0: y.start, dx: x.step, dy: y.step, nx: x.n, ny: y.n, from: minutes[0]! * 60_000, hours: records, u: read('velu'), v: read('velv') }
}
