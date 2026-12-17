import type { HarbourTide, HarbourTideTurn, RouteRatingWarning } from '../api/schema.gen.ts'
import type { TopicWeather } from './rows.ts'

/**
 * The weather topics a passage is looked at by, one at a time (release 0.18, owner's decision, after Orca): the
 * overview's tiles choose one for the charts, the table and the map's markers. In the tiles' order (owner's wish
 * after the UX review): the weather first (wind, temperature, rain: values everywhere), then the sea (waves, current,
 * tide: missing inland, so a missing one greys its own row). Shared, so tracks and the dashboard can use them later
 * (0.19).
 */
export const TOPICS = ['wind', 'temperature', 'rain', 'waves', 'current', 'tide'] as const
export type Topic = (typeof TOPICS)[number]

/**
 * Sailing notes (2026-12-17, owner's decision): a beat or too little wind say whether the course can be sailed, not
 * that it is hard, so they are drawn in a calm blue-grey, never the warning colour: not on the tiles, the charts'
 * alert hours, the table or the map's badges (a green line next to amber read as a contradiction).
 */
export const isSailingNote = (kind: RouteRatingWarning['kind']) => kind === 'upwind' || kind === 'lightWind'

/** Which topic an alert belongs to (its tile is marked); null: an alert of the whole passage (darkness). */
export function topicOfWarning(kind: RouteRatingWarning['kind']): Topic | null {
  switch (kind) {
    case 'wind':
    case 'gusts':
    case 'upwind':
    case 'lightWind':
      return 'wind'
    case 'sea':
    case 'shortChop':
      return 'waves'
    case 'windAgainstTide':
      return 'current'
    case 'rain':
    case 'thunder':
    case 'visibility':
      return 'rain'
    case 'darkArrival':
      return null
  }
}

type Values = Pick<
  TopicWeather,
  | 'windSpeed'
  | 'windGust'
  | 'waveHeight'
  | 'wavePeriod'
  | 'wavePeakPeriod'
  | 'currentDrift'
  | 'precipitation'
  | 'rain1h'
  | 'temperature'
  | 'feelsLike'
  | 'seaLevel'
>

/** The value a topic needs at all: without one anywhere the topic is greyed out ("no data on this route"). */
const KEY: Record<Topic, keyof Values> = {
  wind: 'windSpeed',
  waves: 'waveHeight',
  current: 'currentDrift',
  rain: 'precipitation',
  temperature: 'temperature',
  tide: 'seaLevel',
}

export const topicHasData = (values: Array<Values | null>, topic: Topic) => values.some((v) => v != null && v[KEY[topic]] != null)

/** What the overview's tiles show (Signal K units); null fields where there is no value. */
export interface TopicSummary {
  wind: { min: number; max: number; gust: number | null } | null
  waves: { max: number; period: number | null } | null
  current: { max: number } | null
  rain: { chance: number; amount: number | null } | null
  temperature: { min: number; max: number; feelsMin: number | null } | null
  /**
   * High or low water: the first after the departure (at the start; never one before it, 0.18.1) and the one
   * nearest the arrival (at the destination), or the one after that where it is the departure's turn again (a short
   * hop: the same high water at both ends, UX review U3); `range` = how far the sea level moves along the passage
   * (no tide where both turns are null).
   */
  tide: { departure: HarbourTideTurn | null; arrival: HarbourTideTurn | null; range: number } | null
  /** Topics with an alert. */
  alerts: Topic[]
}

const lowest = (xs: number[]) => (xs.length ? Math.min(...xs) : null)
const highest = (xs: number[]) => (xs.length ? Math.max(...xs) : null)

/** The turn nearer `at` (ms) of a harbour's two. */
function nearest(h: HarbourTide | null, at: number): HarbourTideTurn | null {
  if (!h) return null
  const turns = [h.before, h.after].filter((x): x is HarbourTideTurn => x !== null)
  return turns.sort((a, b) => Math.abs(Date.parse(a.ts) - at) - Math.abs(Date.parse(b.ts) - at))[0] ?? null
}

/** Within this of each other, the same kind of turn at both harbours is the same tide (hours, ms). */
const SAME_TURN_MS = 3 * 3_600_000

const sameTurn = (a: HarbourTideTurn | null, b: HarbourTideTurn | null) =>
  a !== null && b !== null && a.kind === b.kind && Math.abs(Date.parse(a.ts) - Date.parse(b.ts)) < SAME_TURN_MS

/** The arrival's turn: the nearest, but not the departure's again (then the one after the arrival, if another). */
function arrivalTurn(h: HarbourTide | null, arrive: number, departure: HarbourTideTurn | null): HarbourTideTurn | null {
  const turn = nearest(h, arrive)
  if (!sameTurn(turn, departure)) return turn
  const after = h?.after ?? null
  return after && !sameTurn(after, departure) ? after : null
}

/**
 * The overview over the passing times (`values`, in order), the harbours' tide and the rating's alerts. Pure.
 */
export function topicSummary(
  values: Array<Values | null>,
  harbourTides: { departure: HarbourTide | null; arrival: HarbourTide | null },
  arrive: string,
  warnings: RouteRatingWarning[],
): TopicSummary {
  const all = values.filter((v): v is Values => v !== null)
  const pick = (k: keyof Values) => all.map((v) => v[k]).filter((x): x is number => x !== null)
  const [wind, gusts, waves, drift, chance, rain, temp, feels, sea] = [
    pick('windSpeed'),
    pick('windGust'),
    pick('waveHeight'),
    pick('currentDrift'),
    pick('precipitation'),
    pick('rain1h'),
    pick('temperature'),
    pick('feelsLike'),
    pick('seaLevel'),
  ]
  const highWave = all.reduce<Values | null>((m, v) => (v.waveHeight !== null && (m === null || v.waveHeight > m.waveHeight!) ? v : m), null)
  const alerts = [...new Set(warnings.filter((w) => !isSailingNote(w.kind)).map((w) => topicOfWarning(w.kind)).filter((x): x is Topic => x !== null))]
  return {
    wind: wind.length ? { min: lowest(wind)!, max: highest(wind)!, gust: highest(gusts) } : null,
    waves: highWave ? { max: highWave.waveHeight!, period: highWave.wavePeakPeriod ?? highWave.wavePeriod } : null,
    current: drift.length ? { max: highest(drift)! } : null,
    rain: chance.length ? { chance: highest(chance)!, amount: highest(rain) } : null,
    temperature: temp.length ? { min: lowest(temp)!, max: highest(temp)!, feelsMin: lowest(feels) } : null,
    tide: sea.length
      ? {
          departure: harbourTides.departure?.after ?? null,
          arrival: arrivalTurn(harbourTides.arrival, Date.parse(arrive), harbourTides.departure?.after ?? null),
          range: highest(sea)! - lowest(sea)!,
        }
      : null,
    alerts,
  }
}
