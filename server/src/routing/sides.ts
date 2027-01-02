import { distances, nearestOn, part, perDegree } from '../geo/line.ts'
import type { Lateral } from '../seamap/channels.ts'
import { MARK_SIDE, NAMED, ODD_MARK, THROUGH } from './rules.ts'

/** A red or green mark a line passes behind: on the side away from its fairway. */
export interface Behind {
  mark: Lateral
  /** Away from the fairway, in metres east and north, 1 long. */
  away: [number, number]
  /** How far the nearest mark of the other colour is (m): about the fairway's width. */
  width: number
  /** Where the line passes it (m from its start). */
  at: number
  /** Found by the marks before and after it: dear right through a fairway the map has beside it as well. */
  odd?: true
  /** Found by the names of its fairway's marks, whatever else says so as well: sure enough to be moved past on the spot. */
  named?: true
}

/**
 * The single marks a line passes on the wrong side (owner, 2027-01-01: out of Cork, behind two red ones and a green one off Fort Davis). The rows of marks (`Obstacles.rowsAcross`) only tell of a line between two of them,
 * and a channel has to have pairs; here they stand by turns, and the line was outside of all. On which side of a mark its fairway lies says the nearest one of the other colour; where others say something else, nothing.
 * Further off than a good half of that fairway's width the line is on another way, as it is where `channel` says so: between the marks of one of its own, in a lane for pleasure craft or on a recommended track.
 * `wide`: up to so many times as far; Infinity: however far off, as a line that only moves further out is no better (Warnemünde).
 * Nothing either where that one has a partner of its own much nearer, as the green one of a small harbour beside the fairway's red one (Birkholm, owner, 2027-01-01); the next one further off would say as little (the Schlei's bends).
 * Marks of a harbour's entrance, and those where channels part, may be passed on both sides.
 */
export function passedBehind(line: [number, number][], marks: Lateral[], channel: (place: [number, number], mark: Lateral) => boolean = () => false, wide: number = MARK_SIDE.wide): Behind[] {
  const along = distances(line)
  const sides = marks.filter((m) => !m.at)
  const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
  const partnered = (o: Lateral, far: number) => sides.some((m) => m.side !== o.side && apart(m, o) < far * MARK_SIDE.partner)
  return sides.flatMap((mark): Behind[] => {
    const [latM, lonM] = perDegree(mark.place[1])
    const from = ([lon, lat]: [number, number]): [number, number] => [(lon - mark.place[0]) * lonM, (lat - mark.place[1]) * latM]
    let near: { off: number; k: number; t: number } | null = null
    line.slice(1).forEach((b, k) => {
      const { off, t } = nearestOn(line[k]!, b, mark.place)
      if (off < (near?.off ?? MARK_SIDE.across * Math.min(wide, 2))) near = { off, k, t }
    })
    const { off, k, t } = (near ?? {}) as { off?: number; k: number; t: number }
    // at its ends it does not pass it
    if (off === undefined || (k === 0 && t === 0) || (k === line.length - 2 && t === 1)) return []
    const [a, b] = [line[k]!, line[k + 1]!]
    const place: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    const [x, y] = from(place)
    const others = sides.filter((o) => o.side !== mark.side).map((m) => ({ m, o: from(m.place) })).map(({ m, o }) => ({ m, o, far: Math.hypot(...o) }))
      .filter(({ m, far }) => far > 0 && far <= MARK_SIDE.across).sort((p, q) => p.far - q.far)
    const nearest = others[0]
    if (!nearest || off > nearest.far * wide || partnered(nearest.m, nearest.far) || channel(place, mark)) return []
    const towards = (o: [number, number], far: number) => (x * o[0] + y * o[1]) / (far * (off || 1))
    if (towards(nearest.o, nearest.far) > -MARK_SIDE.cos) return []
    // another fairway on the line's side of it, as near
    if (others.some(({ o, far }) => far <= nearest.far * MARK_SIDE.unsure && towards(o, far) > 0)) return []
    return [{ mark, away: [-nearest.o[0] / nearest.far, -nearest.o[1] / nearest.far], width: nearest.far, at: along[k]! + (along[k + 1]! - along[k]!) * t }]
  })
}

/** A red or green mark a line passes. */
interface Passed {
  mark: Lateral
  off: number
  /** Where the line passes it: the place, and that in metres east and north of the mark. */
  place: [number, number]
  x: number
  y: number
  at: number
  /** On the side for the way out to sea: red on the right, green on the left (IALA A, the other way round in B). */
  out: boolean
}

/** The marks a line passes up to `most` (m) away, in its order; at its ends it does not pass them. */
function passedBy(line: [number, number][], marks: Lateral[], most: number): Passed[] {
  const along = distances(line)
  return marks.flatMap((mark): Passed[] => {
    let near: { off: number; k: number; t: number } | null = null
    line.slice(1).forEach((b, k) => {
      const { off, t } = nearestOn(line[k]!, b, mark.place)
      if (off < (near?.off ?? most)) near = { off, k, t }
    })
    const { off, k, t } = (near ?? {}) as { off?: number; k: number; t: number }
    if (off === undefined || (k === 0 && t === 0) || (k === line.length - 2 && t === 1)) return []
    const from = metresFrom(mark)
    const [a, b] = [line[k]!, line[k + 1]!]
    const place: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    const [[ax, ay], [bx, by], [x, y]] = [from(a), from(b), from(place)]
    const onTheLeft = (by - ay) * x - (bx - ax) * y > 0
    return [{ mark, off, place, x, y, at: along[k]! + (along[k + 1]! - along[k]!) * t, out: (mark.side === 'starboard') === onTheLeft }]
  }).sort((a, b) => a.at - b.at)
}

const metresFrom = (mark: Lateral) => {
  const [latM, lonM] = perDegree(mark.place[1])
  return ([lon, lat]: [number, number]): [number, number] => [(lon - mark.place[0]) * lonM, (lat - mark.place[1]) * latM]
}

const odd = ({ mark, off, x, y, at }: Passed): Behind => ({ mark, away: [x / off, y / off], width: Math.max(off, ODD_MARK.own), at, odd: true })

/**
 * The marks a line passes on the other side than those before and after it (owner, 2027-01-01: D 1 off Norderney, Warden in the Needles Channel): red on the right and green on the left on the way out, or the other way round,
 * say together which way the channel goes, and the odd one out is on its wrong side. It finds what `passedBehind` cannot tell: a mark whose nearest one of the other colour stands along the channel, not across it.
 * Only with marks (`ODD_MARK.each`) on both ends of it that all agree, as where a channel ends and another begins the way in becomes the way out. Nothing where one of the other colour stands on the line's side: there the line is between the two.
 */
export function againstOthers(line: [number, number][], marks: Lateral[], channel: (place: [number, number], mark: Lateral) => boolean = () => false): Behind[] {
  const sides = marks.filter((m) => !m.at)
  const passed = passedBy(line, sides, ODD_MARK.near)
  return passed.flatMap((m, i): Behind[] => {
    const { mark, off, place, x, y, at, out } = m
    if (off > ODD_MARK.own || off < 1) return []
    const before = passed.slice(0, i).filter((o) => at - o.at <= ODD_MARK.hop).slice(-ODD_MARK.each)
    const after = passed.slice(i + 1).filter((o) => o.at - at <= ODD_MARK.hop).slice(0, ODD_MARK.each)
    if (!before.length || !after.length || before.length + after.length < ODD_MARK.least || [...before, ...after].some((o) => o.out === out)) return []
    const between = sides.some((o) => {
      const [ox, oy] = metresFrom(mark)(o.place)
      const far = Math.hypot(ox, oy)
      return o.side !== mark.side && far <= MARK_SIDE.across && x * ox + y * oy > ODD_MARK.cos * far * off
    })
    return between || channel(place, mark) ? [] : [odd(m)]
  })
}

/**
 * The marks a line passes on the wrong side of the fairway it follows, by their names (owner, 2027-01-02: "follow the right buoys that belong to the fairway"; Schlei, Stralsund, the Wieringer Vlaak). Those of one fairway share their letters and count up along it,
 * so one of another fairway beside it says nothing, and one out of line is found even where another mark stands nearer. A line follows a fairway where it passes marks of it one after the other (`NAMED`), nearly all on the same side for the way in or out, before the mark and after it: coming in from the side it has those up to there behind it (off Lemmer).
 * In a gate of its fairway only one alone or right beside the line (`close`): a line that leaves the fairway there for good passes the next ones of that colour behind as well (Warnemünde).
 */
export function againstSeries(line: [number, number][], marks: Lateral[], channel: (place: [number, number], mark: Lateral) => boolean = () => false, inGate: (mark: Lateral) => boolean = () => false): Behind[] {
  const fairways = new Map<string, Passed[]>()
  for (const m of passedBy(line, marks.filter(({ series, at }) => series && !at), NAMED.near)) {
    const { of } = m.mark.series!
    if (m.off >= 1) fairways.set(of, [...(fairways.get(of) ?? []), m])
  }
  return [...fairways.values()].flatMap((passed) => passed.filter((m, i) => {
    const near = [...passed.slice(Math.max(0, i - NAMED.each), i), ...passed.slice(i + 1, i + 1 + NAMED.each)].filter((o) => Math.abs(o.at - m.at) <= NAMED.hop)
    if (near.length < NAMED.least) return false
    const counting = near.reduce((sum, o) => sum + Math.sign((o.mark.series!.number - m.mark.series!.number) * (o.at - m.at)), 0)
    if (Math.abs(counting) < near.length * NAMED.counting || near.filter((o) => o.out !== m.out).length < near.length * NAMED.agree || channel(m.place, m.mark)) return false
    if (m.off <= NAMED.close) return true
    // where it comes in from the side, or leaves, the marks up to there are on the other side of it
    if (![near.some((o) => o.at < m.at && o.out !== m.out), near.some((o) => o.at > m.at && o.out !== m.out)].every(Boolean)) return false
    const same = [passed.slice(0, i).findLast((o) => o.mark.side === m.mark.side), passed.slice(i + 1).find((o) => o.mark.side === m.mark.side)]
    return !inGate(m.mark) || same.every((o) => o && o.out !== m.out)
  }).map(odd))
}

/** A red and a green mark across from each other. */
export interface Pair {
  marks: [Lateral, Lateral]
  middle: [number, number]
  /** The line goes through others of the same fairway both before and after it. */
  between: boolean
}

/** The pairs of a line's fairway that it passes beside instead of through (`THROUGH`), and how many it goes through. */
export function pairsBeside(line: [number, number][], marks: Lateral[]): { beside: Pair[]; through: number } {
  const sides = marks.filter((m) => m.at !== 'harbour')
  const along = distances(line)
  const length = along.at(-1)!
  const apart = (a: Lateral, b: Lateral) => distances([a.place, b.place])[1]!
  const nearest = (m: Lateral) => sides.reduce<{ o: Lateral; off: number } | null>((best, o) => {
    if (o.side === m.side || Math.abs(o.place[1] - m.place[1]) > 0.003) return best
    const off = apart(m, o)
    return off <= THROUGH.width && off < (best?.off ?? Infinity) ? { o, off } : best
  }, null)
  const passed = sides.filter((m) => m.side === 'port').flatMap((red) => {
    const green = nearest(red)?.o
    if (!green || nearest(green)?.o !== red) return []
    const middle: [number, number] = [(red.place[0] + green.place[0]) / 2, (red.place[1] + green.place[1]) / 2]
    const from = metresFrom({ ...red, place: middle })
    let near = { off: Infinity, at: 0 }
    let through = false
    const [rx, ry] = from(red.place)
    line.slice(1).forEach((b, k) => {
      const { off, t } = nearestOn(line[k]!, b, middle)
      if (off < near.off) near = { off, at: along[k]! + (along[k + 1]! - along[k]!) * t }
      const [[ax, ay], [bx, by]] = [from(line[k]!), from(b)]
      const [p, q] = [rx * ay - ry * ax, rx * by - ry * bx]
      if (p * q > 0 || p === q) return
      const s = p / (p - q)
      through ||= Math.hypot(ax + (bx - ax) * s, ay + (by - ay) * s) < Math.hypot(rx, ry)
    })
    if (!through && near.off > THROUGH.off) return []
    const course = part(line, along, Math.max(0, near.at - THROUGH.course), Math.min(length, near.at + THROUGH.course))
    const [[ax, ay], [bx, by]] = [from(course[0]!), from(course.at(-1)!)]
    // 1 with red straight to port
    const heading = ((bx - ax) * ry - (by - ay) * rx) / ((Math.hypot(bx - ax, by - ay) || 1) * Math.hypot(rx, ry))
    return [{ marks: [red, green] as [Lateral, Lateral], middle, through, heading, at: near.at }]
  })
  const through = passed.filter((p) => p.through)
  const same = (a: Lateral, b: Lateral) => a.series?.of === b.series?.of
  const beside = passed.filter((p) => !p.through && Math.abs(p.heading) >= THROUGH.cos).flatMap((p) => {
    const others = through.filter((o) => Math.abs(o.at - p.at) <= THROUGH.next && o.heading * p.heading > 0 && p.marks.some((m) => o.marks.some((n) => same(m, n))))
    return others.length ? [{ marks: p.marks, middle: p.middle, between: others.some((o) => o.at < p.at) && others.some((o) => o.at > p.at), at: p.at }] : []
  })
  return { beside: beside.sort((a, b) => a.at - b.at).map(({ marks, middle, between }) => ({ marks, middle, between })), through: through.length }
}
