import { readFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { strToU8, zipSync } from 'fflate'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bsh, newest } from '../src/currents/bsh.ts'
import { bunzip2 } from '../src/currents/bzip2.ts'
import { flows, TidalConstants } from '../src/currents/constants.ts'
import { CurrentForecast, FRESH_MS, type CurrentSource } from '../src/currents/forecast.ts'
import { ftpFolder } from '../src/currents/ftp.ts'
import { readGrib } from '../src/currents/grib.ts'
import { readGrib1 } from '../src/currents/grib1.ts'
import { cut, flowsAt, NONE, pack, squareAt, strongest, unpack, type CurrentGrid } from '../src/currents/grid.ts'
import { waves } from '../src/currents/harmonics.ts'
import { joined, readNetcdf, rijkswaterstaat } from '../src/currents/matroos.ts'
import { loadConstants, readConstants, readyMade, type Constants } from '../src/currents/ready-made.ts'
import { CurrentWeather } from '../src/currents/service.ts'
import type { Pool } from '../src/db.ts'
import type { WaterCurrent, WeatherService } from '../src/weather/provider.ts'
import { resetData, testPool } from './helpers/db.ts'
import { reading, weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const T0 = Date.parse('2026-06-01T00:00:00Z')

/** `east` m/s towards the east at hour h, water where `wet`. */
function grid(lon0: number, lat0: number, nx: number, ny: number, hours: number, east: (h: number) => number, wet: (i: number, j: number) => boolean = () => true, step = 0.01): CurrentGrid {
  const g: CurrentGrid = { lon0, lat0, dx: step, dy: step, nx, ny, from: T0, hours, u: new Int16Array(nx * ny * hours), v: new Int16Array(nx * ny * hours) }
  for (let h = 0; h < hours; h++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) g.u[h * nx * ny + j * nx + i] = wet(i, j) ? Math.round(east(h) * 1000) : 0
  return g
}

/** A GRIB2 file as the ready-made ones are: 12 bits a value, a bitmap for land. */
function grib(g: CurrentGrid): Buffer {
  const size = g.nx * g.ny
  const messages: Buffer[] = []
  for (let h = 0; h < g.hours; h++) {
    for (const [kind, all] of [[2, g.u], [3, g.v]] as const) {
      const values = [...all.subarray(h * size, (h + 1) * size)]
      const s1 = Buffer.alloc(21)
      s1.writeUInt16BE(new Date(g.from).getUTCFullYear(), 12)
      s1.set([new Date(g.from).getUTCMonth() + 1, new Date(g.from).getUTCDate(), new Date(g.from).getUTCHours()], 14)
      const s3 = Buffer.alloc(72)
      s3.writeUInt32BE(g.nx, 30)
      s3.writeUInt32BE(g.ny, 34)
      s3.writeUInt32BE(Math.round(g.lat0 * 1e6), 46)
      s3.writeUInt32BE(Math.round(g.lon0 * 1e6), 50)
      s3.writeUInt32BE(Math.round(g.dx * 1e6), 63)
      s3.writeUInt32BE(Math.round(g.dy * 1e6), 67)
      s3[71] = 0x40
      const s4 = Buffer.alloc(34)
      s4.set([1, kind], 9)
      s4[17] = 1
      s4.writeUInt32BE(h, 18)
      const wet = values.filter((v) => v !== NONE)
      const s5 = Buffer.alloc(21)
      s5.writeUInt32BE(wet.length, 5)
      s5.writeFloatBE(-2000, 11) // (−2000 + packed) / 10³
      s5.writeUInt16BE(3, 17)
      s5[19] = 12
      const bitmap = Buffer.alloc(Math.ceil(size / 8))
      values.forEach((v, i) => v !== NONE && (bitmap[i >> 3]! |= 0x80 >> (i & 7)))
      const bits = wet.map((v) => (v + 2000).toString(2).padStart(12, '0')).join('')
      const packed = Buffer.from((bits.match(/.{1,8}/g) ?? []).map((b) => parseInt(b.padEnd(8, '0'), 2)))
      const sections = ([[1, s1], [3, s3], [4, s4], [5, s5], [6, Buffer.concat([Buffer.alloc(6), bitmap])], [7, Buffer.concat([Buffer.alloc(5), packed])]] as [number, Buffer][]).map(([n, s]) => {
        s.writeUInt32BE(s.length, 0)
        s[4] = n
        return s
      })
      const body = Buffer.concat([...sections, Buffer.from('7777')])
      const s0 = Buffer.alloc(16)
      s0.write('GRIB')
      s0[7] = 2
      s0.writeBigUInt64BE(BigInt(16 + body.length), 8)
      messages.push(s0, body)
    }
  }
  return Buffer.concat(messages)
}

/** A classic NetCDF file as Rijkswaterstaat's server writes it. */
function netcdf(g: CurrentGrid): Buffer {
  const int = (v: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(v)
    return b
  }
  const text = (s: string) => Buffer.concat([int(s.length), Buffer.from(s.padEnd(Math.ceil(s.length / 4) * 4, '\0'))])
  const size = g.nx * g.ny * 4
  const vars = [['x', [2], 6, g.nx * 8], ['y', [1], 6, g.ny * 8], ['velu', [0, 1, 2], 5, size], ['time', [0], 6, 8], ['velv', [0, 1, 2], 5, size]] as const
  const head = (at: number[]) =>
    Buffer.concat([
      Buffer.from('CDF\x01'), int(g.hours), int(10), int(3), text('time'), int(0), text('y'), int(g.ny), text('x'), int(g.nx),
      int(12), int(1), text('title'), int(2), text('test'),
      int(11), int(vars.length), ...vars.map(([name, dims, type, bytes], i) => Buffer.concat([text(name), int(dims.length), ...dims.map(int), int(0), int(0), int(type), int(bytes), int(at[i]!)])),
    ])
  const start = head([0, 0, 0, 0, 0]).length
  const records = start + g.nx * 8 + g.ny * 8
  const doubles = (n: number, f: (i: number) => number) => {
    const b = Buffer.alloc(n * 8)
    for (let i = 0; i < n; i++) b.writeDoubleBE(f(i), i * 8)
    return b
  }
  const floats = (all: Int16Array, h: number) => {
    const b = Buffer.alloc(size)
    for (let i = 0; i < size / 4; i++) b.writeFloatBE(all[h * (size / 4) + i] === NONE ? -9999 : all[h * (size / 4) + i]! / 1000, i * 4)
    return b
  }
  return Buffer.concat([
    head([start, start + g.nx * 8, records, records + size, records + size + 8]),
    doubles(g.nx, (i) => g.lon0 + i * g.dx),
    doubles(g.ny, (j) => g.lat0 + j * g.dy),
    ...Array.from({ length: g.hours }, (_, h) => Buffer.concat([floats(g.u, h), doubles(1, () => (g.from + h * HOUR) / 60_000), floats(g.v, h)])),
  ])
}

/** A UTCEF file with one point. */
const utcef = (constituents: Record<string, unknown>, unit = 'meters_per_second') =>
  zipSync({
    'x.json': strToU8(
      JSON.stringify({
        dataset: {
          features: [{ geometry: { type: 'Point', coordinates: [5.1, 53.3] }, properties: { prediction_method: 'harmonic_constituents_currents', data_unit_speed: unit, mean_offset: { u_residual: 0.1, v_residual: 0 }, harmonic_constituents: constituents } }],
        },
      }),
    ),
  })
const M2 = { u_amplitude: 1, u_phase_g: 30, v_amplitude: 0, v_phase_g: 0 }

describe('currents on a grid', () => {
  it('between places and hours; beside land the nearest water', () => {
    const g = grid(5, 53, 3, 3, 3, (h) => h, (i) => i < 2)
    const part = cut(g, squareAt(53.005, 5.005))!
    expect(flowsAt(part, 53.005, 5.005, [T0 + HOUR / 2, T0 + 2 * HOUR])).toEqual([[0.5, 0], [2, 0]])
    // land: 0 at every hour in the model
    expect(flowsAt(part, 53.005, 5.012, [T0 + HOUR])).toEqual([[1, 0]])
    expect(flowsAt(part, 53.005, 5.2, [T0 + HOUR])).toBe('dry')
    expect(flowsAt(part, 53.005, 5.005, [T0 - 1, T0 + 2 * HOUR + 1])).toEqual([null, null])
  })
  it('a square reaches its edges; one without water is none', () => {
    const g = grid(5, 53, 61, 31, 2, () => 0.5, (i) => i < 30)
    const part = cut(g, { x: 26, y: 531 })! // 5.2 … 5.4, 53.1 … 53.2
    expect([part.lon0, part.nx, part.lat0, part.ny].map((v) => Math.round(v * 100) / 100)).toEqual([5.2, 21, 53.1, 11])
    expect(flowsAt(part, 53.2, 5.2, [T0])).toEqual([[0.5, 0]])
    expect(cut(g, { x: 27, y: 531 })).toBeNull()
    expect(cut(g, { x: 60, y: 531 })).toBeNull()
  })
  it('places for arrows: the strongest of each part, off the shore and off flats that fall dry', () => {
    const g = grid(5, 53, 21, 11, 4, (h) => (h - 1) * 0.4 + 0.01, (i) => i < 17)
    const set = (i: number, j: number, u: number, h = 1) => (g.u[h * 21 * 11 + j * 21 + i] = u)
    set(4, 4, -1500)
    set(12, 5, 1400)
    // beside land; on a flat that is dry for an hour; next to it
    set(16, 5, 1900)
    set(3, 8, 1800)
    set(3, 8, 0, 2)
    set(4, 8, 1700)
    const id = squareAt(53.05, 5.05)
    expect(strongest(cut(g, id)!, id, 1)).toEqual([{ lat: 53.04, lon: 5.04 }])
    const halves = strongest(cut(g, id)!, id, 2)
    expect(halves).toHaveLength(4)
    expect(halves).toContainEqual({ lat: 53.05, lon: 5.12 })
    expect(strongest(cut(grid(5, 53, 21, 11, 4, () => 0.2), id)!, id, 1)).toEqual([])
  })
  it('kept in the database as it was', async () => {
    const g = cut(grid(5, 53, 4, 4, 2, () => -0.7, (i, j) => i !== j), squareAt(53, 5))!
    const { shape, data } = await pack(g)
    expect(await unpack(JSON.parse(JSON.stringify(shape)), data)).toEqual(g)
  })
})

describe('the files', () => {
  const g = grid(4.55, 52.88, 5, 3, 3, (h) => h * 0.4 - 0.3)
  g.v.fill(125)
  for (let h = 0; h < 3; h++) g.u[h * 15 + 7] = g.v[h * 15 + 7] = NONE
  const rounded = (r: CurrentGrid) => ({ ...r, dx: +r.dx.toFixed(6), dy: +r.dy.toFixed(6) })

  it('GRIB2', async () => {
    expect(rounded(await readGrib(grib(g)))).toEqual(g)
    await expect(readGrib(grib(g).subarray(0, 400))).rejects.toThrow('cut off')
    await expect(readGrib(Buffer.from('<html>Not found</html>'))).rejects.toThrow('not a GRIB2')
  })
  it('NetCDF, in pieces that overlap by an hour', () => {
    expect(rounded(readNetcdf(netcdf(g)))).toEqual(g)
    const next = { ...g, from: g.from + 2 * HOUR }
    expect(joined([g, next]).hours).toBe(5)
    expect(() => joined([g, { ...g, from: g.from + 4 * HOUR }])).toThrow('do not fit')
    expect(() => readNetcdf(Buffer.from('<!DOCTYPE HTML>'))).toThrow('not a NetCDF')
  })
  it('tidal constants', () => {
    const c = readConstants(utcef({ M2 }))
    // the mean and the tide; the same again after a lunar day and a half
    const [[a], [b]] = flows(c, 53.3, 5.1, [T0, T0 + 3 * 12.4206012 * HOUR]) as unknown as [[number], [number]]
    expect(Math.abs(a - b)).toBeLessThan(0.01)
    expect(Math.max(...(flows(c, 53.3, 5.1, Array.from({ length: 50 }, (_, i) => T0 + i * HOUR / 4)) as number[][]).map((f) => f[0]!))).toBeCloseTo(0.1 + Math.hypot(...waves(['M2'], T0)), 1)
    expect(flows(c, 53.325, 5.1, [T0])).toBe('far')
    expect(() => readConstants(utcef({ M2, XY7: M2 }))).toThrow('XY7')
    expect(() => readConstants(utcef({ M2 }, 'knots'))).toThrow('unit')
  })
  it('astronomical arguments: the solar tides by the clock, the moon’s by its own', () => {
    const [cos, sin] = waves(['S2'], T0 + 3 * HOUR)
    expect([cos, sin].map((x) => Math.round(x! * 1e6) / 1e6)).toEqual([0, 1])
    // M2 at Greenwich at midnight on 1 January 2000: V0 = 2 (h − s) = 2 × (279.97 − 211.73)
    const [c2, s2] = waves(['M2'], Date.UTC(2000, 0, 1))
    expect(((Math.atan2(s2!, c2!) * 180) / Math.PI + 360) % 360).toBeCloseTo(136.5 + 1.8, -1)
  })
})

describe('BSH’s files', () => {
  /** Two days of a 4 by 3 grid with land in one corner: 0.5 m/s to the east on the first, 1 on the second, 0.25 to the south. */
  const file = (day: string) => readFileSync(new URL(`fixtures/currents/day${day}.grb.bz2`, import.meta.url))
  const packed = Buffer.from(
    'QlpoOTFBWSZTWfxpeiEAAZd/////////////////////////////////////////////wAJ8ABZJAAAAAAAAAAATAAAAAAAAAAAJgAAAAAAAAAAAAAAAAABMBMGSaEwEwTTAAATTTAAAAATABMDQAAAAJpkwAAAEwAAAAAAAAAAAAAATCZEmAAmAAJgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANPKqVNBoDQA0AaADQ0yZAAaMQNAAZGQaMExAZNDIA0ZGmjQyAA0AaAGmgAaaBk0MmmjQDQAA0aBixGLEIEQjAUqkBINKLIwFCkjIJEpaIxjBBEFSimmEEYwVGAIyJIwjBBjRI00n02LAWIBZCWLEYpAViRRUkYjSq0wFjAgJSS7tiWICgiwUVRaoIyMZCCMIwSII0JESMFSLFgUqUgSMiIRYU0ESMBBSgSCgsBYxkQVAEaWiJEogtFQVERoIChTClQIxg0UEY0EZBFpKBYKwgKlAIDFY0qwaSI0CUMgRjEiBAgiMgSEEECFDQkBQjVNMiwiNRSmEBJCBSBCBI8VoGf6DoVl0PRA4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4/QEFCQ0RFRkdISUpLTE1O+6eoKKkpqiqrK6ws/haW1xdXl8IwegIIxgAAMYUAAxAvcGwgg0MBsrMztDS1NbY2tze4OLk5ujq7O7w8vT2+fl9/T8//uAgYKDhIWGh4iJiouMjZKTlJWWl5iZmpucnZ6foKGio6SlpqeoqaqrrK2ur7CxsrO0tba3uLm6u7y9vr/AwcLDxMXGx8jJysvMzc7P0NHS09TV1tfY2drb3N3e3+Dh4uPk5ebnhOjo6err7O3u7/Dx8vPv8PH++Xn6fIF6zH+9vf/i7kinChIfjS9EIQlpoOTFBWSZTWSaKAjQAAAKBgA4BiAAgACIYaDAHAphdyRThQkCaKAjQ',
    'base64',
  )

  it('bzip2: long runs, a second file behind the first, damaged ones refused', async () => {
    const all = await bunzip2(packed, 10_000)
    expect(all.length).toBe(1000 + 256 + 4 + 8 + 700 + 6)
    expect([all.subarray(0, 1000).every((v) => v === 97), [...all.subarray(1000, 1256)].every((v, i) => v === i)]).toEqual([true, true])
    expect(all.toString('latin1', 1256, 1268)).toBe('bbbbcccccccc')
    expect(all.toString('latin1', all.length - 6)).toBe('second')
    await expect(bunzip2(packed, 1500)).rejects.toThrow('too large')
    await expect(bunzip2(packed.subarray(0, 200), 10_000)).rejects.toThrow('cannot be read')
    const damaged = Buffer.from(packed)
    damaged[300]! ^= 4
    await expect(bunzip2(damaged, 10_000)).rejects.toThrow('Currents')
    await expect(bunzip2(Buffer.from('<html>'), 10_000)).rejects.toThrow('cannot be read')
  })
  it('GRIB1: the full hours of the quarters', async () => {
    const raw = await bunzip2(file('00'), 100_000)
    const g = await readGrib1(raw)
    expect([g.nx, g.ny, g.lon0, g.lat0, g.from, g.hours]).toEqual([4, 3, 9.507, 54.704, T0 + HOUR, 24])
    expect(g.dx).toBeCloseTo(0.014)
    expect([...g.u.subarray(0, 4)]).toEqual([500, 500, 500, NONE])
    expect(g.v[12 * 23]).toBe(-250)
    await expect(readGrib1(raw.subarray(0, 1000))).rejects.toThrow('cut off')
    await expect(readGrib1(raw.subarray(0, (raw.length / 192) * 15))).rejects.toThrow('direction')
    await expect(readGrib1(grib(grid(5, 53, 3, 3, 2, () => 1)))).rejects.toThrow('not a GRIB1')
  })
  it('which area serves a place: the small ones first, not the Sound, the Elbe or beyond', () => {
    const s = bsh()
    const at = (lat: number, lon: number) => s.block(squareAt(lat, lon))
    // Great Belt, Kiel, Travemünde, Stralsund, Aarhus, Flensburg
    expect([at(55.34, 11.02), at(54.38, 10.18), at(53.98, 10.9), at(54.33, 13.12), at(56.15, 10.3), at(54.82, 9.45)]).toEqual(['blt', 'kbu', 'mbu', 'rgn', 'wb', 'wb'])
    // Helsingør, Drogden; Hamburg, Cuxhaven, Gotland
    expect([at(56.04, 12.65), at(55.53, 12.71), at(53.54, 9.8), at(53.9, 8.7), at(57.5, 18.5)]).toEqual([null, null, null, null, null])
  })
  it('the latest file for each day from today on', () => {
    const names = ['2026053100_01', '2026060100_00', '2026060100_01', '2026060100_02', '2026060112_01', '2026053100_00'].map((n) => `Current_blt_${n}.grb.bz2`)
    const short = (l: string[]) => l.map((n) => n.slice(12, 25))
    expect(short(newest([...names, 'Current_kbu_2026060112_00.grb.bz2', 'README'], 'blt', T0 + 5 * HOUR))).toEqual(['2026060100_00', '2026060112_01', '2026060100_02'])
    expect(short(newest(names, 'blt', T0 + 30 * HOUR))).toEqual(['2026060112_01', '2026060100_02'])
    expect(() => newest(names, 'blt', T0 + 80 * HOUR)).toThrow('no forecast')
  })
  it('the days in one, and the same forecast not fetched twice', async () => {
    const got: string[] = []
    const s = bsh((async (_url, work) =>
      work({
        names: async () => ['Current_blt_2026060100_00.grb.bz2', 'Current_blt_2026060100_01.grb.bz2'],
        get: async (name) => (got.push(name), file(name.slice(23, 25))),
      })) as typeof ftpFolder)
    const first = await s.load('blt', T0 + 6 * HOUR)
    const g = first.grid as CurrentGrid
    expect([g.from, g.hours, g.u[0], g.u[12 * 47]]).toEqual([T0 + HOUR, 48, 500, 1000])
    expect((await s.load('blt', T0 + 13 * HOUR, first.run)).grid).toBe('unchanged')
    expect(got).toHaveLength(2)
  })
})

describe('the FTP client', () => {
  let server: Server | undefined
  const sockets = new Set<Socket>()
  afterEach(async () => {
    for (const s of sockets) s.destroy()
    await new Promise((done) => (server ? server.close(done) : done(null)))
  })
  /** A small FTP server; `answer` gives the data of a command, or what goes wrong. */
  async function serve(answer: (command: string) => Buffer | 'refuse' | 'silent' | 'broken' | 'slow', heard: string[] = []): Promise<string> {
    const listen = (s: Server) => new Promise<number>((done) => s.listen(0, '127.0.0.1', () => done((s.address() as AddressInfo).port)))
    server = createServer((control) => {
      sockets.add(control)
      control.on('error', () => {})
      let data: Promise<Socket>
      control.write('220-Welcome\r\n220-331 is only text\r\n220 \r\n')
      control.on('data', async (part) => {
        const command = part.toString().trim()
        heard.push(command)
        const verb = command.split(' ')[0]!
        if (verb === 'USER') return control.write('331 Password\r\n')
        if (verb === 'PASS') return control.write('230 In\r\n')
        if (verb === 'TYPE') return control.write('200 Binary\r\n')
        if (verb === 'CWD') return control.write('250 There\r\n')
        if (verb === 'EPSV') {
          const passive = createServer()
          data = new Promise((done) => passive.once('connection', (s) => (sockets.add(s), s.on('error', () => {}), passive.close(), done(s))))
          return control.write(`229 Extended Passive Mode (|||${await listen(passive)}|)\r\n`)
        }
        const body = answer(command)
        if (body === 'refuse') return control.write('550 No such file\r\n')
        control.write('150 Here it comes\r\n')
        if (body === 'silent') return
        const s = await data
        if (body === 'slow') {
          for (let i = 0; i < 12; i++) {
            s.write('part')
            await new Promise((done) => setTimeout(done, 100))
          }
          return s.end(() => control.write('226 Done\r\n'))
        }
        if (body === 'broken') return s.end('half', () => control.write('426 Broken off\r\n'))
        s.end(body, () => control.write('226 Done\r\n'))
      })
    })
    return `ftp://127.0.0.1:${await listen(server)}/currents/`
  }

  it('lists and reads', async () => {
    const heard: string[] = []
    const url = await serve((c) => Buffer.from(c === 'NLST' ? 'a.bz2\r\nb.bz2\r\n' : 'x'.repeat(200_000)), heard)
    const [names, size] = await ftpFolder(url, async (f) => [await f.names(), (await f.get('a.bz2', 200_000)).length], { timeoutMs: 5000 })
    expect([names, size]).toEqual([['a.bz2', 'b.bz2'], 200_000])
    expect(heard).toEqual(['USER anonymous', 'PASS anonymous', 'TYPE I', 'CWD /currents/', 'EPSV', 'NLST', 'EPSV', 'RETR a.bz2'])
  })
  it('fails on a file that is missing, too large, broken off or never comes', async () => {
    const url = await serve((c) => (c.endsWith('large') ? Buffer.alloc(50_000) : c.endsWith('silent') ? 'silent' : c.endsWith('slow') ? 'slow' : c.endsWith('broken') ? 'broken' : 'refuse'))
    const get = (name: string, silentMs = 5000) => ftpFolder(url, (f) => f.get(name, 10_000), { timeoutMs: 10_000, silentMs })
    await expect(get('none')).rejects.toThrow('FTP 550')
    await expect(get('large')).rejects.toThrow('too large')
    await expect(get('broken')).rejects.toThrow('FTP 426')
    await expect(get('silent', 500)).rejects.toThrow('does not answer')
    // slower than that altogether, but never silent for so long
    expect((await get('slow', 700)).toString()).toBe('part'.repeat(12))
    await expect(ftpFolder(url, (f) => f.get('silent', 10_000), { timeoutMs: 200 })).rejects.toThrow('too slow')
    await expect(get('x\r\nDELE y')).rejects.toThrow('not an FTP command')
  })
  it('fails when nobody is there', async () => {
    await expect(ftpFolder('ftp://127.0.0.1:1/', (f) => f.names(), { timeoutMs: 2000 })).rejects.toThrow('ECONNREFUSED')
  })
})

describe('the forecast', () => {
  let pool: Pool
  beforeAll(async () => void (pool = await testPool()))
  beforeEach(() => resetData(pool))
  afterAll(() => pool.end())

  const source = (east = 0.5) => {
    const s = { calls: 0, down: false, name: `s${east}`, block: ({ x }: { x: number }) => (x >= 25 && x < 28 ? 'a' : null) } as unknown as CurrentSource & { calls: number; down: boolean }
    s.load = async () => {
      s.calls++
      if (s.down) throw new Error('down')
      return { grid: grid(5, 53, 61, 31, 49, () => east, (i) => i < 50), whole: { x: 25, y: 530, nx: 3, ny: 3 } }
    }
    return s
  }

  it('answers with what is there and fetches in the background, once for a whole block', async () => {
    const s = source()
    // it comes only once both have been answered, however busy the computer
    const { load } = s
    let come = () => {}
    const answered = new Promise<void>((done) => (come = done))
    s.load = async (...a) => (await answered, load(...a))
    let [now, arrived] = [T0, 0]
    const options = { pool, sources: [s], now: () => now, onStored: () => arrived++ }
    const f = new CurrentForecast(options)
    expect(await Promise.all([f.at(53.05, 5.1, [T0]), f.at(53.15, 5.3, [T0])])).toEqual([null, null])
    come()
    await f.idle()
    expect([s.calls, arrived]).toEqual([1, 1])
    expect(await f.at(53.15, 5.3, [T0, T0 + 60 * HOUR])).toEqual([[0.5, 0], null])
    expect(await f.at(53.05, 5.58, [T0])).toBe('dry')
    expect(await f.at(53.05, 9, [T0])).toBeNull()
    expect(await f.span(53.15, 5.3)).toEqual({ from: T0, to: T0 + 48 * HOUR })
    expect(await f.span(53.05, 9)).toBeNull()
    // from the database after a start, and older than 6 hours still, while a new one comes
    now += FRESH_MS + 1
    const again = new CurrentForecast(options)
    expect(await again.at(53.05, 5.1, [T0 + 7 * HOUR])).toEqual([[0.5, 0]])
    await again.idle()
    expect(s.calls).toBe(2)
    await again.at(53.05, 5.1, [T0])
    await again.idle()
    expect(s.calls).toBe(2)
  })
  it('an unchanged forecast is kept for another while, fetched again when a square of it is gone', async () => {
    const asked: (string | undefined)[] = []
    const s: CurrentSource = {
      name: 'a',
      block: ({ x }) => (x === 25 ? 'a' : null),
      load: async (_b, _n, run) => (asked.push(run), { grid: run ? 'unchanged' : grid(5, 53, 21, 21, 49, () => 0.5), whole: { x: 25, y: 530, nx: 1, ny: 2 }, run: 'one' }),
    }
    let now = T0
    const f = new CurrentForecast({ pool, sources: [s], now: () => now })
    const ask = async () => {
      await f.at(53.05, 5.1, [T0])
      await f.idle()
    }
    await ask()
    now += FRESH_MS + 1
    await ask()
    await ask()
    expect(asked).toEqual([undefined, 'one'])
    now += FRESH_MS + 1
    await pool.query('DELETE FROM current_squares WHERE y = 531')
    await ask()
    expect(asked).toEqual([undefined, 'one', 'one', undefined])
    expect(await f.at(53.15, 5.1, [T0])).toEqual([[0.5, 0]])
  })
  it('a newer forecast that begins tomorrow leaves today as it was', async () => {
    let now = T0
    const s: CurrentSource = {
      name: 'a',
      block: () => 'a',
      load: async () => ({ grid: { ...grid(5, 53, 21, 11, 49, () => (now === T0 ? 0.5 : 1)), from: now === T0 ? T0 : T0 + 25 * HOUR }, whole: { x: 25, y: 530, nx: 1, ny: 1 } }),
    }
    const f = new CurrentForecast({ pool, sources: [s], now: () => now })
    await f.at(53.05, 5.1, [T0])
    await f.idle()
    now = T0 + 20 * HOUR
    await f.at(53.05, 5.1, [T0])
    await f.idle()
    expect(await f.at(53.05, 5.1, [7, 8, 24, 25, 60].map((h) => T0 + h * HOUR))).toEqual([null, [0.5, 0], [0.5, 0], [1, 0], [1, 0]])
  })
  it('the places in an area: those that are there, the others are on their way', async () => {
    const s = source()
    let arrived = 0
    const f = new CurrentForecast({ pool, sources: [s], now: () => T0, onStored: () => arrived++ })
    const area = { west: 5.05, south: 53.02, east: 5.35, north: 53.08 }
    expect(await f.places(area, 1)).toEqual({ places: [], pending: true })
    await f.idle()
    const { places, pending } = await f.places(area, 1)
    expect([places.length, pending]).toEqual([2, false])
    expect((await f.places(area, 2)).places.length).toBeGreaterThan(4)
    // the weather along routes has not waited for them
    expect(arrived).toBe(0)
    expect(await f.places({ west: 8, south: 53, east: 8.5, north: 53.2 }, 1)).toEqual({ places: [], pending: false })
    expect(s.calls).toBe(1)
  })
  it('the next source when one fails, which is then left alone for a while', async () => {
    const [first, second] = [source(0.5), source(1)]
    first.down = true
    let now = T0
    const f = new CurrentForecast({ pool, sources: [first, second], now: () => now })
    await f.at(53.05, 5.1, [T0])
    await f.idle()
    expect(await f.at(53.05, 5.1, [T0])).toEqual([[1, 0]])
    second.down = true
    now += FRESH_MS + 1
    await f.at(53.05, 5.1, [T0])
    await f.idle()
    await f.at(53.05, 5.1, [T0])
    await f.idle()
    expect([first.calls, second.calls]).toEqual([2, 2])
    expect(await f.at(53.05, 5.1, [T0])).toEqual([[1, 0]])
  })
  it('Rijkswaterstaat’s server: the newest forecast in pieces of 12 hours for a block, and the hours before it', async () => {
    const asked: URL[] = []
    const s = rijkswaterstaat((async (u: string) => {
      const url = new URL(u)
      asked.push(url)
      if (url.pathname.endsWith('get_anal_times.php')) return new Response('202605312100\n202606010000\n')
      const from = url.searchParams.get('from')!
      return new Response(new Uint8Array(netcdf({ ...grid(6, 53.5, 11, 6, 13, () => 0.4, undefined, 0.1), from: Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6, 8), +from.slice(8, 10)) })))
    }) as typeof fetch)
    expect([squareAt(53.55, 6.1), squareAt(48.33, -4.6), squareAt(54.42, 10.2), squareAt(36, 25)].map((q) => s.block(q))).toEqual(['6/107', null, null, null])
    const { grid: g, whole } = await s.load('6/107', T0 + 2 * HOUR)
    const g61 = g as CurrentGrid
    expect([g61.from, g61.hours, whole]).toEqual([T0 - 12 * HOUR, 61, { x: 30, y: 535, nx: 5, ny: 5 }])
    expect(asked.map((u) => u.searchParams.get('from'))).toEqual([null, '202605311200', '202606010000', '202606011200', '202606020000', '202606021200'])
    expect(asked.slice(1, 3).map((u) => u.searchParams.get('anal'))).toEqual([null, '202606010000'])
  })
  it('a block outside Rijkswaterstaat’s model is kept as empty, not taken for a failure', async () => {
    let asked = 0
    const ask = (async (u: string) => (asked++, new Response(u.includes('anal_times') ? '202606010000\n' : 'ERROR in matroos.pl: fout in aanroep naar interpolate.pl'))) as typeof fetch
    const f = new CurrentForecast({ pool, sources: [rijkswaterstaat(ask)], now: () => T0 })
    for (let i = 0; i < 2; i++) {
      expect(await f.at(48.7, -1.5, [T0])).toBeNull()
      await f.idle()
    }
    expect(asked).toBe(2)
  })
  it('the ready-made files: only squares wholly in them, none once they are old', async () => {
    const s = readyMade((async () => new Response(new Uint8Array(grib(grid(4.55, 52.88, 5, 3, 3, () => 0.4))))) as typeof fetch)
    expect([squareAt(53.3, 5.1), squareAt(53.71, 5.1), squareAt(52.95, 4.56), squareAt(51.65, 3.1), squareAt(52.4, 4.5)].map((q) => s.block(q))).toEqual(['wadden', null, null, 'delta', null])
    expect(((await s.load('wadden', T0 + HOUR)).grid as CurrentGrid).hours).toBe(3)
    await expect(s.load('wadden', T0 + 40 * HOUR)).rejects.toThrow('old')
  })

  it('tidal constants: on their way, then kept; waited for where the answer is stored', async () => {
    let loads = 0
    let down = true
    const make = () => new TidalConstants({ pool, now: () => T0, load: (r) => loadConstants(r, (async () => (loads++, down ? new Response('', { status: 500 }) : new Response(new Uint8Array(utcef({ M2 }))))) as typeof fetch) })
    await expect(make().at(53.3, 5.1, [T0], true)).rejects.toThrow('HTTP 500')
    expect(await make().at(53.3, 5.1, [T0])).toBe('later')
    down = false
    const c = make()
    expect(await c.at(53.3, 5.1, [T0], true)).toHaveLength(1)
    expect(await c.at(48, 5.1, [T0])).toBeNull()
    const before = loads
    expect(await make().at(53.3, 5.1, [T0])).toHaveLength(1)
    expect(loads).toBe(before)
  })
})

describe('the weather with these currents', () => {
  const model: WaterCurrent = { drift: 9, set: 1 }
  const hours = Array.from({ length: 3 }, (_, i) => ({ ...weatherValues(new Date(T0 + i * HOUR), { waterCurrent: model, windSpeed: 5 }), precipitation: null }))
  const openMeteo = {
    source: 'open-meteo',
    current: async () => reading(new Date(T0), { waterCurrent: model }),
    forecast: async () => ({ hours, sun: { rise: null, set: null }, source: 'open-meteo' }),
    history: async (points) => points.map((p) => reading(p.at, { waterCurrent: model })),
    marine: async (points) => points.map(() => ({ waves: null, seaTemperature: 280, waterCurrent: model, seaLevel: 1 })),
    seaLevels: async () => ({ times: [], levels: [] }),
    wind: async () => ({ times: [], points: [] }),
    series: async (points) => ({ times: hours.map((h) => h.observedAt), points: points.map(() => hours.map((h, k) => (k === 1 ? null : h))) }),
  } satisfies WeatherService as WeatherService
  type Answer<T extends { at: (...a: never[]) => Promise<unknown> }> = Awaited<ReturnType<T['at']>>
  const weather = (forecast: Answer<CurrentForecast>, constants: Answer<TidalConstants> | Error, water: 'lake' | 'sea' | 'inland' | 'unknown' = 'sea') =>
    new CurrentWeather(openMeteo, {
      forecast: { at: async () => forecast },
      constants: { at: async (_lat, _lon, _t, wait) => { if (constants instanceof Error) { if (wait) throw constants; return 'later' } return constants } },
      water: async () => water,
    })
  const drifts = async (w: CurrentWeather) => (await w.forecast(53, 5)).hours.map((h) => h.waterCurrent?.drift ?? null)

  it('the forecast first, then the tide, then Open-Meteo', async () => {
    expect(await drifts(weather([[1, 0], [2, 0], [3, 0]], null))).toEqual([1, 2, 3])
    expect(await drifts(weather([[1, 0], null, null], [[4, 0], [5, 0], [6, 0]]))).toEqual([1, 5, 6])
    expect(await drifts(weather([[1, 0], null, null], null))).toEqual([1, 9, 9])
    expect(await drifts(weather(null, null))).toEqual([9, 9, 9])
    // Open-Meteo's is rough only where a better one has ended
    const rough = async (w: CurrentWeather) => (await w.forecast(53, 5)).hours.map((h) => h.waterCurrent?.rough ?? false)
    expect(await rough(weather([[1, 0], null, null], null))).toEqual([false, true, true])
    expect(await rough(weather([[1, 0], null, null], [[4, 0], [5, 0], [6, 0]]))).toEqual([false, false, false])
    expect(await rough(weather(null, null))).toEqual([false, false, false])
    const { waterCurrent, windSpeed } = (await weather([[0, -1]], null).current(53, 5)).values
    expect([waterCurrent!.drift, waterCurrent!.set, windSpeed]).toEqual([1, Math.PI, reading(new Date(T0), {}).values.windSpeed])
  })
  it('none on land, in a lake beside tidal water or far from the channels', async () => {
    const tide: [number, number][] = [[4, 0], [5, 0], [6, 0]]
    expect(await drifts(weather('dry', tide))).toEqual([null, null, null])
    expect(await drifts(weather(null, tide, 'lake'))).toEqual([null, null, null])
    expect(await drifts(weather(null, tide, 'inland'))).toEqual([null, null, null])
    expect(await drifts(weather(null, 'far'))).toEqual([null, null, null])
    expect(await drifts(weather(null, tide, 'unknown'))).toEqual([4, 5, 6])
  })
  it('none in the narrow Sound, not even Open-Meteo’s; beside it as elsewhere', async () => {
    const w = weather(null, null)
    const at = async (lat: number, lon: number) => (await w.forecast(lat, lon)).hours.map((h) => h.waterCurrent?.drift ?? null)
    expect(await at(55.53, 12.72)).toEqual([null, null, null]) // Drogden
    expect(await at(56.04, 12.62)).toEqual([null, null, null]) // Helsingborg
    expect(await at(55.3, 12.72)).toEqual([9, 9, 9])
    expect(await at(55.53, 13.3)).toEqual([9, 9, 9])
    expect((await w.series([{ lat: 55.53, lon: 12.72 }], 3)).points[0]!.map((h) => h && h.waterCurrent)).toEqual([null, null, null])
    expect((await w.marine([{ lat: 55.53, lon: 12.72, at: new Date(T0) }]))[0]).toMatchObject({ waterCurrent: null, seaLevel: 1 })
  })
  it('none in a lake that only Open-Meteo knows, as the middle of the IJsselmeer; its own where the water cannot be looked up', async () => {
    expect(await drifts(weather(null, null, 'lake'))).toEqual([null, null, null])
    expect(await drifts(weather(null, null, 'unknown'))).toEqual([9, 9, 9])
    const down = new CurrentWeather(openMeteo, { forecast: { at: async () => null }, constants: { at: async () => null }, water: async () => { throw new Error('down') } })
    expect(await drifts(down)).toEqual([9, 9, 9])
  })
  it('along a route, hours without a forecast stay empty', async () => {
    const { points } = await weather(null, [[4, 0], [5, 0], [6, 0]]).series([{ lat: 53, lon: 5 }], 3)
    expect(points[0]!.map((h) => h && h.waterCurrent!.drift)).toEqual([4, null, 6])
  })
  it('when better currents arrive only those are worked out again, the forecast is not asked for twice in an hour', async () => {
    let [asked, now] = [0, T0]
    let flows: Answer<CurrentForecast> = null
    const counted = { ...openMeteo, series: (...a: Parameters<typeof openMeteo.series>) => (asked++, openMeteo.series(...a)) }
    const w = new CurrentWeather(counted, { forecast: { at: async () => flows }, constants: { at: async () => null }, now: () => now })
    const first = async () => (await w.series([{ lat: 53, lon: 5 }], 3)).points[0]![0]!.waterCurrent!.drift
    expect(await first()).toBe(9)
    flows = [[1, 0], [2, 0], [3, 0]]
    expect([await first(), asked]).toEqual([1, 1])
    now += 3_600_000
    expect([await first(), asked]).toEqual([1, 2])
  })
  it('what is stored for good waits for the tidal currents', async () => {
    const down = weather(null, new Error('down'))
    await expect(down.marine([{ lat: 53, lon: 5, at: new Date(T0) }])).rejects.toThrow('down')
    expect((await down.current(53, 5)).values).toMatchObject({ waterCurrent: model, marineLater: true })
    expect((await down.history([{ lat: 53, lon: 5, at: new Date(T0) }]))[0]!.values.marineLater).toBe(true)
    expect((await weather(null, [[4, 0]]).marine([{ lat: 53, lon: 5, at: new Date(T0) }]))[0]).toMatchObject({ waterCurrent: { drift: 4 }, seaLevel: 1 })
  })
})
