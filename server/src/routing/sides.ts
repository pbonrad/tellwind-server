import { distances, nearestOn, perDegree } from '../geo/line.ts'
import type { Lateral } from '../seamap/channels.ts'
import { MARK_SIDE } from './rules.ts'

/** A red or green mark a line passes behind: on the side away from its fairway. */
export interface Behind {
  mark: Lateral
  /** Away from the fairway, in metres east and north, 1 long. */
  away: [number, number]
  /** How far the nearest mark of the other colour is (m): about the fairway's width. */
  width: number
  /** Where the line passes it (m from its start). */
  at: number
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
