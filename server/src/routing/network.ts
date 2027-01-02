import FlatQueue from 'flatqueue'
import { distances, nearestOn, perDegree } from '../geo/line.ts'

/**
 * The fairway network (owner, 2027-01-02): the fairways known by their marks as roads with junctions, laid over a route that is otherwise finished. The cheapest mix of both:
 * along a fairway wherever that is not clearly longer, over open water (the line found) between them. What lies far from any fairway stays as it was.
 */
export interface Road {
  line: [number, number][]
  half: number[]
}
/** From one mark to the next of a row, or from a mark outwards. */
export type Row = [[number, number], [number, number]]
export interface RoadRules {
  /** A metre in a fairway costs so much less. */
  less: number
  /** Along the fairways' middle with every corner. */
  exact?: boolean
  /** From the line to a fairway over at most so much open water (m). */
  reach: number
  /** On top for every change between the line and a fairway (m). */
  change: number
  /** On top for a row of marks crossed (m). */
  row: number
  /** On top for passing beside a pair of marks (m). */
  wing: number
}
type Q = [number, number]
const part = (a: Q, b: Q, t: number): Q => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

/** `costOf`: what a place costs for each metre, 0: closed. Returns null where nothing is to be changed. */
export function ontoRoads(line: Q[], roads: Road[], rows: [Q, Q][], wings: [Q, Q][], costOf: (p: Q) => number, wall: (a: Q, b: Q) => boolean, rules: RoadRules): Q[] | null {
  const { less, reach, change, row, wing } = rules
  const [latM, lonM] = perDegree(line[0]![1])
  const metres = (a: Q, b: Q) => Math.hypot((a[0] - b[0]) * lonM, (a[1] - b[1]) * latM)
  const cutUp = (l: Q[], step: number) => l.flatMap((b, k) => {
    if (!k) return [b]
    const a = l[k - 1]!, n = Math.max(1, Math.ceil(metres(a, b) / step))
    return Array.from({ length: n }, (_, i) => part(a, b, (i + 1) / n))
  })
  // rows by squares of about 1 km
  const S = 1000, key = (x: number, y: number) => `${x}/${y}`, squares = new Map<string, [Q, Q][]>()
  const boxOf = (a: Q, b: Q) => [Math.min(a[0], b[0]) * lonM, Math.min(a[1], b[1]) * latM, Math.max(a[0], b[0]) * lonM, Math.max(a[1], b[1]) * latM].map((v) => Math.floor(v / S)) as [number, number, number, number]
  const put = <T,>(map: Map<string, T[]>, [x0, y0, x1, y1]: [number, number, number, number], it: T) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) map.set(key(x, y), [...(map.get(key(x, y)) ?? []), it])
  }
  const isWing = new Set(wings)
  for (const r of [...rows, ...wings]) put(squares, boxOf(...r), r)
  const side = (a: Q, b: Q, c: Q) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const crossings = (a: Q, b: Q) => {
    const [x0, y0, x1, y1] = boxOf(a, b), seen = new Set<[Q, Q]>()
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const r of squares.get(key(x, y)) ?? []) if (!seen.has(r) && side(a, b, r[0]) * side(a, b, r[1]) < 0 && side(r[0], r[1], a) * side(r[0], r[1], b) < 0) seen.add(r)
    let sum = 0
    for (const r of seen) sum += isWing.has(r) ? wing : row
    return sum
  }
  /** Over open water, by what it costs; Infinity: closed. */
  const over = (a: Q, b: Q): number => {
    const m = metres(a, b), n = Math.max(1, Math.ceil(m / 25))
    let sum = 0
    for (let k = 0; k <= n; k++) {
      const c = costOf(part(a, b, k / n))
      if (!c) return Infinity
      sum += Math.max(1, c)
    }
    if (wall(a, b)) return Infinity
    return (sum / (n + 1)) * m + crossings(a, b)
  }
  const box = line.reduce((q, p) => [Math.min(q[0]!, p[0]), Math.min(q[1]!, p[1]), Math.max(q[2]!, p[0]), Math.max(q[3]!, p[1])], [Infinity, Infinity, -Infinity, -Infinity])
  const near = roads.filter((r) => r.line.some((p) => p[0] > box[0]! - 4000 / lonM && p[0] < box[2]! + 4000 / lonM && p[1] > box[1]! - 4000 / latM && p[1] < box[3]! + 4000 / latM))
  if (!near.length) return null
  const legs = near.flatMap((r) => r.half.map((half, k) => ({ a: r.line[k]!, b: r.line[k + 1]!, half })))
  const legsIn = new Map<string, typeof legs>()
  for (const l of legs) { const [x0, y0, x1, y1] = boxOf(l.a, l.b); put(legsIn, [x0 - 1, y0 - 1, x1 + 1, y1 + 1], l) }
  const inside = (p: Q) => (legsIn.get(key(Math.floor((p[0] * lonM) / S), Math.floor((p[1] * latM) / S))) ?? []).some((l) => nearestOn(l.a, l.b, p).off <= l.half + 15)
  const nodes: { p: Q; road: number }[] = []
  const edges: { to: number; cost: number }[][] = []
  const add = (p: Q, road: number) => (edges.push([]), nodes.push({ p, road }) - 1)
  const join = (a: number, b: number, cost: number) => { if (cost < Infinity) { edges[a]!.push({ to: b, cost }); edges[b]!.push({ to: a, cost }) } }
  // the line itself, forwards only as it was found
  const own = cutUp(line, 80).map((p) => add(p, -1))
  own.slice(1).forEach((b, k) => {
    const a = own[k]!, [p, q] = [nodes[a]!.p, nodes[b]!.p], m = metres(p, q)
    // what it costs counts as well: a fairway is taken rather than shallow water beside it, never the other way round
    const c = Math.min(3, Math.max(1, costOf(part(p, q, 0.5)) || 1))
    join(a, b, m * (inside(part(p, q, 0.5)) ? less : c) + crossings(p, q))
  })
  const ways = new Map<string, [Q, Q][]>()
  line.slice(1).forEach((b, k) => { for (const p of cutUp([line[k]!, b], 900)) put(ways, [Math.floor((p[0] * lonM) / S) - 2, Math.floor((p[1] * latM) / S) - 2, Math.floor((p[0] * lonM) / S) + 2, Math.floor((p[1] * latM) / S) + 2], [line[k]!, b]) })
  // never on to another water: only so far from the line as it was
  const close = (p: Q) => (ways.get(key(Math.floor((p[0] * lonM) / S), Math.floor((p[1] * latM) / S))) ?? []).some(([a, b]) => nearestOn(a, b, p).off <= reach)
  near.forEach((r, road) => {
    let last = -1
    for (const p of cutUp(r.line, 120)) {
      if (!close(p)) { last = -1; continue }
      const it = add(p, road)
      // through the marks: no row lies across it
      if (last >= 0) join(last, it, metres(nodes[last]!.p, p) * less)
      last = it
    }
  })
  const by = new Map<string, number[]>()
  nodes.forEach(({ p, road }, i) => { if (road >= 0) put(by, [Math.floor((p[0] * lonM) / S), Math.floor((p[1] * latM) / S), Math.floor((p[0] * lonM) / S), Math.floor((p[1] * latM) / S)], i) })
  const around = (p: Q, far: number) => {
    const [x, y] = [Math.floor((p[0] * lonM) / S), Math.floor((p[1] * latM) / S)], k = Math.ceil(far / S), out: { i: number; m: number }[] = []
    for (let dx = -k; dx <= k; dx++) for (let dy = -k; dy <= k; dy++) for (const i of by.get(key(x + dx, y + dy)) ?? []) { const m = metres(p, nodes[i]!.p); if (m <= far) out.push({ i, m }) }
    return out
  }
  for (const i of own) {
    for (const { i: k, m } of around(nodes[i]!.p, reach)) {
      // further off every third will do
      if (m > 500 && (k + i) % 3) continue
      join(i, k, over(nodes[i]!.p, nodes[k]!.p) + change)
    }
  }
  nodes.forEach(({ p, road }, i) => {
    if (road < 0) return
    for (const { i: k, m } of around(p, 300)) if (k > i && nodes[k]!.road !== road) join(i, k, m < 1 ? 0 : over(p, nodes[k]!.p) + 20)
  })
  const [start, end] = [own[0]!, own.at(-1)!]
  const cost = new Float64Array(nodes.length).fill(Infinity), from = new Int32Array(nodes.length).fill(-1)
  const queue = new FlatQueue<number>()
  cost[start] = 0
  queue.push(start, 0)
  while (queue.length) {
    const at = queue.peekValue()!, i = queue.pop()!
    if (at > cost[i]!) continue
    if (i === end) break
    for (const { to, cost: c } of edges[i]!) if (at + c < cost[to]!) { cost[to] = at + c; from[to] = i; queue.push(to, at + c) }
  }
  if (cost[end] === Infinity) return null
  const path: number[] = []
  for (let i = end; i >= 0; i = from[i]!) path.unshift(i)
  if (!path.some((i) => nodes[i]!.road >= 0)) return null
  // the line's own corners stay; on the fairway a corner only where it bends: within a third of its width, at most 30 m
  const out: Q[] = []
  const corner = new Set(line.map((p) => p.join()))
  let run: number[] = []
  const flush = () => {
    if (!run.length) return
    const pts = run.map((i) => nodes[i]!.p)
    const keep = (a: number, b: number): Q[] => {
      let [off, at] = [0, -1]
      for (let k = a + 1; k < b; k++) { const d = nearestOn(pts[a]!, pts[b]!, pts[k]!).off; if (d > off) [off, at] = [d, k] }
      const room = Math.min(30, ...(legsIn.get(key(Math.floor((pts[Math.max(at, 0)]![0] * lonM) / S), Math.floor((pts[Math.max(at, 0)]![1] * latM) / S))) ?? []).filter((l) => at >= 0 && nearestOn(l.a, l.b, pts[at]!).off < 20).map((l) => Math.max(5, l.half * 0.5)))
      return off > (rules.exact ? 1 : room) ? [...keep(a, at), ...keep(at, b).slice(1)] : [pts[a]!, pts[b]!]
    }
    out.push(...(pts.length > 1 ? keep(0, pts.length - 1) : pts))
    run = []
  }
  path.forEach((i, k) => {
    if (nodes[i]!.road >= 0) return void run.push(i)
    flush()
    const change = (path[k - 1] !== undefined && nodes[path[k - 1]!]!.road >= 0) || (path[k + 1] !== undefined && nodes[path[k + 1]!]!.road >= 0)
    if (change || i === start || i === end || corner.has(nodes[i]!.p.join())) out.push(nodes[i]!.p)
  })
  flush()
  return out.filter((p, k) => !k || metres(p, out[k - 1]!) > 1)
}
