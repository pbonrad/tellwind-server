import { distances, perDegree } from '../geo/line.ts'
import type { Lateral } from './channels.ts'

/**
 * Fairways from their marks (owner, 2027-01-02: "follow the seamarks if they exist"): all neighbouring red and green marks joined to triangles (Delaunay). A triangle with both colours has two
 * edges from red to green, which a fairway leads across, and one between two of a colour, its edge. So a fairway is found whether its marks stand in pairs, by turns or unevenly.
 */
export interface Between {
  a: [number, number]
  b: [number, number]
  /** Half the width of the narrower of the two (m). */
  half: number
  /** How far the red mark is from the green one at either end (m). */
  across: [number, number]
  /** Half way to a mark much further off than the fairway is wide: not where the fairway leads on to. */
  stray?: true
  /** The two marks of a colour: the fairway's edge here. */
  edge: [Lateral, Lateral]
  marks: Lateral[]
}

export function betweenMarks(marks: Lateral[], onLand: (lon: number, lat: number) => boolean | null, { across = 700, along = 1500 } = {}): Between[] {
  if (marks.length < 3) return []
  const [latM, lonM] = perDegree(marks[0]!.place[1])
  const P = marks.map(({ place }, i) => ({ x: place[0] * lonM + (i % 7) * 1e-3, y: place[1] * latM + (i % 5) * 1e-3 }))
  const metres = (i: number, k: number) => distances([marks[i]!.place, marks[k]!.place])[1]!
  const mid = (i: number, k: number): [number, number] => [(marks[i]!.place[0] + marks[k]!.place[0]) / 2, (marks[i]!.place[1] + marks[k]!.place[1]) / 2]
  const wet = (a: [number, number], b: [number, number]) => {
    const n = Math.max(1, Math.ceil(distances([a, b])[1]! / 15))
    for (let k = 1; k < n; k++) if (onLand(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n)) return false
    return true
  }
  const legs = triangles(P).flatMap((t) => {
    const same = [0, 1, 2].find((k) => marks[t[k]!]!.side === marks[t[(k + 1) % 3]!]!.side)!
    const [i, k, o] = [t[same]!, t[(same + 1) % 3]!, t[(same + 2) % 3]!]
    if (marks[o]!.side === marks[i]!.side) return []
    const [p, q] = [metres(i, o), metres(k, o)]
    if (Math.max(p, q) > along || Math.min(p, q) > across || metres(i, k) > along) return []
    const [a, b] = [mid(i, o), mid(k, o)]
    return wet(a, b) ? [{ a, b, across: [p, q] as [number, number], half: Math.min(p, q) / 2, edge: [marks[i]!, marks[k]!] as [Lateral, Lateral], marks: [marks[i]!, marks[k]!, marks[o]!] }] : []
  })
  const own = legs.filter((l) => !reversed(l, legs))
  const at = new Map<string, number>()
  for (const l of own) for (const p of [l.a, l.b]) at.set(p.join(), (at.get(p.join()) ?? 0) + 1)
  return own.map((l) => (([[l.a, l.across[0]], [l.b, l.across[1]]] as const).some(([p, width]) => at.get(p.join()) === 1 && width > STRAY * 2 * l.half) ? { ...l, stray: true } : l))
}
/** So many times as far apart as the fairway is wide the mark at its end is none of it. */
const STRAY = 3

/**
 * The row of marks along a fairway's side is the edge of two triangles, one within it and one behind it, towards the next fairway beside it (Poole): the narrower one is the fairway's.
 */
function reversed(l: Between, all: Between[]): boolean {
  return all.some((o) => o !== l && o.half < l.half * 0.8 && o.edge.every((m) => l.edge.includes(m)))
}

interface P { x: number; y: number }

/** Delaunay, one point after the other (Bowyer and Watson). */
function triangles(points: P[]): [number, number, number][] {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)]
  const size = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1)
  const n = points.length
  const all = [...points.map((p) => ({ x: p.x - x0, y: p.y - y0 })), { x: -20 * size, y: -20 * size }, { x: 22 * size, y: -20 * size }, { x: size / 2, y: 25 * size }]
  const circle = (t: [number, number, number]) => {
    const [a, b, c] = t.map((i) => all[i]!) as [P, P, P]
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y)) || 1e-9
    const [A, B, C] = [a.x ** 2 + a.y ** 2, b.x ** 2 + b.y ** 2, c.x ** 2 + c.y ** 2]
    const x = (A * (b.y - c.y) + B * (c.y - a.y) + C * (a.y - b.y)) / d
    const y = (A * (c.x - b.x) + B * (a.x - c.x) + C * (b.x - a.x)) / d
    return { t, x, y, r: (a.x - x) ** 2 + (a.y - y) ** 2 }
  }
  let found = [circle([n, n + 1, n + 2])]
  for (let i = 0; i < n; i++) {
    const p = all[i]!
    const edges = new Map<string, [number, number]>()
    found = found.filter((c) => {
      if ((p.x - c.x) ** 2 + (p.y - c.y) ** 2 >= c.r) return true
      for (const [a, b] of [[c.t[0], c.t[1]], [c.t[1], c.t[2]], [c.t[2], c.t[0]]] as [number, number][]) {
        const key = a < b ? `${a}/${b}` : `${b}/${a}`
        if (edges.has(key)) edges.delete(key)
        else edges.set(key, [a, b])
      }
      return false
    })
    for (const [a, b] of edges.values()) found.push(circle([a, b, i]))
  }
  return found.map((c) => c.t).filter((t) => t.every((i) => i < n))
}

/** Where a fairway ends, and from where it comes there. */
export interface End {
  from: [number, number]
  to: [number, number]
  half: number
}

/** The same as channels: pieces that share an end linked to one line, each mark kept `clear` of by at most 25 m. */
export function linked(legs: Between[], most = 150): { line: [number, number][]; half: number[]; marks: { place: [number, number]; clear: number }[]; sides: [Lateral, Lateral][]; edges: [Lateral, Lateral][]; ends: End[] }[] {
  const key = (p: [number, number]) => p.map((v) => v.toFixed(6)).join()
  const left = new Set(legs.filter((l) => l.half <= most))
  const at = new Map<string, Between[]>()
  for (const l of left) for (const p of [l.a, l.b]) at.set(key(p), [...(at.get(key(p)) ?? []), l])
  const on = (p: [number, number]) => at.get(key(p))!.find((l) => left.has(l))
  const out = []
  // from a loose end first, so that a line is not begun in its middle
  const loose = (l: Between) => at.get(key(l.a))!.length === 1 || at.get(key(l.b))!.length === 1
  for (const first of [...[...left].filter(loose), ...left]) {
    if (!left.delete(first)) continue
    const [s, e] = at.get(key(first.a))!.length === 1 ? [first.a, first.b] : [first.b, first.a]
    const line = [s, e], half = [first.half], of = [first]
    for (let l = on(e); l; l = on(line.at(-1)!)) {
      left.delete(l)
      line.push(key(l.a) === key(line.at(-1)!) ? l.b : l.a)
      half.push(l.half)
      of.push(l)
    }
    const marks = new Map<string, { place: [number, number]; clear: number }>()
    for (const l of of) for (const m of l.marks) {
      const known = marks.get(key(m.place))
      marks.set(key(m.place), { place: m.place, clear: Math.min(known?.clear ?? 25, (l.half * 2) / 2.2) })
    }
    const one = (l: Between) => !l.edge.some((m) => m.joint || m.at) && (!l.edge[0].series || !l.edge[1].series || l.edge[0].series.of === l.edge[1].series.of)
    // straight on from its last pieces that are no stray ones (Marstal: one bent its end to the wrong side of the north mark)
    const sure = of.flatMap((l, k) => (l.stray ? [] : [k])), [s0, e0] = [sure[0] ?? 0, sure.at(-1) ?? of.length - 1]
    const ends: End[] = [{ from: line[s0 + 1]!, to: line[s0]!, half: half[s0]! }, { from: line[e0]!, to: line[e0 + 1]!, half: half[e0]! }]
    out.push({ line, half, ends, marks: [...marks.values()], sides: of.map((l) => l.edge), edges: of.length >= 3 ? of.filter(one).map((l) => l.edge) : [] })
  }
  return out
}

export interface NamedLeg {
  a: [number, number]
  b: [number, number]
  half: number
  /** The fairway's name. */
  of: string
}

/** Owner, 2027-01-02 ("this should have been clear by the names of the buoys"): a fairway whose marks carry its name, from its first number to its last, midway between its rows. */
export function namedLegs(marks: Lateral[], onLand: (lon: number, lat: number) => boolean | null, { widest = 900, longest = 5000 } = {}): NamedLeg[] {
  if (!marks.length) return []
  const [latM, lonM] = perDegree(marks[0]!.place[1])
  const place = (p: P): [number, number] => [p.x / lonM, p.y / latM]
  const far = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)
  const wet = (a: P, b: P) => {
    const n = Math.max(1, Math.ceil(far(a, b) / 15))
    for (let k = 0; k <= n; k++) if (onLand((a.x + ((b.x - a.x) * k) / n) / lonM, (a.y + ((b.y - a.y) * k) / n) / latM)) return false
    return true
  }
  type M = P & { n: number; side: string }
  const all = new Map<string, M[]>()
  for (const m of marks) for (const s of m.names ?? []) all.set(s.of, [...(all.get(s.of) ?? []), { x: m.place[0] * lonM, y: m.place[1] * latM, n: s.number, side: m.side }])
  const nearOn = (p: P, row: P[]) => {
    let best = { x: row[0]!.x, y: row[0]!.y, d: far(p, row[0]!), at: 0 }
    row.slice(1).forEach((b, k) => {
      const a = row[k]!, [dx, dy] = [b.x - a.x, b.y - a.y]
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
      const q = { x: a.x + dx * t, y: a.y + dy * t }, d = far(p, q)
      if (d < best.d) best = { ...q, d, at: k + t }
    })
    return best
  }
  const out: NamedLeg[] = []
  for (const [of, every] of all) {
    // the same letters elsewhere are another fairway
    const left = new Set(every.sort((a, b) => a.n - b.n))
    while (left.size) {
      const group: M[] = [], todo = [[...left][0]!]
      left.delete(todo[0]!)
      for (let m = todo.pop(); m; m = todo.pop()) {
        group.push(m)
        for (const o of left) if (far(m, o) <= longest && Math.abs(m.n - o.n) <= 6) { left.delete(o); todo.push(o) }
      }
      const rows = ['port', 'starboard'].map((s) => group.filter((m) => m.side === s).sort((a, b) => a.n - b.n)) as [M[], M[]]
      if (!rows[0].length || !rows[1].length || group.length < 2) continue
      const [main, other] = rows[0].length >= rows[1].length ? rows : [rows[1], rows[0]]
      const across = [...main.map((m) => nearOn(m, other).d), ...other.map((m) => nearOn(m, main).d)].sort((a, b) => a - b)
      const usual = across[Math.floor((across.length - 1) / 3)]!
      if (usual > widest) continue
      const fits = (d: number) => d <= Math.max(usual * 2.5, 150)
      // on which side of the main row the other one lies
      let turn = 0
      const along = (k: number) => {
        const [a, b] = [main[Math.max(0, k - 1)]!, main[Math.min(main.length - 1, k + 1)]!], d = far(a, b) || 1
        return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }
      }
      main.forEach((m, k) => { const q = nearOn(m, other), u = along(k); if (fits(q.d)) turn += Math.sign(u.x * (q.y - m.y) - u.y * (q.x - m.x)) })
      const points: (P & { at: number; half: number })[] = []
      main.forEach((m, k) => {
        const q = nearOn(m, other), u = along(k)
        if (fits(q.d)) points.push({ x: (m.x + q.x) / 2, y: (m.y + q.y) / 2, at: k, half: q.d / 2 })
        else if (turn && main.length > 1) points.push({ x: m.x - u.y * Math.sign(turn) * (usual / 2), y: m.y + u.x * Math.sign(turn) * (usual / 2), at: k, half: usual / 2 })
      })
      for (const m of other) {
        const q = nearOn(m, main)
        if (fits(q.d)) points.push({ x: (m.x + q.x) / 2, y: (m.y + q.y) / 2, at: q.at, half: q.d / 2 })
      }
      points.sort((a, b) => a.at - b.at)
      let line = points.filter((p, i) => !i || far(p, points[i - 1]!) > 30)
      if (line.length === 1) {
        const [c, r] = [line[0]!, rows[0][0]!], g = nearOn(r, rows[1]), d = far(r, g)
        if (d < 5) continue
        line = [1, -1].map((w) => ({ ...c, x: c.x + (w * 250 * (r.y - g.y)) / d, y: c.y - (w * 250 * (r.x - g.x)) / d }))
      }
      line.slice(1).forEach((b, k) => {
        const a = line[k]!
        if (far(a, b) <= longest && wet(a, b)) out.push({ a: place(a), b: place(b), half: Math.max(15, Math.min(a.half, b.half)), of })
      })
    }
  }
  return out
}

/** Owner ("never behind a buoy to save distance"): from every mark of a pair outwards, as far as the pair is wide and half again, 150 to 500 m, no further than the next mark of a colour. */
export function wingsOf(marks: Lateral[], across = 700): [[number, number], [number, number]][] {
  if (!marks.length) return []
  const [latM, lonM] = perDegree(marks[0]!.place[1])
  const P = marks.map(({ place }) => ({ x: place[0] * lonM, y: place[1] * latM }))
  const nearest = P.map((p, i) => {
    let [best, at] = [across, -1]
    P.forEach((q, k) => { const d = Math.hypot(p.x - q.x, p.y - q.y); if (marks[k]!.side !== marks[i]!.side && d < best) [best, at] = [d, k] })
    return at
  })
  return nearest.flatMap((g, i) => {
    if (g < 0 || nearest[g] !== i) return []
    const [p, q] = [P[i]!, P[g]!], w = Math.hypot(p.x - q.x, p.y - q.y)
    if (w < 5) return []
    const u = { x: (p.x - q.x) / w, y: (p.y - q.y) / w }
    let far = Math.max(150, Math.min(500, w * 1.5))
    // another mark out there stands by another fairway
    P.forEach((o, k) => {
      if (k === i || k === g) return
      const [dx, dy] = [o.x - p.x, o.y - p.y], ahead = dx * u.x + dy * u.y
      if (ahead > 0 && Math.abs(dx * u.y - dy * u.x) < ahead * 0.6) far = Math.min(far, ahead / 2)
    })
    return [[marks[i]!.place, [(p.x + u.x * far) / lonM, (p.y + u.y * far) / latM] as [number, number]] as [[number, number], [number, number]]]
  })
}

/** The Gironde (owner's corrections of 2027-01-02): pairs of marks whose numbers follow each other lead from one to the next, however far apart (18/19, 20/21); up to `far` (m), nothing with other numbers between. */
export function numberedLegs(marks: Lateral[], onLand: (lon: number, lat: number) => boolean | null, { across = 900, far = 8000, least = 1500, clear = 600 } = {}): { a: [number, number]; b: [number, number]; half: number }[] {
  const of = marks.filter((m) => m.series)
  if (of.length < 4) return []
  const [latM, lonM] = perDegree(of[0]!.place[1])
  const P = of.map(({ place }) => ({ x: place[0] * lonM, y: place[1] * latM }))
  const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)
  // a pair: each other's nearest of the other colour, numbers next to each other
  const nearest = P.map((p, i) => {
    let [best, at] = [across, -1]
    P.forEach((q, k) => { const m = d(p, q); if (of[k]!.side !== of[i]!.side && of[k]!.series!.of === of[i]!.series!.of && Math.abs(of[k]!.series!.number - of[i]!.series!.number) <= 3 && m < best) [best, at] = [m, k] })
    return at
  })
  const gates = nearest.flatMap((g, i) => (g >= 0 && nearest[g] === i && of[i]!.side === 'port' ? [{ x: (P[i]!.x + P[g]!.x) / 2, y: (P[i]!.y + P[g]!.y) / 2, half: d(P[i]!, P[g]!) / 2, r: P[i]!, n: (of[i]!.series!.number + of[g]!.series!.number) / 2, name: of[i]!.series!.of }] : []))
  const out: { a: [number, number]; b: [number, number]; half: number }[] = []
  const place = (p: P): [number, number] => [p.x / lonM, p.y / latM]
  for (const g of gates) {
    const h = gates.filter((h) => h !== g && h.name === g.name && h.n > g.n && h.n - g.n <= 4.5 && d(g, h) <= far).sort((a, b) => a.n - b.n || d(g, a) - d(g, b))[0]
    if (!h || d(g, h) < least) continue
    // red on the same side of the way at both
    const u = { x: h.x - g.x, y: h.y - g.y }, side = (q: typeof g) => Math.sign(u.x * (q.r.y - q.y) - u.y * (q.r.x - q.x))
    if (side(g) !== side(h)) continue
    // only over a gap: other marks between them show the way themselves, round its bends (Stralsund to Vitte)
    const l2 = u.x * u.x + u.y * u.y
    const between = marks.some((m) => {
      const q = { x: m.place[0] * lonM, y: m.place[1] * latM }, t = ((q.x - g.x) * u.x + (q.y - g.y) * u.y) / l2, off = Math.abs(u.x * (q.y - g.y) - u.y * (q.x - g.x)) / Math.sqrt(l2)
      return t > 0.15 && t < 0.85 && off < clear
    })
    if (between) continue
    const n = Math.ceil(d(g, h) / 15)
    let wet = true
    for (let k = 0; k <= n && wet; k++) if (onLand((g.x + (u.x * k) / n) / lonM, (g.y + (u.y * k) / n) / latM)) wet = false
    if (wet) out.push({ a: place(g), b: place(h), half: Math.min(g.half, h.half) })
  }
  return out
}
