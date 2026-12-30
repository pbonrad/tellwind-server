import { NONE, type CurrentGrid } from './grid.ts'

/**
 * Reads the one kind of GRIB2 file the ready-made currents come in: hourly speeds towards the east and the north on an even
 * grid from the south-west, simply packed, with a bitmap for land. Anything else throws.
 */
const HOUR = 3_600_000
export const pause = () => new Promise<void>((go) => setImmediate(go))
/** GRIB writes a negative number as its sign and its amount. */
export const signed16 = (v: number) => (v & 0x8000 ? -(v & 0x7fff) : v)
const signed32 = (v: number) => (v & 0x8000_0000 ? -(v & 0x7fff_ffff) : v)
export const MOST_POINTS = 1_000_000
const MOST_HOURS = 200
/** An hour's speeds towards the east and the north. */
export type Hours = Map<number, { u?: Int16Array; v?: Int16Array }>
type Shape = Omit<CurrentGrid, 'u' | 'v' | 'from' | 'hours'>

export async function readGrib(file: Buffer): Promise<CurrentGrid> {
  let shape: Shape | undefined
  const hours: Hours = new Map()
  for (let at = 0; at < file.length; ) {
    if (file.toString('latin1', at, at + 4) !== 'GRIB' || file[at + 7] !== 2) throw new Error('Currents: not a GRIB2 file')
    const end = at + Number(file.readBigUInt64BE(at + 8))
    if (end > file.length || end <= at) throw new Error('Currents: the GRIB2 file is cut off')
    const sections = new Map<number, Buffer>()
    for (let p = at + 16; p < end - 4; ) {
      const length = file.readUInt32BE(p)
      if (length < 5 || p + length > end) throw new Error('Currents: a GRIB2 section cannot be read')
      sections.set(file[p + 4]!, file.subarray(p, p + length))
      p += length
    }
    const [s1, s3, s4, s5, s6, s7] = [1, 3, 4, 5, 6, 7].map((n) => {
      const s = sections.get(n)
      if (!s) throw new Error(`Currents: GRIB2 section ${n} is missing`)
      return s
    }) as [Buffer, Buffer, Buffer, Buffer, Buffer, Buffer]
    // an even grid by degrees, rows from the south; simple packing; a bitmap of its own; hours
    if (s3.readUInt16BE(12) !== 0 || s3[71] !== 0x40 || s5.readUInt16BE(9) !== 0 || s6[5] !== 0 || s4[17] !== 1) throw new Error('Currents: another kind of GRIB2')
    const [nx, ny] = [s3.readUInt32BE(30), s3.readUInt32BE(34)]
    const size = nx * ny
    if (nx < 2 || ny < 2 || size > MOST_POINTS) throw new Error('Currents: a GRIB2 grid of an unlikely size')
    const here = { lon0: signed32(s3.readUInt32BE(50)) / 1e6, lat0: signed32(s3.readUInt32BE(46)) / 1e6, dx: s3.readUInt32BE(63) / 1e6, dy: s3.readUInt32BE(67) / 1e6, nx, ny }
    if (shape && (Object.keys(here) as (keyof typeof here)[]).some((k) => here[k] !== shape![k])) throw new Error('Currents: the GRIB2 grids differ')
    shape = here
    const kind = s4[10]
    if (s4[9] === 1 && (kind === 2 || kind === 3)) {
      const t = Date.UTC(s1.readUInt16BE(12), s1[14]! - 1, s1[15], s1[16], s1[17], s1[18]) + s4.readUInt32BE(18) * HOUR
      const of = hours.get(t) ?? {}
      of[kind === 2 ? 'u' : 'v'] = values(s5, s6, s7, size)
      hours.set(t, of)
    }
    at = end
    // 25 MB in one go would hold up every other request
    await pause()
  }
  return assembled(shape, hours)
}

/** One grid of the hours read; throws when one is missing. */
export function assembled(shape: Shape | undefined, hours: Hours): CurrentGrid {
  const times = [...hours.keys()].sort((a, b) => a - b)
  if (!shape || times.length < 2 || times.length > MOST_HOURS || times.some((t, i) => t !== times[0]! + i * HOUR)) throw new Error('Currents: hours are missing in the GRIB file')
  const size = shape.nx * shape.ny
  const grid: CurrentGrid = { ...shape, from: times[0]!, hours: times.length, u: new Int16Array(size * times.length), v: new Int16Array(size * times.length) }
  times.forEach((t, h) => {
    const { u, v } = hours.get(t)!
    if (!u || !v) throw new Error('Currents: one direction is missing in the GRIB file')
    grid.u.set(u, h * size)
    grid.v.set(v, h * size)
  })
  return grid
}

/** (reference + packed × 2^binary) / 10^decimal in mm/s, in the places the bitmap marks. */
function values(s5: Buffer, s6: Buffer, s7: Buffer, size: number): Int16Array {
  const count = s5.readUInt32BE(5)
  const reference = s5.readFloatBE(11)
  const scale = 2 ** signed16(s5.readUInt16BE(15))
  const tens = 10 ** signed16(s5.readUInt16BE(17))
  return unpacked(s6.subarray(6), s7.subarray(5), { bits: s5[19]!, count, size }, (packed) => (reference + packed * scale) / tens)
}

/** Simply packed values in m/s, `count` of them, as mm/s in the places the bitmap marks. */
export function unpacked(bitmap: Buffer, data: Buffer, { bits, count, size }: { bits: number; count: number; size: number }, value: (packed: number) => number): Int16Array {
  if (bits > 24 || bitmap.length < size / 8 || data.length < (count * bits) / 8) throw new Error('Currents: GRIB values are missing')
  const out = new Int16Array(size).fill(NONE)
  // `held`: the bits read and not yet used, `have` of them
  let [byte, have, held, n] = [0, 0, 0, 0]
  for (let i = 0; i < size; i++) {
    if (!(bitmap[i >> 3]! & (0x80 >> (i & 7)))) continue
    if (n++ >= count) throw new Error('Currents: GRIB bitmap and values differ')
    for (; have < bits; have += 8) held = held * 256 + data[byte++]!
    have -= bits
    const packed = Math.floor(held / 2 ** have)
    held -= packed * 2 ** have
    out[i] = Math.max(-32_000, Math.min(32_000, Math.round(value(packed) * 1000)))
  }
  return out
}
