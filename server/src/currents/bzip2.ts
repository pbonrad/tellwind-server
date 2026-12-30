/**
 * Unpacks a bzip2 file, which Node cannot: BSH's files come in nothing else that is simple to read. Every block's checksum is compared,
 * and other requests get their turn between blocks (0.9 MB each). Throws on anything that is not a whole bzip2 file.
 */
const BLOCK = 0x314159265359
const END = 0x177245385090
const GROUP = 50
const MOST_BITS = 20
const pause = () => new Promise<void>((go) => setImmediate(go))
const broken = () => new Error('Currents: the bzip2 file cannot be read')

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i << 24
  for (let k = 0; k < 8; k++) c = c & 0x8000_0000 ? (c << 1) ^ 0x04c1_1db7 : c << 1
  return c >>> 0
})

export async function bunzip2(file: Uint8Array, most: number): Promise<Buffer> {
  // `held`: the last `have` bits read and not yet used
  let [at, held, have] = [0, 0, 0]
  const bits = (n: number): number => {
    for (; have < n; have += 8) {
      if (at >= file.length) throw broken()
      held = ((held & 0xffff) << 8) | file[at++]!
    }
    have -= n
    return (held >>> have) & ((1 << n) - 1)
  }
  const long = (n: number) => {
    let v = 0
    for (let left = n; left > 0; left -= 8) v = v * 256 + bits(8)
    return v
  }

  const parts: Buffer[] = []
  let size = 0
  do {
    if (long(24) !== 0x42_5a68) throw broken()
    const level = bits(8) - 48
    if (level < 1 || level > 9) throw broken()
    const chain = new Uint32Array(level * 100_000)
    for (;;) {
      const kind = long(48)
      const crc = long(32)
      if (kind === END) break
      if (kind !== BLOCK) throw broken()
      const part = block(bits, chain, crc, most - size)
      size += part.length
      parts.push(part)
      await pause()
    }
    // another file may follow, from the next whole byte
    have = 0
  } while (at < file.length)
  return Buffer.concat(parts, size)
}

interface Code {
  /** The largest code of each length, and what to take off it to find its place in `symbols`. */
  limit: Int32Array
  base: Int32Array
  symbols: Uint16Array
}

function codeOf(lengths: Uint8Array): Code {
  const [limit, base] = [new Int32Array(MOST_BITS + 1).fill(-1), new Int32Array(MOST_BITS + 1)]
  const symbols = new Uint16Array(lengths.length)
  let [code, n] = [0, 0]
  for (let l = 1; l <= MOST_BITS; l++) {
    base[l] = code - n
    for (let s = 0; s < lengths.length; s++) if (lengths[s] === l) [symbols[n++], code] = [s, code + 1]
    limit[l] = code - 1
    code <<= 1
  }
  return { limit, base, symbols }
}

function block(bits: (n: number) => number, chain: Uint32Array, crc: number, most: number): Buffer {
  // "randomised" blocks: only the very first versions made them
  if (bits(1)) throw broken()
  const start = bits(8) * 65_536 + bits(16)
  const used = bits(16)
  const front: number[] = []
  for (let i = 0; i < 16; i++) {
    if (!(used & (0x8000 >> i))) continue
    const row = bits(16)
    for (let k = 0; k < 16; k++) if (row & (0x8000 >> k)) front.push(i * 16 + k)
  }
  const [groups, choices] = [bits(3), bits(15)]
  if (!front.length || groups < 2 || groups > 6 || !choices) throw broken()
  const order = Array.from({ length: groups }, (_, i) => i)
  const chosen = new Uint8Array(choices)
  for (let i = 0; i < choices; i++) {
    let k = 0
    while (bits(1)) if (++k >= groups) throw broken()
    const [g] = order.splice(k, 1) as [number]
    order.unshift(g)
    chosen[i] = g
  }
  const last = front.length + 1
  const codes = Array.from({ length: groups }, () => {
    const lengths = new Uint8Array(last + 1)
    let l = bits(5)
    for (let s = 0; s <= last; s++) {
      while (bits(1)) l += bits(1) ? -1 : 1
      if (l < 1 || l > MOST_BITS) throw broken()
      lengths[s] = l
    }
    return codeOf(lengths)
  })

  // the bytes in sorted order: Huffman codes, runs of the front byte, move to front
  const counts = new Uint32Array(256)
  let [count, run, weight, left, turn] = [0, 0, 1, 0, 0]
  let code = codes[0]!
  for (;;) {
    if (!left--) {
      if (turn >= choices) throw broken()
      code = codes[chosen[turn++]!]!
      left = GROUP - 1
    }
    let [l, v] = [1, bits(1)]
    while (v > code.limit[l]!) {
      if (++l > MOST_BITS) throw broken()
      v = (v << 1) | bits(1)
    }
    const symbol = code.symbols[v - code.base[l]!]!
    if (symbol < 2) {
      run += weight << symbol
      weight <<= 1
      if (run > chain.length) throw broken()
      continue
    }
    if (run) {
      if (count + run > chain.length) throw broken()
      chain.fill(front[0]!, count, count + run)
      counts[front[0]!]! += run
      count += run
      ;[run, weight] = [0, 1]
    }
    if (symbol === last) break
    const byte = front[symbol - 1]!
    for (let k = symbol - 1; k > 0; k--) front[k] = front[k - 1]!
    front[0] = byte
    if (count >= chain.length) throw broken()
    chain[count++] = byte
    counts[byte]!++
  }
  if (start >= count) throw broken()

  // back into the order they were in: each entry's upper bits name the next one
  for (let i = 0, sum = 0; i < 256; i++) [counts[i], sum] = [sum, sum + counts[i]!]
  for (let i = 0; i < count; i++) chain[counts[chain[i]! & 0xff]!++]! |= i << 8

  // four equal bytes are followed by how many more there are
  let out = Buffer.allocUnsafe(Math.min(most, count + (count >> 2)) + 256)
  let [n, before, same, sum] = [0, -1, 0, 0xffff_ffff]
  for (let i = 0, p = chain[start]! >>> 8; i < count; i++) {
    const entry = chain[p]!
    const byte = entry & 0xff
    p = entry >>> 8
    let times = 1
    if (same === 4) {
      times = byte
      same = 0
    } else {
      same = byte === before ? same + 1 : 1
      before = byte
    }
    if (n + times > most) throw new Error('Currents: the file is too large')
    if (n + times > out.length) out = Buffer.concat([out], out.length * 2)
    for (let k = 0; k < times; k++) {
      out[n++] = before
      sum = ((sum << 8) ^ CRC[(sum >>> 24) ^ before]!) >>> 0
    }
    if (!same) before = -1
  }
  if ((~sum >>> 0) !== crc) throw broken()
  return out.subarray(0, n)
}
