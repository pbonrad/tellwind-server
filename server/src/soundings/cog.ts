import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import { VERSION } from '../version.ts'

/**
 * Reads parts of a cloud-optimised GeoTIFF over HTTP (0.36.0): a file of 1.5 GB of which a route needs some 100 KB. Only
 * what such files of soundings are: little endian, one band of 32 bit floats in deflated blocks, north up. One of its smaller
 * copies is read, its cells `cell` metres wide.
 */
const unzip = promisify(inflate)
const HEAD = 65_536
const TIMEOUT_MS = 20_000
/** Blocks closer together than this in the file are fetched at once. */
const GAP = 65_536
/** Unpacked blocks kept, 1 MB each: tiles beside each other share them. */
const KEPT = 48
const TAG = { width: 256, height: 257, compression: 259, blockWidth: 322, blockHeight: 323, offsets: 324, counts: 325, predictor: 317, format: 339, scale: 33_550, tiepoint: 33_922, nodata: 42_113 }
const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 12: 8, 16: 8 }

export type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

interface Level {
  width: number
  height: number
  block: number
  offsets: number[]
  counts: number[]
}

export class Cog {
  readonly #url: string
  readonly #fetch: Fetch
  readonly #tag: string | null
  readonly #level: Level
  /** The size of a block without any values, as most are. */
  readonly #nothing: number
  readonly #nodata: number
  readonly #blocks = new Map<number, Promise<Float32Array | null>>()
  /** Its corner in the northwest, and a cell's size (m). */
  readonly west: number
  readonly north: number
  readonly cell: number

  private constructor(url: string, get: Fetch, tag: string | null, level: Level, place: { west: number; north: number; cell: number }, nodata: number) {
    this.#url = url
    this.#fetch = get
    this.#tag = tag
    this.#level = level
    this.#nothing = level.counts.reduce((a, b) => Math.min(a, b), Infinity)
    this.#nodata = nodata
    this.west = place.west
    this.north = place.north
    this.cell = place.cell
  }

  get east(): number {
    return this.west + this.#level.width * this.cell
  }

  get south(): number {
    return this.north - this.#level.height * this.cell
  }

  /** null: there is no such file. */
  static async open(url: string, cell: number, get: Fetch = fetch): Promise<Cog | null> {
    const first = await range(get, url, 0, HEAD, null)
    if (!first) return null
    const { tag } = first
    const parts = [{ from: 0, bytes: first.bytes }]
    /** Its contents lie close together: read in larger parts. */
    const read = async (at: number, length: number): Promise<Buffer> => {
      let part = parts.find((p) => at >= p.from && at + length <= p.from + p.bytes.length)
      if (!part) parts.push((part = { from: at, bytes: (await range(get, url, at, Math.max(length, HEAD), tag))!.bytes }))
      if (at + length > part.from + part.bytes.length) throw new Error('Soundings: the file ends too soon')
      return part.bytes.subarray(at - part.from, at - part.from + length)
    }
    const head = first.bytes
    if (head.toString('latin1', 0, 2) !== 'II' || head.readUInt16LE(2) !== 43) throw new Error('Soundings: not the kind of file expected')
    const levels: { width: number; of: (tag: number) => Promise<number[]>; text: (tag: number) => Promise<string> }[] = []
    for (let at = Number(head.readBigUInt64LE(8)); at && levels.length < 20; ) {
      const count = Number((await read(at, 8)).readBigUInt64LE(0))
      if (count > 100) throw new Error('Soundings: not the kind of file expected')
      const directory = await read(at + 8, count * 20 + 8)
      const entries = new Map<number, { type: number; count: number; field: number }>()
      for (let i = 0; i < count; i++) entries.set(directory.readUInt16LE(i * 20), { type: directory.readUInt16LE(i * 20 + 2), count: Number(directory.readBigUInt64LE(i * 20 + 4)), field: i * 20 + 12 })
      const raw = async (tag: number) => {
        const e = entries.get(tag)
        if (!e) return null
        const size = SIZES[e.type] ?? 0
        const bytes = e.count * size <= 8 ? directory.subarray(e.field, e.field + 8) : await read(Number(directory.readBigUInt64LE(e.field)), e.count * size)
        return { ...e, bytes, size }
      }
      const of = async (tag: number): Promise<number[]> => {
        const v = await raw(tag)
        if (!v) return []
        return Array.from({ length: v.count }, (_, i) => {
          const p = i * v.size
          if (v.type === 12) return v.bytes.readDoubleLE(p)
          return v.size === 8 ? Number(v.bytes.readBigUInt64LE(p)) : v.size === 4 ? v.bytes.readUInt32LE(p) : v.size === 2 ? v.bytes.readUInt16LE(p) : v.bytes[p]!
        })
      }
      levels.push({ width: (await of(TAG.width))[0]!, of, text: async (tag) => (await raw(tag))?.bytes.toString('latin1').replace(/\0.*$/s, '') ?? '' })
      at = Number(directory.readBigUInt64LE(count * 20))
    }
    const [whole] = levels
    const [scale] = await whole!.of(TAG.scale)
    const tie = await whole!.of(TAG.tiepoint)
    const level = levels.reduce((best, l) => (Math.abs(Math.log((scale! * whole!.width) / l.width / cell)) < Math.abs(Math.log((scale! * whole!.width) / best.width / cell)) ? l : best))
    const one = async (tag: number, otherwise: number) => (await level.of(tag))[0] ?? otherwise
    const [compression, predictor, format, block, blockHeight, height] = [await one(TAG.compression, 1), await one(TAG.predictor, 1), await one(TAG.format, 1), await one(TAG.blockWidth, 0), await one(TAG.blockHeight, 0), await one(TAG.height, 0)]
    if (!scale || tie.length < 6 || compression !== 8 || predictor !== 1 || format !== 3 || !block || block !== blockHeight) throw new Error('Soundings: not the kind of file expected')
    const [offsets, counts] = [await level.of(TAG.offsets), await level.of(TAG.counts)]
    return new Cog(url, get, tag, { width: level.width, height, block, offsets, counts }, { west: tie[3]!, north: tie[4]!, cell: (scale * whole!.width) / level.width }, Number((await whole!.text(TAG.nodata)) || Number.NaN))
  }

  /** The values in a box (the file's own metres): a function of a place, null where there is none. */
  async within(west: number, south: number, east: number, north: number): Promise<((x: number, y: number) => number | null) | null> {
    const { width, height, block } = this.#level
    const columns = Math.ceil(width / block)
    const across = (v: number, n: number) => Math.max(0, Math.min(Math.ceil(n / block) - 1, Math.floor(v / this.cell / block)))
    if (east <= this.west || west >= this.east || north <= this.south || south >= this.north) return null
    const wanted: number[] = []
    for (let y = across(this.north - north, height); y <= across(this.north - south, height); y++) {
      for (let x = across(west - this.west, width); x <= across(east - this.west, width); x++) if (this.#level.counts[y * columns + x]! > this.#nothing) wanted.push(y * columns + x)
    }
    if (!wanted.length) return null
    const blocks = await this.#load(wanted)
    return (x, y) => {
      const [cx, cy] = [Math.floor((x - this.west) / this.cell), Math.floor((this.north - y) / this.cell)]
      if (cx < 0 || cy < 0 || cx >= width || cy >= height) return null
      const values = blocks.get(Math.floor(cy / block) * columns + Math.floor(cx / block))
      const v = values?.[(cy % block) * block + (cx % block)]
      return v === undefined || v === this.#nodata || !(Math.abs(v) < 10_000) ? null : v
    }
  }

  async #load(wanted: number[]): Promise<Map<number, Float32Array | null>> {
    const { offsets, counts, block } = this.#level
    const missing = wanted.filter((b) => !this.#blocks.has(b)).sort((a, b) => offsets[a]! - offsets[b]!)
    for (let i = 0; i < missing.length; ) {
      let j = i
      const end = (k: number) => offsets[missing[k]!]! + counts[missing[k]!]!
      while (j + 1 < missing.length && offsets[missing[j + 1]!]! - end(j) < GAP) j++
      const start = offsets[missing[i]!]!
      const part = range(this.#fetch, this.#url, start, end(j) - start, this.#tag)
      for (const b of missing.slice(i, j + 1)) {
        const values = part.then(async (p) => {
          const bytes = await unzip(p!.bytes.subarray(offsets[b]! - start, offsets[b]! - start + counts[b]!), { maxOutputLength: block * block * 4 })
          return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        })
        // not kept once failed: asked for again next time
        values.catch(() => this.#blocks.delete(b))
        this.#blocks.set(b, values)
      }
      i = j + 1
    }
    const out = new Map(await Promise.all(wanted.map(async (b) => [b, await this.#blocks.get(b)!] as const)))
    for (const b of this.#blocks.keys()) {
      if (this.#blocks.size <= KEPT) break
      this.#blocks.delete(b)
    }
    return out
  }
}

/** Some of a file's bytes; null: there is no such file. Never the whole of it, and never a mix of an old and a new one. */
async function range(get: Fetch, url: string, at: number, length: number, tag: string | null): Promise<{ bytes: Buffer; tag: string | null } | null> {
  const res = await get(url, {
    headers: { Range: `bytes=${at}-${at + length - 1}`, 'User-Agent': `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)`, ...(tag ? { 'If-Match': tag } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.status !== 206) {
    await res.body?.cancel()
    if (res.status === 404) return null
    throw new Error(`Soundings: HTTP ${res.status}`)
  }
  const now = res.headers.get('etag')
  if (tag && now !== tag) {
    await res.body?.cancel()
    throw new Error('Soundings: the file has changed')
  }
  return { bytes: Buffer.from(await res.arrayBuffer()), tag: now }
}
