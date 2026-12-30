import { promisify } from 'node:util'
import { deflate, inflate } from 'node:zlib'

/** Speeds are kept in mm/s; NONE: no water (or not known) there. */
export const NONE = 32_767
const HOUR = 3_600_000

/** Hourly currents on an even grid: rows from the south, each from the west; an hour after the other. */
export interface GridShape {
  lon0: number
  lat0: number
  dx: number
  dy: number
  nx: number
  ny: number
  /** The first hour (ms); the others follow by the hour. */
  from: number
  hours: number
}
export interface CurrentGrid extends GridShape {
  /** Towards the east and the north. */
  u: Int16Array
  v: Int16Array
}
/** m/s towards the east and the north. */
export type Flow = [u: number, v: number]

/** Squares the forecast is kept in, about 13 by 11 km in the Netherlands. */
export const SQUARE = { lon: 0.2, lat: 0.1 }
export interface SquareId {
  x: number
  y: number
}
// 5.2 / 0.2 is 25.999…
const cell = (v: number, size: number) => Math.floor(v / size + 1e-9)
export const squareAt = (lat: number, lon: number): SquareId => ({ x: cell(lon, SQUARE.lon), y: cell(lat, SQUARE.lat) })

/** A square's part of a grid and the points next to its edges; null: no water in it, or not within the grid. */
export function cut(grid: CurrentGrid, { x, y }: SquareId): CurrentGrid | null {
  const span = (from: number, size: number, start: number, step: number, count: number) => {
    const first = Math.max(0, Math.floor((from - start) / step + 1e-6))
    return [first, Math.min(count - 1, Math.ceil((from + size - start) / step - 1e-6)) - first + 1] as const
  }
  const [i0, nx] = span(x * SQUARE.lon, SQUARE.lon, grid.lon0, grid.dx, grid.nx)
  const [j0, ny] = span(y * SQUARE.lat, SQUARE.lat, grid.lat0, grid.dy, grid.ny)
  if (nx < 2 || ny < 2) return null
  const size = nx * ny
  const out: CurrentGrid = {
    ...grid,
    lon0: grid.lon0 + i0 * grid.dx,
    lat0: grid.lat0 + j0 * grid.dy,
    nx,
    ny,
    u: new Int16Array(size * grid.hours),
    v: new Int16Array(size * grid.hours),
  }
  // land and lakes are 0 at every hour in the model, a flat only while it is dry
  const flows = new Uint8Array(size)
  for (let h = 0; h < grid.hours; h++) {
    for (let j = 0; j < ny; j++) {
      const row = h * grid.nx * grid.ny + (j0 + j) * grid.nx + i0
      out.u.set(grid.u.subarray(row, row + nx), h * size + j * nx)
      out.v.set(grid.v.subarray(row, row + nx), h * size + j * nx)
    }
    for (let k = 0; k < size; k++) {
      const [u, v] = [out.u[h * size + k]!, out.v[h * size + k]!]
      if (u !== NONE && v !== NONE && (u || v)) flows[k] = 1
    }
  }
  if (!flows.includes(1)) return null
  for (let i = 0; i < out.u.length; i++) if (!flows[i % size]) out.u[i] = out.v[i] = NONE
  return out
}

/**
 * The flow at a place at each time: between the four points around it, beside land the nearest of them that is water.
 * 'dry': no water around the place; null for a time outside the grid's hours.
 */
export function flowsAt(g: CurrentGrid, lat: number, lon: number, times: number[]): (Flow | null)[] | 'dry' {
  const [fx, fy] = [(lon - g.lon0) / g.dx, (lat - g.lat0) / g.dy]
  if (fx < -1e-6 || fy < -1e-6 || fx > g.nx - 1 + 1e-6 || fy > g.ny - 1 + 1e-6) return 'dry'
  const [i, j] = [Math.min(g.nx - 2, Math.max(0, Math.floor(fx))), Math.min(g.ny - 2, Math.max(0, Math.floor(fy)))]
  const [tx, ty] = [fx - i, fy - j]
  const size = g.nx * g.ny
  let corners = [
    { k: j * g.nx + i, w: (1 - tx) * (1 - ty) },
    { k: j * g.nx + i + 1, w: tx * (1 - ty) },
    { k: (j + 1) * g.nx + i, w: (1 - tx) * ty },
    { k: (j + 1) * g.nx + i + 1, w: tx * ty },
  ]
  // land has no value at any hour (`cut`)
  const wet = corners.filter((c) => g.u[c.k] !== NONE)
  if (!wet.length) return 'dry'
  if (wet.length < 4) corners = [{ k: wet.reduce((a, b) => (b.w > a.w ? b : a)).k, w: 1 }]
  const hour = (h: number): Flow | null => {
    let [u, v] = [0, 0]
    for (const { k, w } of corners) {
      if (g.u[h * size + k] === NONE || g.v[h * size + k] === NONE) return null
      u += g.u[h * size + k]! * w
      v += g.v[h * size + k]! * w
    }
    return [u / 1000, v / 1000]
  }
  return times.map((t) => {
    const f = (t - g.from) / HOUR
    if (f < 0 || f > g.hours - 1) return null
    const h = Math.floor(f)
    const a = hour(h)
    if (f === h || !a) return a
    const b = hour(h + 1)
    return b && [a[0] + (b[0] - a[0]) * (f - h), a[1] + (b[1] - a[1]) * (f - h)]
  })
}

/** A current that gets an arrow is at least this strong at some hour (mm/s, 0.5 kn). */
const STRONG = 257

/**
 * The place with the strongest current in each of a square's `parts` × `parts` parts, for the arrows on the map. The same for the whole
 * forecast, so that arrows stay where they are when the time changes. Only where the water around it flows at every hour: not
 * on flats that fall dry, not at a shore the grid is too coarse for.
 */
export function strongest(g: CurrentGrid, { x, y }: SquareId, parts: number): { lat: number; lon: number }[] {
  const size = g.nx * g.ny
  const always = new Uint8Array(size).fill(1)
  const most = new Float64Array(size)
  for (let i = 0; i < g.u.length; i++) {
    const [u, v, k] = [g.u[i]!, g.v[i]!, i % size]
    if (u === NONE || v === NONE || (!u && !v)) always[k] = 0
    else most[k] = Math.max(most[k]!, u * u + v * v)
  }
  const best = new Map<number, number>()
  const part = (at: number, from: number, whole: number) => {
    const n = Math.floor(((at - from) / whole) * parts + 1e-6)
    return n >= 0 && n < parts ? n : -1
  }
  for (let j = 1; j < g.ny - 1; j++) {
    const row = part(g.lat0 + j * g.dy, y * SQUARE.lat, SQUARE.lat)
    for (let i = 1; i < g.nx - 1 && row >= 0; i++) {
      const column = part(g.lon0 + i * g.dx, x * SQUARE.lon, SQUARE.lon)
      const k = j * g.nx + i
      if (column < 0 || most[k]! < STRONG ** 2) continue
      const known = best.get(row * parts + column)
      if (known !== undefined && most[known]! >= most[k]!) continue
      if ([-1, 0, 1].every((b) => [-1, 0, 1].every((a) => always[k + b * g.nx + a]))) best.set(row * parts + column, k)
    }
  }
  const digits = (v: number) => Math.round(v * 1e5) / 1e5
  return [...best.values()].map((k) => ({ lat: digits(g.lat0 + Math.floor(k / g.nx) * g.dy), lon: digits(g.lon0 + (k % g.nx) * g.dx) }))
}

/**
 * A newer forecast that has not begun yet (BSH's of the afternoon begins the next day), with the hours until then from the one before it, up to half a
 * day back. As it is where they do not fit together.
 */
export function withEarlier(before: CurrentGrid, g: CurrentGrid, now: number): CurrentGrid {
  const same = (['lon0', 'lat0', 'dx', 'dy', 'nx', 'ny'] as const).every((k) => before[k] === g[k])
  const from = Math.max(before.from, Math.floor(now / HOUR) * HOUR - 12 * HOUR)
  if (!same || from >= g.from || before.from + before.hours * HOUR < g.from) return g
  const size = g.nx * g.ny
  const [skipped, added] = [(from - before.from) / HOUR, (g.from - from) / HOUR]
  const join = (old: Int16Array, next: Int16Array) => {
    const out = new Int16Array((added + g.hours) * size)
    out.set(old.subarray(skipped * size, (skipped + added) * size))
    out.set(next, added * size)
    return out
  }
  return { ...g, from, hours: added + g.hours, u: join(before.u, g.u), v: join(before.v, g.v) }
}

const [deflated, inflated] = [promisify(deflate), promisify(inflate)]
export async function pack(g: CurrentGrid): Promise<{ shape: GridShape; data: Buffer }> {
  const { u, v, ...shape } = g
  const all = new Int16Array(u.length + v.length)
  all.set(u)
  all.set(v, u.length)
  return { shape, data: await deflated(new Uint8Array(all.buffer)) }
}
export async function unpack(shape: GridShape, data: Uint8Array): Promise<CurrentGrid> {
  const bytes = await inflated(data)
  const all = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  return { ...shape, u: all.subarray(0, all.length / 2), v: all.subarray(all.length / 2) }
}
