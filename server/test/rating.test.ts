import { describe, expect, it } from 'vitest'
import { KNOT } from '../src/tracks/params.ts'
import {
  againstTide,
  rate,
  sailingOf,
  seaLevel,
  shortChop,
  stretches,
  gustLevel,
  windLevel,
  type RatingSample,
  type RatingValues,
} from '../src/weather/rating.ts'
import { darkAt, sunTimes } from '../src/weather/sun.ts'

const RAD = Math.PI / 180
const NM = 1852
const HOUR = 3_600_000
const T0 = Date.UTC(2026, 5, 21, 10, 0)

const values = (v: Partial<RatingValues> = {}): RatingValues => ({
  windSpeed: null,
  windDirection: null,
  windGust: null,
  waveHeight: null,
  wavePeriod: null,
  wavePeakPeriod: null,
  currentDrift: null,
  currentSet: null,
  rain1h: null,
  visibility: null,
  conditionId: null,
  ...v,
})

/** One sample an hour, a mile apart, sailing north. */
const samples = (vs: Array<Partial<RatingValues> | null>): RatingSample[] =>
  vs.map((v, i) => ({ ts: new Date(T0 + i * HOUR).toISOString(), along: i * NM, course: 0, weather: v && values(v) }))

describe('the rating (OhMyWind\'s rules, a cruiser\'s numbers)', () => {
  it('wind in whole knots on Beaufort\'s edges: under 11 / 17 / 22 / 28 / from 28', () => {
    const lv = (kn: number) => windLevel(values({ windSpeed: kn * KNOT }))
    expect([10.4, 10.5, 16.4, 17, 21.4, 21.5, 27.4, 28, 40].map(lv)).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5])
    // 0.18's harsh spots: a reefed F5 (20 kn) is no longer "demanding", 25 kn no longer "dangerous"
    expect([20, 25].map(lv)).toEqual([3, 4])
    expect(windLevel(values())).toBeNull()
  })

  it('sea by the Douglas bands: under 0.5 / 1.25 / 2.5 / 4 m / from 4', () => {
    const lv = (m: number) => seaLevel(values({ waveHeight: m }))
    expect([0.2, 0.5, 1.2, 1.25, 2.49, 2.5, 3.9, 4].map(lv)).toEqual([1, 2, 2, 3, 3, 4, 4, 5])
  })

  it('wind against tide: 15 kn over 1 kn, or 10 kn over 2 kn, flowing against where the wind blows', () => {
    const v = (from: number, set: number, drift = 1, wind = 15) =>
      againstTide(values({ windSpeed: wind * KNOT, windDirection: from * RAD, currentDrift: drift * KNOT, currentSet: set * RAD }))
    expect(v(0, 0)).toBe(true) // wind from the north, the current flows north: straight against it
    expect(v(0, 60)).toBe(true) // 120° off where the wind blows to
    expect(v(0, 61)).toBe(false)
    expect(v(0, 180)).toBe(false) // with it
    expect(v(0, 0, 0.9)).toBe(false)
    expect(v(0, 0, 1.9, 14)).toBe(false) // neither line: 0.18 called 10 kn over 1.5 kn a broken sea
    expect(v(0, 0, 2, 10)).toBe(true) // a strong stream under less wind
    expect(v(0, 0, 3, 9)).toBe(false) // hardly any wind
  })

  it('short chop: from 1 m and steeper than 0.06, by the peak period only', () => {
    expect(shortChop(values({ waveHeight: 1, wavePeakPeriod: 4 }))).toBe(true) // 0.0625
    expect(shortChop(values({ waveHeight: 1.5, wavePeakPeriod: 5 }))).toBe(false) // exactly 0.06
    expect(shortChop(values({ waveHeight: 0.9, wavePeakPeriod: 2 }))).toBe(false) // too low
    expect(shortChop(values({ waveHeight: 0.8, wavePeakPeriod: 3.9 }))).toBe(false) // 0.18 called this chop
    expect(shortChop(values({ waveHeight: 1, wavePeriod: 3 }))).toBe(false) // only a mean period: skipped
  })

  it('the badge is the worst stretch: a broken sea raises only its own stretch (0.18.1, owner\'s decision)', () => {
    // A: 23 kn (level 4), no broken sea; B: 12 kn (2) with wind against tide (+1 = 3)
    const a = { windSpeed: 23 * KNOT, windDirection: 0 }
    const b = { windSpeed: 12 * KNOT, windDirection: 0, currentDrift: 2 * KNOT, currentSet: 0 }
    const { rating, levels } = rate(samples([a, b]))
    expect(levels).toEqual([4, 3])
    expect(rating).toMatchObject({ level: 4, windLevel: 4, broken: true }) // 0.18 said 5
    expect(rating.setBy).toEqual({ wind: 23 * KNOT, gust: null, waveHeight: null, broken: null })
  })

  it('what sets the level: every axis that reaches it, with its worst value (0.18.1, owner\'s decision)', () => {
    const calm = { windSpeed: 8 * KNOT, waveHeight: 0.3 }
    // the owner's case: 18 kn at the departure, 20 kn later, waves 1.4 m in between: all level 3
    const r1 = rate(samples([{ windSpeed: 18 * KNOT, waveHeight: 0.8 }, { windSpeed: 15 * KNOT, waveHeight: 1.4 }, { windSpeed: 20 * KNOT, waveHeight: 1 }, calm])).rating
    expect(r1.level).toBe(3)
    expect(r1.setBy).toEqual({ wind: 20 * KNOT, gust: null, waveHeight: 1.4, broken: null })
    // only the sea reaches it: the wind is not named
    expect(rate(samples([{ windSpeed: 12 * KNOT, waveHeight: 1.6 }])).rating.setBy).toEqual({ wind: null, gust: null, waveHeight: 1.6, broken: null })
    // only a broken sea lifts it: the axes one below there, and the broken sea
    const against = { windSpeed: 15 * KNOT, windDirection: 0, waveHeight: 0.6, currentDrift: 1.2 * KNOT, currentSet: 0 } // 2 + 1
    expect(rate(samples([calm, against])).rating.setBy).toEqual({ wind: 15 * KNOT, gust: null, waveHeight: 0.6, broken: 'windAgainstTide' })
    // an axis reaching the level itself wins over a broken sea elsewhere
    expect(rate(samples([against, { windSpeed: 19 * KNOT }])).rating.setBy).toEqual({ wind: 19 * KNOT, gust: null, waveHeight: null, broken: null })
    expect(rate(samples([null])).rating).toMatchObject({ level: null, setBy: null })
  })

  it('gusts on bands 1.5 times the wind\'s raise the level where they are squally (0.19.1, owner\'s decision)', () => {
    const lv = (kn: number) => gustLevel(values({ windGust: kn * KNOT }))
    expect([16.4, 16.5, 25.4, 25.5, 32, 33, 41, 42].map(lv)).toEqual([1, 2, 2, 3, 3, 4, 4, 5])
    expect(gustLevel(values())).toBeNull()
    // ordinary gusts (1.45 times the wind) leave it alone
    expect(rate(samples([{ windSpeed: 16 * KNOT, windGust: 23 * KNOT }])).rating).toMatchObject({ level: 2, windLevel: 2 })
    // 12 kn gusting 27: no "Light" day; the gusts set it, and their alert counts
    const squall = rate(samples([{ windSpeed: 12 * KNOT, windGust: 27 * KNOT, waveHeight: 0.6 }, { windSpeed: 10 * KNOT, windGust: 14 * KNOT }]))
    expect(squall.levels).toEqual([3, 1])
    expect(squall.rating).toMatchObject({ level: 3, windLevel: 3, seaLevel: 2 })
    expect(squall.rating.setBy).toEqual({ wind: null, gust: 27 * KNOT, waveHeight: null, broken: null })
    expect(squall.rating.warnings.map((w) => [w.kind, w.counts])).toEqual([['gusts', true]])
    // wind and gusts both at the level: both named; gusts where the sea is as high do not count
    const both = rate(samples([{ windSpeed: 18 * KNOT, windGust: 26 * KNOT }, { windSpeed: 14 * KNOT, windGust: 27 * KNOT, waveHeight: 1.3 }])).rating
    expect(both.setBy).toEqual({ wind: 18 * KNOT, gust: 27 * KNOT, waveHeight: 1.3, broken: null })
    expect(both.warnings.find((w) => w.kind === 'gusts')!.counts).toBe(false)
    // a broken sea on top of gusts: one more, the gusts named one below
    const against = { windSpeed: 12 * KNOT, windGust: 18 * KNOT, windDirection: 0, currentDrift: 2 * KNOT, currentSet: 0 }
    expect(rate(samples([against])).rating).toMatchObject({ level: 3, setBy: { wind: 12 * KNOT, gust: 18 * KNOT, waveHeight: null, broken: 'windAgainstTide' } })
  })

  it('one level more for a broken sea, at most 5 and only once', () => {
    const chop = { windSpeed: 30 * KNOT, windDirection: 0, waveHeight: 2, wavePeakPeriod: 5 }
    const against = { windSpeed: 12 * KNOT, windDirection: 0, currentDrift: 2 * KNOT, currentSet: 0 }
    expect(rate(samples([chop])).rating).toMatchObject({ level: 5, windLevel: 5, broken: true })
    expect(rate(samples([against, { ...against, waveHeight: 1, wavePeakPeriod: 4 }])).rating).toMatchObject({ level: 3, broken: true })
  })

  it('alerts from F6 (22 kn) and a moderate sea (1.25 m)', () => {
    const { rating } = rate(samples([{ windSpeed: 21.4 * KNOT, waveHeight: 1.2 }, { windSpeed: 22 * KNOT }, { waveHeight: 1.25 }]))
    expect(rating.warnings.map((w) => [w.kind, w.counts, w.fromAlong / NM])).toEqual([
      ['wind', true, 1],
      ['sea', true, 2],
    ])
  })

  it('alerts that do not change the level: gusts from 26 kn (where the wind is as strong), thunder, rain from 4 mm, visibility under 1 nm', () => {
    const { rating } = rate(
      samples([{ windSpeed: 18 * KNOT, windGust: 26 * KNOT }, { conditionId: 211 }, { rain1h: 4 }, { visibility: 900 }, { visibility: 600 }, { rain1h: 3.9, visibility: 1852 }]),
    )
    expect(rating.level).toBe(3) // the sustained wind's
    expect(rating.warnings.map((w) => [w.kind, w.counts, w.peak])).toEqual([
      ['thunder', false, null], // thunder before gusts, though later (0.18.1)
      ['gusts', false, 26 * KNOT],
      ['rain', false, 4],
      ['visibility', false, 600],
    ])
    const vis = rating.warnings.find((w) => w.kind === 'visibility')!
    expect([vis.fromAlong, vis.toAlong, vis.peakAt]).toEqual([3 * NM, 4 * NM, new Date(T0 + 4 * HOUR).toISOString()])
  })

  it('alerts by importance: those that count first, then thunder, gusts, rain …; within each by time (0.18.1)', () => {
    const { rating } = rate(
      samples([
        { windSpeed: 18 * KNOT, windGust: 29 * KNOT, rain1h: 5 }, // gusts and rain first in time
        { windSpeed: 20 * KNOT, windGust: 28 * KNOT, conditionId: 211 },
        { windSpeed: 23 * KNOT, waveHeight: 1.5 }, // strong wind and a moderate sea, later
      ]),
    )
    expect(rating.warnings.map((w) => w.kind)).toEqual(['wind', 'sea', 'thunder', 'gusts', 'rain'])
    const gusts = rating.warnings.find((w) => w.kind === 'gusts')!
    expect([gusts.peak, gusts.wind]).toEqual([29 * KNOT, 18 * KNOT]) // the mean wind where the gusts peak
    expect(rating.warnings.find((w) => w.kind === 'rain')!.wind).toBeUndefined()
  })

  it('separate stretches are separate alerts; hours without a forecast break them', () => {
    const { rating } = rate(samples([{ rain1h: 5 }, { rain1h: 1 }, { rain1h: 6 }, null, { rain1h: 7 }]))
    expect(rating.warnings.map((w) => [w.fromAlong / NM, w.toAlong / NM])).toEqual([
      [0, 0],
      [2, 2],
      [4, 4],
    ])
    expect(rating.coveredUntil).toBeNull() // the last sample has a forecast
  })

  it('edge cases: inland (no waves), no forecast at all, no course (QA review)', () => {
    // inland: the wind alone, no sea level, no sea alerts
    const inland = rate(samples([{ windSpeed: 18 * KNOT }, { windSpeed: 12 * KNOT }])).rating
    expect(inland).toMatchObject({ level: 3, windLevel: 3, seaLevel: null, broken: false, setBy: { wind: 18 * KNOT, gust: null, waveHeight: null, broken: null } })
    expect(inland.warnings).toEqual([])
    // no forecast anywhere (or only empty hours): no level, only the darkness, which needs none
    const night = { ts: new Date(Date.UTC(2026, 11, 21, 22, 0)).toISOString(), along: 2 * NM, latitude: 54.5, longitude: 10.3 }
    for (const empty of [samples([null, null, null]), samples([{}, {}])]) {
      const { rating, levels } = rate(empty, night)
      expect(rating).toMatchObject({ level: null, setBy: null, windLevel: null, seaLevel: null, broken: false })
      expect(rating.warnings.map((w) => w.kind)).toEqual(['darkArrival'])
      expect(levels.every((l) => l === null)).toBe(true)
    }
    // no course (a point with no direction): chop is never "following", so it counts
    const chop = { windSpeed: 12 * KNOT, windDirection: 180 * RAD, waveHeight: 1.2, wavePeakPeriod: 4 }
    const noCourse = rate(samples([chop]).map((x) => ({ ...x, course: null }))).rating
    expect(noCourse.level).toBe(3) // light (12 kn, 1.2 m) + 1
    expect(noCourse.warnings.find((w) => w.kind === 'shortChop')!.counts).toBe(true)
    expect(rate(samples([chop])).rating.level).toBe(2) // sailing north before a southerly: following, no extra level
  })

  it('the strong-wind alert by the rounded knot, its peak raw: 21.6 kn alerts, as "22 kn" on the page', () => {
    const w = rate(samples([{ windSpeed: 21.6 * KNOT }, { windSpeed: 21.4 * KNOT }])).rating.warnings
    expect(w.map((x) => x.kind)).toEqual(['wind'])
    expect(w[0]!.peak).toBeCloseTo(21.6 * KNOT, 9)
    expect(w[0]!.to).toBe(w[0]!.from) // 21.4 kn rounds to 21: not strong
  })

  it('an arrival after dark, with the sunset before it; none by day', () => {
    // Kiel in midwinter: the sun sets about 15:00 UTC
    const kiel = { latitude: 54.33, longitude: 10.15, along: 10 * NM }
    const evening = rate([], { ...kiel, ts: '2026-12-21T18:00:00Z' }).rating.warnings
    expect(evening).toHaveLength(1)
    expect(evening[0]).toMatchObject({ kind: 'darkArrival', from: '2026-12-21T18:00:00Z', counts: false })
    const sunset = Date.parse(evening[0]!.peakAt!)
    expect(sunset).toBeGreaterThan(Date.parse('2026-12-21T14:30:00Z'))
    expect(sunset).toBeLessThan(Date.parse('2026-12-21T15:15:00Z'))
    expect(rate([], { ...kiel, ts: '2026-12-21T12:00:00Z' }).rating.warnings).toEqual([])
    // before sunrise: the sunset of the day before
    const early = rate([], { ...kiel, ts: '2026-12-22T05:00:00Z' }).rating.warnings[0]!
    expect(Date.parse(early.peakAt!)).toBeLessThan(Date.parse('2026-12-21T15:15:00Z'))
  })

  it('after sunset until civil dusk, then after dark until sunrise (0.18.1, sailor review S7)', () => {
    const kiel = { latitude: 54.33, longitude: 10.15, along: 10 * NM }
    // sunset about 14:55 UTC, civil dusk about 15:40 UTC, sunrise about 07:35 UTC
    const twilight = rate([], { ...kiel, ts: '2026-12-21T15:15:00Z' }).rating.warnings[0]!
    expect(twilight).toMatchObject({ kind: 'darkArrival', afterDusk: false, beforeSunrise: false })
    const morning = rate([], { ...kiel, ts: '2026-12-22T07:15:00Z' }).rating.warnings[0]!
    expect(morning).toMatchObject({ kind: 'darkArrival', afterDusk: false, beforeSunrise: true })
    // dark at noon in the polar night: neither
    expect(rate([], { latitude: 70, longitude: 20, along: 0, ts: '2026-12-21T10:40:00Z' }).rating.warnings[0]).toMatchObject({ peakAt: null, beforeSunrise: false })
    const dark = rate([], { ...kiel, ts: '2026-12-21T16:15:00Z' }).rating.warnings[0]!
    expect(dark).toMatchObject({ kind: 'darkArrival', afterDusk: true })
    const sunrise = Date.parse(dark.sunrise!)
    expect(sunrise).toBeGreaterThan(Date.parse('2026-12-22T07:20:00Z'))
    expect(sunrise).toBeLessThan(Date.parse('2026-12-22T07:50:00Z'))
    // before sunrise: that morning's
    const early = rate([], { ...kiel, ts: '2026-12-22T05:00:00Z' }).rating.warnings[0]!
    expect(Date.parse(early.sunrise!)).toBe(sunrise)
  })
})

describe('the wind on the course (2026-12-17, owner\'s decisions)', () => {
  it('a beat under 45° off the bow, close-hauled to 60°, reaching to 120°, then downwind; too light under 7 kn first (6 until 2026-12-20)', () => {
    const at = (deg: number, kn = 12) => sailingOf(values({ windSpeed: kn * KNOT, windDirection: deg * RAD }), 0)
    expect([0, 44, 44.6, 45, 60, 60.4, 61, 120, 121, 180, 315].map((d) => at(d))).toEqual([
      'beat', 'beat', 'closeHauled', 'closeHauled', 'closeHauled', 'closeHauled', 'reaching', 'reaching', 'downwind', 'downwind', 'closeHauled',
    ]) // 315°: 45° off the bow, the other side
    expect([at(0, 6.4), at(0, 6.5), at(0, 6.6)]).toEqual(['light', 'beat', 'beat']) // by the whole knot, as shown
    expect(sailingOf(values({ windSpeed: 4 * KNOT }), null)).toBe('light') // no direction needed for a calm
    expect(sailingOf(values({ windSpeed: 12 * KNOT }), 0)).toBeNull() // no direction
    expect(sailingOf(values({ windSpeed: 12 * KNOT, windDirection: 0 }), null)).toBeNull() // no course
    expect(sailingOf(values({ windDirection: 0 }), 0)).toBeNull() // no speed
  })

  it('each sample stands for half the way to its neighbours; they add up to the passage', () => {
    const s = samples([{}, {}, {}, {}])
    expect(stretches(s).map((x) => x / NM)).toEqual([0.5, 1, 1, 0.5])
    expect(stretches([])).toEqual([])
  })

  it('the owner\'s case: a dead beat in 10 kn stays easy, with an upwind alert', () => {
    const beat = { windSpeed: 10 * KNOT, windDirection: 0, waveHeight: 0.4 } // from the north, sailing north
    const { rating } = rate(samples([beat, beat, beat, beat, beat]))
    expect(rating.level).toBe(1)
    expect(rating.warnings).toHaveLength(1)
    const w = rating.warnings[0]!
    expect(w).toMatchObject({ kind: 'upwind', counts: false, peak: 0, distance: 4 * NM })
    expect('extra' in w).toBe(false)
  })

  it('the closest angle is the peak; a beat or a calm under 2 nm is no alert', () => {
    const wind = (deg: number, kn = 12) => ({ windSpeed: kn * KNOT, windDirection: deg * RAD })
    // 1 nm apart: 0.5 + 1 + 1 = 2.5 nm of beat, closest 20°, then a reach
    const long = rate(samples([wind(40), wind(20), wind(30), wind(90), wind(90)])).rating
    const up = long.warnings.find((w) => w.kind === 'upwind')!
    expect([up.peak! / RAD, up.distance! / NM, up.peakAt]).toEqual([expect.closeTo(20, 9), 2.5, new Date(T0 + HOUR).toISOString()])
    // one point at a bend (1 nm), and a calm of 1.5 nm: no alerts
    const short = rate(samples([wind(90), wind(10), wind(90), wind(90, 4), wind(90, 3)])).rating
    expect(short.warnings).toEqual([])
    // a long calm: the lowest wind
    const calm = rate(samples([wind(90, 5), wind(90, 2), wind(90, 4), wind(90, 5)])).rating
    expect(calm.warnings.map((w) => [w.kind, w.peak, w.distance! / NM])).toEqual([['lightWind', 2 * KNOT, 3]])
    // under 7 kn since 2026-12-20 (owner's decision): 6 kn is too little wind, 7 kn is not
    expect(rate(samples([wind(90, 6), wind(90, 6), wind(90, 6), wind(90, 6)])).rating.warnings.map((w) => w.kind)).toEqual(['lightWind'])
    expect(rate(samples([wind(90, 7), wind(90, 7), wind(90, 7), wind(90, 7)])).rating.warnings).toEqual([])
  })

  it('in the alerts\' order after thunder, before gusts; the calm after gusts; not past the forecast', () => {
    const up = { windSpeed: 20 * KNOT, windDirection: 0, windGust: 27 * KNOT }
    const { rating } = rate(samples([{ windSpeed: 2 * KNOT, conditionId: 211 }, { windSpeed: 2 * KNOT }, { windSpeed: 2 * KNOT }, up, up, up, null]))
    expect(rating.warnings.map((w) => w.kind)).toEqual(['thunder', 'upwind', 'gusts', 'lightWind'])
    // the last point before the forecast ends: half the way on both sides
    expect(rating.warnings.find((w) => w.kind === 'upwind')!.distance).toBe(3 * NM)
  })
})

describe('sun times', () => {
  it('polar day and night', () => {
    expect(sunTimes(78, 15, new Date('2026-06-21T12:00:00Z'))).toMatchObject({ polar: 'day' })
    expect(darkAt(78, 15, Date.parse('2026-06-21T00:00:00Z'))).toEqual({ dark: false, sunset: null, afterDusk: false, sunrise: null })
    expect(darkAt(78, 15, Date.parse('2026-12-21T12:00:00Z'))).toEqual({ dark: true, sunset: null, afterDusk: true, sunrise: null })
    // midsummer at Trondheim (63.4° N): the sun sets, but it never gets darker than civil twilight
    expect(darkAt(63.43, 10.4, Date.parse('2026-06-21T23:00:00Z'))).toMatchObject({ dark: true, afterDusk: false })
  })

  it('far from Greenwich: a local evening in the next UTC day is still the evening (Fiji, 178° E)', () => {
    // 19:00 local (UTC+12) = 07:00 UTC; 13:00 local = 01:00 UTC
    expect(darkAt(-18, 178, Date.parse('2026-06-21T07:00:00Z')).dark).toBe(true)
    expect(darkAt(-18, 178, Date.parse('2026-06-21T01:00:00Z')).dark).toBe(false)
  })
})
