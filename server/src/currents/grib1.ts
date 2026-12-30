import { assembled, MOST_POINTS, pause, signed16, unpacked, type Hours } from './grib.ts'
import type { CurrentGrid } from './grid.ts'

/**
 * Reads the one kind of GRIB1 file BSH's currents come in: speeds towards the east and the north every quarter of an hour, each message for its own time,
 * on an even grid from the south-west, simply packed, with a bitmap for land. Only the full hours are taken. Anything else throws.
 */
const HOUR = 3_600_000
const signed24 = (v: number) => (v & 0x80_0000 ? -(v & 0x7f_ffff) : v)
/** The old IBM kind of number. */
const ibm = (b: Buffer, at: number) => (b[at]! & 0x80 ? -1 : 1) * (b.readUIntBE(at + 1, 3) / 2 ** 24) * 16 ** ((b[at]! & 0x7f) - 64)

export async function readGrib1(file: Buffer): Promise<CurrentGrid> {
  let shape: Omit<CurrentGrid, 'u' | 'v' | 'from' | 'hours'> | undefined
  const hours: Hours = new Map()
  for (let at = 0; at < file.length; ) {
    if (file.length < at + 8 || file.toString('latin1', at, at + 4) !== 'GRIB' || file[at + 7] !== 1) throw new Error('Currents: not a GRIB1 file')
    const end = at + file.readUIntBE(at + 4, 3)
    if (end > file.length) throw new Error('Currents: the GRIB1 file is cut off')
    let p = at + 8
    const section = (least: number) => {
      const length = p + 3 <= end ? file.readUIntBE(p, 3) : 0
      if (length < least || p + length > end) throw new Error('Currents: a GRIB1 section cannot be read')
      return file.subarray(p, (p += length))
    }
    const product = section(28)
    // a grid and a bitmap; times of their own; east and north
    const kind = product[8]
    if (product[7] !== 0xc0 || product[18] || product[19] || product[20] || (kind !== 49 && kind !== 50)) throw new Error('Currents: another kind of GRIB1')
    const [g, bitmap, data] = [section(32), section(6), section(12)]
    // an even grid by degrees, rows from the south; a bitmap of its own; simple packing
    if (g[5] !== 0 || g[27] !== 0x40 || bitmap[4] || bitmap[5] || data[3]! >> 4) throw new Error('Currents: another kind of GRIB1')
    const [nx, ny] = [g.readUInt16BE(6), g.readUInt16BE(8)]
    const size = nx * ny
    if (nx < 2 || ny < 2 || size > MOST_POINTS) throw new Error('Currents: a GRIB1 grid of an unlikely size')
    const degrees = (i: number) => signed24(g.readUIntBE(i, 3)) / 1000
    const [lat0, lon0] = [degrees(10), degrees(13)]
    // its steps are rounded to 0.001°, too much over a whole grid
    const here = { lon0, lat0, dx: (degrees(20) - lon0) / (nx - 1), dy: (degrees(17) - lat0) / (ny - 1), nx, ny }
    if (!(here.dx > 0 && here.dy > 0)) throw new Error('Currents: another kind of GRIB1')
    if (shape && (Object.keys(here) as (keyof typeof here)[]).some((k) => here[k] !== shape![k])) throw new Error('Currents: the GRIB1 grids differ')
    shape = here
    if (!product[16]) {
      const t = Date.UTC((product[24]! - 1) * 100 + product[12]!, product[13]! - 1, product[14], product[15])
      if (t % HOUR) throw new Error('Currents: another kind of GRIB1')
      const [reference, scale, tens, bits] = [ibm(data, 6), 2 ** signed16(data.readUInt16BE(4)), 10 ** signed16(product.readUInt16BE(26)), data[10]!]
      if (!bits) throw new Error('Currents: another kind of GRIB1')
      const count = Math.floor(((data.length - 11) * 8 - (data[3]! & 15)) / bits)
      const of = hours.get(t) ?? {}
      of[kind === 49 ? 'u' : 'v'] = unpacked(bitmap.subarray(6), data.subarray(11), { bits, count, size }, (packed) => (reference + packed * scale) / tens)
      hours.set(t, of)
    }
    at = end
    await pause()
  }
  return assembled(shape, hours)
}
