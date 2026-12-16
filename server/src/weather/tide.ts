/**
 * High and low water from an hourly sea level (Open-Meteo's ocean model, about 8 km: not for navigation). Pure;
 * used by the weather now (`now.ts`, 0.13.1) and the harbours of a planned route (0.18).
 */

/** The sea level moves at least this much (m) where the turns mean a tide (else, as in the Baltic, mostly wind). */
export const TIDAL_RANGE = 0.3

export interface TideTurnDto {
  ts: string
  /** m above mean sea level */
  height: number
}

export interface TideTurn extends TideTurnDto {
  kind: 'high' | 'low'
}

/** The sea level (m) at a time (ms). */
export interface SeaLevelAt {
  t: number
  v: number
}

/**
 * Whether the sea level in `series` moves like a tide: by TIDAL_RANGE or more, and more than once (0.18.1, QA and
 * sailor review, owner's decision): at least two rises or falls of TIDAL_RANGE from turn to turn, the series'
 * ends counting as turns. A wind surge in the Baltic that lifts the sea 0.5 m in one slow rise is no tide; a
 * semidiurnal or diurnal tide over a day passes. A surge that rises and falls within the series still passes:
 * a day of hours cannot tell it from a diurnal tide.
 */
export const isTidal = (series: SeaLevelAt[]) => {
  if (series.length <= 2) return false
  const values = series.map((p) => p.v)
  if (Math.max(...values) - Math.min(...values) < TIDAL_RANGE) return false
  const levels = [values[0]!, ...tideTurns(series).map((x) => x.height), values.at(-1)!]
  let swings = 0
  for (let i = 1; i < levels.length; i++) if (Math.abs(levels[i]! - levels[i - 1]!) >= TIDAL_RANGE) swings++
  return swings >= 2
}

/**
 * Every high and low water in `series` (ascending times), in order; times between the hours by a parabola
 * through three neighbours. A double high water (two maxima a couple of hours apart, as in the Solent) gives two
 * highs with the low between them (owner's decision, 0.18.1). The ends are never turns.
 */
export function tideTurns(series: SeaLevelAt[]): TideTurn[] {
  const turns: TideTurn[] = []
  for (let i = 1; i < series.length - 1; i++) {
    const [a, b, c] = [series[i - 1]!, series[i]!, series[i + 1]!]
    const isHigh = b.v > a.v && b.v >= c.v
    const isLow = b.v < a.v && b.v <= c.v
    if (!isHigh && !isLow) continue
    // vertex of the parabola through the three: shift (in steps) and height
    const curve = a.v - 2 * b.v + c.v
    const shift = curve === 0 ? 0 : (0.5 * (a.v - c.v)) / curve
    const step = (c.t - a.t) / 2
    turns.push({
      kind: isHigh ? 'high' : 'low',
      ts: new Date(b.t + shift * step).toISOString(),
      height: Math.round((b.v - 0.25 * (a.v - c.v) * shift) * 100) / 100,
    })
  }
  return turns
}
