import { describe, expect, it } from 'vitest'
import { harbourTide } from '../src/planned/weather.ts'
import { isTidal, tideTurns, type SeaLevelAt } from '../src/weather/tide.ts'
import type { ForecastHour } from '../src/weather/provider.ts'

const HOUR = 3_600_000
const T0 = Date.UTC(2026, 5, 21, 0, 0)
const SEMIDIURNAL = 12.42

/** Hourly sea levels over 27 hours (−13 … +13 around T0 + 13 h), from a function of the hour. */
const series = (f: (h: number) => number, hours = 27): SeaLevelAt[] => Array.from({ length: hours }, (_, i) => ({ t: T0 + i * HOUR, v: f(i - 13) }))
const at = (ts: string) => (Date.parse(ts) - T0) / HOUR

describe('tide turns and whether the sea level is a tide', () => {
  it('a semidiurnal tide over 26 hours: high, low, high, low, high', () => {
    const s = series((h) => 0.8 * Math.cos((2 * Math.PI * h) / SEMIDIURNAL))
    expect(isTidal(s)).toBe(true)
    expect(tideTurns(s).map((x) => x.kind)).toEqual(['high', 'low', 'high', 'low', 'high'])
  })

  it('a diurnal tide (one high a day) is a tide too', () => {
    expect(isTidal(series((h) => 0.4 * Math.cos((2 * Math.PI * h) / 24.84)))).toBe(true)
  })

  it('a double high water: two highs a couple of hours apart, the small low between them (owner\'s decision)', () => {
    // the M4 overtide flattens high water into two tops (Solent-like)
    const s = series((h) => {
      const th = (2 * Math.PI * h) / SEMIDIURNAL
      return 0.8 * Math.cos(th) - 0.35 * Math.cos(2 * th)
    })
    expect(isTidal(s)).toBe(true)
    const turns = tideTurns(s)
    const highs = turns.filter((x) => x.kind === 'high' && Math.abs(at(x.ts) - 13) < 3)
    expect(highs).toHaveLength(2)
    expect(at(highs[1]!.ts) - at(highs[0]!.ts)).toBeGreaterThan(1.5)
    expect(at(highs[1]!.ts) - at(highs[0]!.ts)).toBeLessThan(4)
    expect(turns.filter((x) => x.kind === 'low' && at(x.ts) > at(highs[0]!.ts) && at(x.ts) < at(highs[1]!.ts))).toHaveLength(1)
  })

  it('a wind surge of 0.5 m in one slow rise is no tide (Baltic), with or without a little wobble', () => {
    expect(isTidal(series((h) => (0.5 * (h + 13)) / 26))).toBe(false)
    expect(isTidal(series((h) => (0.5 * (h + 13)) / 26 + 0.05 * Math.sin(h)))).toBe(false)
  })

  it('too little range, or too few hours', () => {
    expect(isTidal(series((h) => 0.12 * Math.cos((2 * Math.PI * h) / SEMIDIURNAL)))).toBe(false)
    expect(isTidal(series((h) => h, 2))).toBe(false)
  })
})

describe('high and low water at a harbour of the passage', () => {
  const hour = (seaLevel: number) => ({ seaLevel }) as ForecastHour
  it('the forecast starts just before the departure: no turn before it, the next after it', () => {
    // the forecast begins 1 h before the departure: the window is cut on that side
    const times = Array.from({ length: 20 }, (_, i) => new Date(T0 + i * HOUR))
    const hours = times.map((_, i) => hour(0.8 * Math.cos((2 * Math.PI * (i - 4)) / SEMIDIURNAL)))
    const tide = harbourTide(times, hours, T0 + HOUR)!
    expect(tide.before).toBeNull()
    expect(tide.after).toMatchObject({ kind: 'high' })
    expect(Date.parse(tide.after!.ts)).toBeCloseTo(T0 + 4 * HOUR, -5)
  })
})
