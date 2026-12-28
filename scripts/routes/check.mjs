/**
 * Suggested routes against known good ones (2026-12-25): `npm run check:routes [-- <name> …] [-- --accept]`. Every change of
 * the search (server/src/routing/, server/src/seamap/) has to leave them as they are, or to change them for the better on
 * purpose: look at the line, then `--accept` it. Not in CI: it needs 60 MB of map and depth tiles, fetched once and kept in
 * `.route-check/` (gitignored), so that a change of the map changes nothing here. Public passages only, never the owner's.
 */
import { availableParallelism } from 'node:os'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { deflateSync, inflateSync } from 'node:zlib'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

const ROOT = new URL('../../', import.meta.url)
const CACHE = new URL('.route-check/', ROOT)
const EXPECTED = new URL('expected.json', import.meta.url)
const TILES = 'https://tiles.openwaters.io'
const read = (url) => JSON.parse(readFileSync(url, 'utf8'))
const source = (path) => import(new URL(`server/src/${path}`, ROOT).href)
const METRES = 111_320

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
async function all(ids, path) {
  const out = []
  for (let i = 0; i < ids.length; i += 8) out.push(...(await Promise.all(ids.slice(i, i + 8).map(async (t) => ({ ...t, data: await tile(path(t)) })))))
  return out
}

/** Official soundings (server/src/soundings/), kept the same way. */
let official
async function soundings(ids) {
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

async function suggest(name) {
  const { suggestRoutes } = await source('routing/suggest.ts')
  const { Depths, stretches } = await source('seascape/along.ts')
  const { landAlong } = await source('seamap/land.ts')
  const { tilesAlong } = await source('geo/tiles.ts')
  const { from, to, draft = 1.8, airHeight = 17, beam = 3.8, closed = [], back = false } = read(new URL('routes.json', import.meta.url))[name]
  // `closed`: out of service, whatever the register says today
  const out = { effect: 'noService', from: new Date(0), until: null }
  const objects = read(new URL('register.json', CACHE)).map((o) => (closed.includes(`${o.source}:${o.ref}`) ? { ...o, closure: out } : o))
  const seamap = (ids) => all(ids, (t) => `seamap/14/${t.x}/${t.y}.pbf`)
  const tiles = {
    depths: (z, ids) => all(ids, (t) => `seascape/${z}/${t.x}/${t.y}.webp`),
    coverage: (ids) => all(ids, (t) => `seascape/coverage/8/${t.x}/${t.y}.pbf`),
    soundings,
  }
  const run = (a, b) =>
    suggestRoutes(a, b, {
      tiles, seamap, draft, airHeight, beam,
      waterways: (ids) => all(ids, (t) => `seamap/11/${t.x}/${t.y}.pbf`),
      register: async ([w, s, e, n]) => objects.filter(({ position: [x, y] }) => x >= w && x <= e && y >= s && y <= n),
    })
  const started = performance.now()
  const found = await run(from, to)
  const seconds = (performance.now() - started) / 1000
  const routes = []
  for (const r of found.routes ?? []) {
    const along = stretches(await new Depths(tiles, seamap).along(r.line), draft).stretches
    const sum = (kind) => Math.round(along.reduce((m, d) => (d.kind === kind ? m + d.to - d.from : m), 0))
    const beside = await seamap(tilesAlong(r.line, 150, 14))
    const land = landAlong(r.line, beside)
    const wide = await seamap(tilesAlong(r.line, 1600, 14))
    const broken = await brokenOn(r.line, beside, wide)
    const outside = await outsideOn(r.line, wide)
    routes.push({
      kind: r.kind, nm: +(r.length / 1852).toFixed(2), rocks: r.clearOfRocks, prohibited: r.prohibited,
      shallow: sum('shallow'), tight: sum('tight'), land: Math.round(land.reduce((m, l) => m + l.to - l.from, 0)),
      locks: r.passed?.locks.map((l) => l.name) ?? null,
      bridges: r.passed?.bridges.map((b) => `${b.name} (${b.verdict})`) ?? null,
      ...(broken ? { broken } : {}), ...(outside.length ? { outside } : {}),
      line: r.line.map((p) => p.map((v) => +v.toFixed(6))),
    })
  }
  if (back) {
    const other = await run(to, from)
    const same = JSON.stringify(other.routes?.map((r) => r.line.toReversed())) === JSON.stringify(found.routes?.map((r) => r.line))
    if (!same && routes.length) routes[0].broken = { ...routes[0].broken, back: 'another line on the way back' }
  }
  // what the way goes round, and how much longer it is
  const { detour } = found
  return { seconds, result: { status: found.status, ...(detour ? { detour: { nm: +(detour.longer / 1852).toFixed(2), by: detour.blockers.map((b) => b.name) } } : {}), routes } }
}

/** Where a line crosses a row of red-white or green-white buoys for pleasure craft out and back within a mile (m from its start), and how near it comes to such buoys. */
async function sportOn(line, tiles) {
  const { sportBuoysIn, sportRowsIn } = await source('seamap/sport.ts')
  const { distances, nearestOn } = await source('geo/line.ts')
  const along = distances(line)
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const touched = sportBuoysIn(tiles, 14).map(({ place }) => Math.min(...line.slice(1).map((b, k) => nearestOn(line[k], b, place).off))).filter((m) => m < 20).map(Math.round)
  const hops = sportRowsIn(tiles, 14).sides.flatMap(({ sport }) => {
    const at = sport.flatMap(([p, q]) => line.slice(1).flatMap((b, k) => {
      const [u, v] = [side(p, q, line[k]), side(p, q, b)]
      return u * v < 0 && side(line[k], b, p) * side(line[k], b, q) < 0 ? [along[k] + ((along[k + 1] - along[k]) * u) / (u - v)] : []
    })).sort((a, b) => a - b)
    return at.filter((x, k) => k && x - at[k - 1] < 1852).map(Math.round)
  })
  return { hops, touched }
}

/** Red and green buoys a line passes outside of, between others of their row it passes on the fairway's side: a corner cut (owner, 2026-12-28, Texelstroom). Only fairways more than 300 m wide. Some are right, as into a harbour behind the row: a difference is reported, not a rule broken. */
async function outsideOn(line, tiles) {
  const { rowOf } = await source('seamap/sport.ts')
  const { lateralsIn, oppositeOf } = await source('seamap/channels.ts')
  const { distances, nearestOn, perDegree } = await source('geo/line.ts')
  const along = distances(line)
  const [latM, lonM] = perDegree(line[0][1])
  const marks = lateralsIn(tiles)
  const known = new Map(marks.flatMap((m) => {
    let near = { off: 600 }
    line.slice(1).forEach((b, k) => {
      const { off, t } = nearestOn(line[k], b, m.place)
      if (off < near.off) near = { off, k, t }
    })
    if (near.k === undefined) return []
    // across a wide fairway; corners of narrow channels may be cut (owner, 2026-12-24)
    const across = marks.filter((o) => o.side !== m.side && distances([o.place, m.place])[1] < 1500)
    if (!across.length || oppositeOf(m, across)) return []
    const [a, b] = [line[near.k], line[near.k + 1]]
    const way = (p) => [(p[0] - m.place[0]) * lonM, (p[1] - m.place[1]) * latM]
    const u = way([a[0] + (b[0] - a[0]) * near.t, a[1] + (b[1] - a[1]) * near.t])
    // one on the line's side as well: another fairway's, or this one's
    const outside = across.every((o) => u[0] * way(o.place)[0] + u[1] * way(o.place)[1] < 0)
    return [[m.place, { m, at: along[near.k] + (along[near.k + 1] - along[near.k]) * near.t, outside, say: `${m.side === 'port' ? 'red' : 'green'} ${m.place.map((v) => v.toFixed(4)).join()} ${Math.round(near.off)} m` }]]
  }))
  const pairs = ['port', 'starboard'].flatMap((s) => rowOf([...known.values()].filter(({ m }) => m.side === s).map(({ m }) => m.place), 2000))
  const beside = (p) => pairs.flatMap(([a, b]) => (a === p ? [b] : b === p ? [a] : [])).filter((o) => known.has(o))
  return [...known].flatMap(([place, { at, outside, say }]) => {
    if (!outside) return []
    // on along the row while it stays outside
    const seen = new Set([place])
    const ends = []
    for (const p of seen) for (const o of beside(p)) if (known.get(o).outside) seen.add(o)
    else ends.push(known.get(o).at)
    return ends.some((e) => e < at) && ends.some((e) => e > at) ? [say] : []
  })
}

/** Rules of the marks a line breaks, whatever is expected of it: isolated danger marks closer than rocks are kept (m), rows of buoys for pleasure craft crossed out and back, and such buoys touched (`sportOn`). */
async function brokenOn(line, tiles, wide) {
  const { isolatedIn } = await source('seamap/channels.ts')
  const { nearestOn } = await source('geo/line.ts')
  const off = (p) => Math.min(...line.slice(1).map((b, k) => nearestOn(line[k], b, p).off))
  const isolated = [...new Set(isolatedIn(tiles).map(off).filter((m) => m < 95).map(Math.round))].sort((a, b) => a - b)
  const found = Object.entries({ isolated, ...(await sportOn(line, wide)) }).filter(([, v]) => v.length)
  return found.length ? Object.fromEntries(found) : null
}

/** How far two lines lie apart at most (m), and where. */
function apart(a, b) {
  let most = { off: 0, at: a[0] }
  for (const [points, line] of [[a, b], [b, a]]) {
    for (const p of points) {
      const k = Math.cos((p[1] * Math.PI) / 180)
      let near = Infinity
      for (let i = 1; i < line.length; i++) {
        const [ax, ay] = [(line[i - 1][0] - p[0]) * k, line[i - 1][1] - p[1]]
        const [dx, dy] = [(line[i][0] - p[0]) * k - ax, line[i][1] - p[1] - ay]
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)))
        near = Math.min(near, Math.hypot(ax + t * dx, ay + t * dy) * METRES)
      }
      if (near > most.off) most = { off: near, at: p }
    }
  }
  return most
}

/** What is different, in words; none: the same to the last point. */
function differences(was, is) {
  if (!was) return ['new']
  if (JSON.stringify(was) === JSON.stringify(is)) return []
  if (was.status !== is.status || was.routes.length !== is.routes.length) return [`${was.status}, ${was.routes.length} routes → ${is.status}, ${is.routes.length}`]
  const why = JSON.stringify(was.detour) === JSON.stringify(is.detour) ? [] : [`detour ${JSON.stringify(was.detour)} → ${JSON.stringify(is.detour)}`]
  return why.concat(is.routes.flatMap((r, i) => {
    const old = was.routes[i]
    const { off, at } = apart(old.line, r.line)
    return [
      `${r.kind}: ${Math.round(off)} m apart${off >= 1 ? ` at ${at[1]}, ${at[0]}` : ''}, points ${old.line.length} → ${r.line.length}`,
      ...['nm', 'rocks', 'prohibited', 'shallow', 'tight', 'land', 'locks', 'bridges', 'broken', 'outside'].flatMap((k) => (JSON.stringify(old[k]) === JSON.stringify(r[k]) ? [] : [`${k} ${JSON.stringify(old[k])} → ${JSON.stringify(r[k])}`])),
    ]
  }))
}

if (!isMainThread) {
  parentPort.postMessage(await suggest(workerData))
} else {
  const args = process.argv.slice(2).filter((a) => a !== '--')
  const accept = args.includes('--accept')
  const known = Object.keys(read(new URL('routes.json', import.meta.url)))
  const asked = args.filter((a) => !a.startsWith('--'))
  const names = asked.length ? asked : known
  const odd = names.find((n) => !known.includes(n))
  if (odd) throw new Error(`Unknown route ${odd}; known: ${known.join(', ')}`)
  mkdirSync(CACHE, { recursive: true })
  try {
    read(new URL('register.json', CACHE))
  } catch {
    const { netherlands } = await source('registers/netherlands.ts')
    writeFileSync(new URL('register.json', CACHE), JSON.stringify(await netherlands().objects()))
  }
  let expected = {}
  try {
    expected = read(EXPECTED)
  } catch {
    // the first run
  }
  // the longest first, so that none is left to run by itself at the end
  const routes = read(new URL('routes.json', import.meta.url))
  const far = (n) => Math.hypot(routes[n].to[0] - routes[n].from[0], routes[n].to[1] - routes[n].from[1])
  const queue = [...names].sort((a, b) => far(b) - far(a))
  const done = {}
  let changed = 0
  let total = 0
  const next = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const { seconds, result } = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: name })
        worker.once('message', resolve)
        worker.once('error', reject)
      })
      done[name] = result
      total += seconds
      const diff = differences(expected[name], result)
      if (diff.length) changed++
      console.log(`${diff.length ? '✗' : '✓'} ${name.padEnd(22)} ${seconds.toFixed(1).padStart(5)} s  ${result.status}, ${result.routes.map((r) => `${r.nm} nm, ${r.line.length} points`).join(' | ')}${result.routes.map((r) => (r.broken ? `\n    ! ${r.kind} breaks ${JSON.stringify(r.broken)}` : '')).join('')}${diff.map((d) => `\n    ${d}`).join('')}`)
    }
  }
  // each takes up to 350 MB and a core: two stay free
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, availableParallelism() - 2)) }, next))
  console.log(`${names.length - changed} of ${names.length} as expected, ${total.toFixed(0)} s of searching`)
  // for a look at the lines before they are accepted
  writeFileSync(new URL('last.json', CACHE), JSON.stringify(done))
  if (accept) {
    const all = { ...expected, ...done }
    writeFileSync(EXPECTED, `{\n${known.filter((n) => all[n]).map((n) => `${JSON.stringify(n)}: ${JSON.stringify(all[n])}`).join(',\n')}\n}\n`)
    console.log('Accepted.')
  } else if (changed) process.exitCode = 1
}
