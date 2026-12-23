/** Shared by the scripts here: simplifying and encoding rings of [lon, lat] points, and the text on a border. */

/** Douglas–Peucker, `tol` in degrees. */
export function simplify(points, tol) {
  if (points.length <= 4) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = points[a]
    const [bx, by] = points[b]
    const dx = bx - ax
    const dy = by - ay
    const len = Math.hypot(dx, dy)
    let best = -1
    let far = 0
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i]
      const d = len ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / len : Math.hypot(px - ax, py - ay)
      if (d > far) {
        far = d
        best = i
      }
    }
    if (far > tol && best > 0) {
      keep[best] = 1
      stack.push([a, best], [best, b])
    }
  }
  return points.filter((_, i) => keep[i])
}

/** Square degrees. */
export const area = (ring) => {
  let s = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1])
  return Math.abs(s / 2)
}
/** 4 decimals: 11 m. */
export const round = (v) => Math.round(v * 1e4) / 1e4

/** A ring as whole numbers (degrees × 10⁴), each pair the step from the one before: x0, y0, dx1, dy1 … */
export const encode = (ring) => {
  const flat = []
  let px = 0
  let py = 0
  for (const [x, y] of ring) {
    const ix = Math.round(x * 1e4)
    const iy = Math.round(y * 1e4)
    flat.push(ix - px, iy - py)
    px = ix
    py = iy
  }
  return flat
}

export const ENCODING = 'rings as [x0, y0, dx1, dy1, …], degrees × 10^4, each pair the step from the one before'

const regions = new Intl.DisplayNames('en', { type: 'region' })
/** The country names written along the borders on the maps. */
export const countryName = (code) => regions.of(code)

/** Pieces that share an end joined into lines as long as possible: a map writes a name only where one is long enough. */
export function join(pieces) {
  const at = new Map() // end → pieces
  const key = (p) => `${p[0]},${p[1]}`
  for (const l of pieces) for (const p of [l[0], l.at(-1)]) at.set(key(p), [...(at.get(key(p)) ?? []), l])
  const used = new Set()
  return pieces.flatMap((piece) => {
    if (used.has(piece)) return []
    used.add(piece)
    let line = piece
    for (const _ of [0, 1]) {
      for (let next; (next = at.get(key(line.at(-1)))?.find((l) => !used.has(l))); ) {
        used.add(next)
        line = [...line, ...(key(next[0]) === key(line.at(-1)) ? next : next.toReversed()).slice(1)]
      }
      line = line.toReversed()
    }
    return [line]
  })
}
