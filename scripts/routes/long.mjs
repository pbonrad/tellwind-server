/**
 * Passages too long for one suggestion (server/src/routing/rough.ts and long.ts), on public ones all over Europe (long.json): `node scripts/routes/long.mjs
 * [<name> …] [--exact] [--at-once 3]`. Shows the rough way and where it is split; with `--exact` works out the route as the app does, and those with `control`, which fit
 * in one search, that way too, to compare. Pictures and numbers go to `.route-check/long/`: look at them after a change of `ROUGH` in rules.ts. Tiles as in check.mjs.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { all, CACHE, read, soundings, source } from './tiles.mjs'

const NM = 1852
const OUT = new URL('long/', CACHE)
const PASSAGES = new URL('long.json', import.meta.url)

const { distances } = await source('geo/line.ts')
const { planLong } = await source('routing/rough.ts')
const { longRoute } = await source('routing/long.ts')
const { suggestRoutes } = await source('routing/suggest.ts')
const { decodeDepths, DRYING, UNKNOWN } = await source('seascape/tiles.ts')
const { mercatorX, mercatorY } = await source('geo/tiles.ts')

const seamap = (ids, zoom) => all(ids, (t) => `seamap/${zoom}/${t.x}/${t.y}.pbf`)
const tiles = {
  depths: (z, ids) => all(ids, (t) => `seascape/${z}/${t.x}/${t.y}.webp`),
  coverage: (ids) => all(ids, (t) => `seascape/coverage/8/${t.x}/${t.y}.pbf`),
  soundings,
}
const nm = (m) => +(m / NM).toFixed(1)

/** One search, in a thread of its own as in the app, at most so many at a time. */
function searches(boat, atOnce) {
  let running = 0
  const queue = []
  const next = () => {
    while (running < atOnce && queue.length) {
      const { ask, resolve, reject } = queue.shift()
      running++
      const worker = new Worker(new URL(import.meta.url), { workerData: { ask, boat } })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => (running--, next()))
    }
  }
  return (...ask) => new Promise((resolve, reject) => (queue.push({ ask, resolve, reject }), next()))
}

/** A picture of it, 2 × 2 or more overview pixels each: land grey, falling dry or shallow green, under 10 m blue, the rough way orange, the route black, in one search blue, spots red. */
async function picture(lines, spots) {
  const size = 2 ** 8 * 512
  const all = lines.flatMap(([l]) => l).map(([lon, lat]) => [mercatorX(lon, size), mercatorY(lat, size)])
  const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])]
  const [x0, y0] = [Math.floor(Math.min(...xs) - 150), Math.floor(Math.min(...ys) - 150)]
  const [x1, y1] = [Math.max(...xs) + 150, Math.max(...ys) + 150]
  const scale = Math.max(1, Math.ceil(Math.max(x1 - x0, y1 - y0) / 1400))
  const [w, h] = [Math.floor((x1 - x0) / scale), Math.floor((y1 - y0) / scale)]
  const rgb = Buffer.alloc(w * h * 3, 235)
  const paint = (x, y, c) => x >= 0 && y >= 0 && x < w && y < h && rgb.set(c, (y * w + x) * 3)
  const ids = []
  for (let y = Math.floor(y0 / 512); y * 512 < y1; y++) for (let x = Math.floor(x0 / 512); x * 512 < x1; x++) ids.push({ x, y })
  for (const t of await tiles.depths(8, ids)) {
    const pixels = t.data && (await decodeDepths(t.data))
    if (!pixels) continue
    for (let y = 0; y < h; y++) {
      const py = y0 + y * scale - t.y * 512
      if (py < 0 || py >= 512) continue
      for (let x = 0; x < w; x++) {
        const px = x0 + x * scale - t.x * 512
        if (px < 0 || px >= 512) continue
        const d = pixels[py * 512 + px]
        paint(x, y, d >= DRYING ? [205, 200, 180] : d === UNKNOWN ? [225, 215, 235] : d < 200 ? [150, 200, 160] : d < 1000 ? [150, 195, 230] : [225, 240, 250])
      }
    }
  }
  const at = ([lon, lat]) => [(mercatorX(lon, size) - x0) / scale, (mercatorY(lat, size) - y0) / scale]
  const dot = ([x, y], r, c) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.hypot(dx, dy) <= r) paint(Math.round(x) + dx, Math.round(y) + dy, c)
  }
  for (const [line, c] of lines) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [at(line[i - 1]), at(line[i])]
      const steps = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))) + 1
      for (let s = 0; s <= steps; s++) dot([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps], 1, c)
    }
  }
  for (const s of spots) dot(at(s), 6, [210, 20, 20])
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([0]), rgb.subarray(y * w * 3, (y + 1) * w * 3)])))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

async function passage(name, exact, atOnce) {
  const { from, to, draft = 1.8, airHeight = 17, beam = 3.8, control = false } = read(PASSAGES)[name]
  const started = performance.now()
  const seconds = () => +((performance.now() - started) / 1000).toFixed(1)
  const plan = await planLong(from, to, { tiles, seamap, draft })
  const out = { name, planned: seconds() }
  if (!plan) return { ...out, status: 'no spots' }
  Object.assign(out, { status: `${plan.spots.length + 1} parts`, rough: nm(distances(plan.line).at(-1)), spots: plan.spots })
  const lines = [[plan.line, [240, 140, 20]]]
  if (exact) {
    const search = searches({ draft, airHeight, beam }, atOnce)
    const steps = []
    const found = await longRoute(from, to, { plan: async () => plan, search, progress: (p) => p.done === p.of && steps.push(`${p.step} after ${seconds()} s`) })
    const route = found.routes?.[0]
    Object.assign(out, { found: found.status, moved: found.moved, length: route && nm(route.length), steps, seconds: seconds(), line: route?.line })
    const whole = control ? (await search(from, to)).routes?.[0] : null
    if (whole) lines.push([whole.line, [30, 80, 220]])
    if (whole) out.whole = nm(whole.length)
    if (route) lines.push([route.line, [0, 0, 0]])
  }
  writeFileSync(new URL(`${name}.png`, OUT), await picture(lines, plan.spots))
  return out
}

if (!isMainThread) {
  const { ask, boat, name, exact, atOnce } = workerData
  parentPort.postMessage(ask ? await suggestRoutes(...ask, { ...boat, tiles, seamap: (ids) => seamap(ids, 14), waterways: (ids) => seamap(ids, 11) }) : await passage(name, exact, atOnce))
} else {
  const args = process.argv.slice(2).filter((a) => a !== '--')
  const atOnce = args.includes('--at-once') ? Number(args.splice(args.indexOf('--at-once'), 2)[1]) : 3
  const exact = args.includes('--exact')
  const known = Object.keys(read(PASSAGES))
  const asked = args.filter((a) => !a.startsWith('--'))
  const odd = asked.find((n) => !known.includes(n))
  if (odd) throw new Error(`Unknown passage ${odd}; known: ${known.join(', ')}`)
  mkdirSync(OUT, { recursive: true })
  const queue = asked.length ? asked : known
  const next = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const r = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { name, exact, atOnce } })
        worker.once('message', resolve)
        worker.once('error', reject)
      }).catch((err) => ({ name, status: `failed: ${err.message}` }))
      writeFileSync(new URL(`${name}.json`, OUT), JSON.stringify(r))
      console.log(`${name.padEnd(32)} ${r.status}${r.rough ? `, rough ${r.rough} nm in ${r.planned} s` : ''}${r.found ? `; ${r.found}, ${r.length ?? '–'} nm in ${r.seconds} s${r.whole ? ` (in one: ${r.whole} nm)` : ''}` : ''}`)
    }
  }
  await Promise.all(Array.from({ length: exact ? 1 : 4 }, next))
}
