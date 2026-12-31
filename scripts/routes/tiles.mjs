/** Map and depth tiles for the route scripts (check.mjs, long.mjs): fetched once and kept in `.route-check/` (gitignored). */
import { readFileSync, writeFileSync } from 'node:fs'
import { deflateSync, inflateSync } from 'node:zlib'

const ROOT = new URL('../../', import.meta.url)
export const CACHE = new URL('.route-check/', ROOT)
const TILES = 'https://tiles.openwaters.io'
export const read = (url) => JSON.parse(readFileSync(url, 'utf8'))
export const source = (path) => import(new URL(`server/src/${path}`, ROOT).href)

/** From the file kept, else fetched once; empty: there is no such tile. */
async function tile(path) {
  const file = new URL(path.replaceAll('/', '-'), CACHE)
  let data
  try {
    data = readFileSync(file)
  } catch {
    const res = await fetch(`${TILES}/${path}`, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok && res.status !== 404 && res.status !== 204) throw new Error(`${path}: HTTP ${res.status}`)
    data = res.status === 200 ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0)
    writeFileSync(file, data)
  }
  return data.length ? new Uint8Array(data) : null
}
export async function all(ids, path) {
  const out = []
  for (let i = 0; i < ids.length; i += 8) out.push(...(await Promise.all(ids.slice(i, i + 8).map(async (t) => ({ ...t, data: await tile(path(t)) })))))
  return out
}

/** Official soundings (server/src/soundings/), kept the same way. */
let official
export async function soundings(ids) {
  official ??= (await source('soundings/netherlands.ts')).netherlandsSoundings()
  const { shallowest } = await source('soundings/soundings.ts')
  const unpack = (data) => new Int16Array(new Uint8Array(inflateSync(data)).buffer)
  const found = new Map()
  const files = new Map()
  for (const { x, y } of ids) {
    if (!official.covers(11, x, y)) continue
    const file = new URL(`soundings-looks-11-${x}-${y}.bin`, CACHE)
    let data
    try {
      data = readFileSync(file)
    } catch {
      const pixels = await official.tile(11, x, y)
      data = pixels ? deflateSync(Buffer.from(pixels.buffer), { level: 1 }) : Buffer.alloc(0)
      writeFileSync(file, data)
    }
    if (!data.length) continue
    found.set(`${x}/${y}`, shallowest(unpack(data)))
    files.set(`${x}/${y}`, file)
  }
  const looks = async (key) => (files.has(key) ? unpack(readFileSync(files.get(key))) : null)
  return { tiles: found, looks, complete: true }
}
