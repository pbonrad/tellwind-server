import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import type { BoatWithStatus, PassageSailIndex, PlannedRoute, RouteRating, RouteRatingWarning, RouteWeather as Answer, RouteDepartures as Departures, RouteCurrent, RouteDeparture, RouteWeatherPoint, RouteWeatherSample, RouteWeatherValues, RouteWater } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { applyUnits } from '../src/format/units.ts'
import { dayKey, formatDay, formatTime, formatWeekdayTime, formatWeekdayDay } from '../src/format/time.ts'
import { usePassageChoice } from '../src/planned/passageChoice.ts'
import { DepartureRow } from '../src/planned/DepartureRow.tsx'
import { RouteWeather } from '../src/planned/RouteWeather.tsx'
import { hourOk, pickerDays } from '../src/planned/DeparturePicker.tsx'
import { routeChartData, routeDecoration } from '../src/planned/RouteWeatherCharts.tsx'
import { forecastStopsAt, routeWeatherQuery } from '../src/planned/routeWeather.ts'
import { alertLabel, alertsAt, alertStretch, levelStretches, sampleAlong } from '../src/weather/passage.ts'
import { alongNearest, positionAlong, sliceLine } from '../src/map/geometry.ts'
import { markerSamples, nearestSample, noteWindows } from '../src/weather/timeline.ts'
import { badgeTurn, markerWhen, topicBadge } from '../src/weather/badges.ts'
import type { RouteWeatherMap } from '../src/planned/RouteWeather.tsx'
import { TopicTable } from '../src/weather/TopicTable.tsx'
import { angleText, currentFrom } from '../src/weather/pointOfSail.ts'
import { AlertsList, alertShort, alertText, alertWhen, mergeAlerts } from '../src/weather/AlertsList.tsx'
import { NO_DETAILS } from './boat.ts'

/** A topic's tile (its name first in its accessible name). */
const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
import { topicHasData, topicSummary } from '../src/weather/topics.ts'
import { RatingBadge, sailIndexText, setByText, tileText } from '../src/weather/WeatherOverview.tsx'

/** The charts' drag (2026-12-19): the last chart's `onPan`, to drag it from a test. */
const charts = vi.hoisted(() => ({ onPan: undefined as undefined | ((hours: number, done: boolean) => void) }))
vi.mock('../src/charts/TimeChart.tsx', () => ({
  smallStep: () => 0.5,
  TimeChart: (p: { label: string; decorate?: { marked?: unknown[]; lines?: number[] }; arrows?: { turn: Array<number | null> }; onPan?: (hours: number, done: boolean) => void; holdScale?: boolean }) => {
    charts.onPan = p.onPan
    return <div data-testid="chart" aria-label={p.label} data-marked={p.decorate?.marked?.length ?? 0} data-lines={p.decorate?.lines?.join(' ')} data-hold={p.holdScale ? 'yes' : 'no'} data-arrows={p.arrows ? p.arrows.turn.map((x) => (x === null ? '-' : x.toFixed(2))).join(' ') : undefined} />
  },
}))

const KNOT = 1852 / 3600
const NM = 1852
const T0 = Date.UTC(2026, 5, 21, 10, 0)
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const RADIANS = Math.PI / 180

function values(hourMin: number, v: Partial<RouteWeatherValues> = {}): RouteWeatherValues {
  return {
    ts: iso(hourMin), temperature: 288, feelsLike: 287, windSpeed: 6, windDirection: 4, windGust: 9, precipitation: 0.2, rain1h: null,
    conditionId: 802, description: 'scattered clouds', icon: '03d', visibility: 10000, waveHeight: 0.6, waveDirection: 4, wavePeriod: 3,
    wavePeakPeriod: 4, currentDrift: null, currentSet: null, seaLevel: null, ...v,
  }
}

/** Points every mile due north from 54° N at 5 kn (12 min apart), weather of the nearest full hour. */
function points(n: number, at: (i: number) => Partial<RouteWeatherPoint> = () => ({})): RouteWeatherPoint[] {
  return Array.from({ length: n }, (_, i) => ({
    along: i * NM,
    position: { latitude: 54 + i / 60, longitude: 10 },
    ts: iso(i * 12),
    direction: 0,
    weather: values(Math.round((i * 12) / 60) * 60),
    level: 2,
    ...at(i),
  }))
}

function answer(pts: RouteWeatherPoint[], timeline: RouteWeatherSample[] = []): Answer {
  return {
    reverse: false, from: 0, depart: iso(0), arrive: pts.at(-1)!.ts, speed: 5 * KNOT, distance: pts.at(-1)!.along, forecastEnd: iso(7 * 24 * 60),
    settings: { gustKn: 25, thunder: true }, points: pts, timeline,
    harbourTides: { departure: null, arrival: null },
    rating: { level: 2, setBy: null, windLevel: 2, seaLevel: 2, broken: false, coveredUntil: null, warnings: [] },
    sailIndex: null,
    pace: { current: 0, currentKnown: 0, currentRough: false, locks: { count: 0, seconds: 0 }, bridges: { count: 0, seconds: 0 }, stops: [], way: 'ready', airHeight: true },
    source: 'open-meteo', simulated: false,
  }
}

const LINE = [
  [10, 54],
  [10, 54 + 10 / 60],
]

describe('weather along a route (pure)', () => {
  it('the query: direction, speed, departure only when chosen', () => {
    expect(routeWeatherQuery({ reverse: true, depart: null, speed: 2.57222 })).toEqual({ reverse: true, speed: 2.5722 })
    expect(routeWeatherQuery({ reverse: false, depart: iso(60), speed: 3 })).toEqual({ reverse: false, speed: 3, depart: iso(60) })
  })

  it('marker places (0.18): the departure, every 2 hours sailed, the arrival; at most 12, more apart on long passages', () => {
    // a timeline from 1 h before a departure at 10:30 to 6 h after an arrival `hours` later, hourly and at both
    const tl = (hours: number) => {
      const depart = T0 + 30 * 60_000
      const arrive = depart + hours * 3_600_000
      const ts = [T0 - 3_600_000, depart]
      for (let t = T0 + 3_600_000; t < arrive; t += 3_600_000) ts.push(t)
      ts.push(arrive, arrive + 3_600_000)
      return {
        depart: new Date(depart).toISOString(),
        arrive: new Date(arrive).toISOString(),
        timeline: ts.map((t) => ({ ts: new Date(t).toISOString(), phase: t < depart ? 'before' : t > arrive ? 'after' : 'passage' }) as RouteWeatherSample),
      }
    }
    const hoursOf = (a: ReturnType<typeof tl>) => markerSamples(a).map((i) => (Date.parse(a.timeline[i]!.ts) - Date.parse(a.depart)) / 3_600_000)
    expect(hoursOf(tl(1.5))).toEqual([0, 1.5]) // departure and arrival only
    expect(hoursOf(tl(7))).toEqual([0, 1.5, 3.5, 5.5, 7]) // full hours nearest 2, 4, 6 h (10:30 + 2 h → 12:00 and 13:00 tie: the first)
    const long = tl(66) // every 6 h (66 / 11): 0, 5.5 … 59.5, 66
    expect(markerSamples(long)).toHaveLength(12)
    expect(hoursOf(long).at(-1)).toBe(66)
    expect(markerSamples(tl(160)).length).toBeLessThanOrEqual(12)
    expect(markerSamples({ ...long, timeline: [] })).toEqual([])
  })

  it("a marker's second row: the time and the distance sailed, the weekday on a later day (2026-12-19)", () => {
    const first = '2026-12-19T10:00:00Z'
    const later = '2026-12-19T14:00:00Z'
    const nextDay = '2026-12-20T02:00:00Z'
    expect(markerWhen(later, 18_520, first)).toEqual({ time: formatTime(later), distance: '10 nm' })
    expect(markerWhen(first, 0, first)).toEqual({ time: formatTime(first), distance: '0 nm' })
    expect(markerWhen(later, null, first)).toEqual({ time: formatTime(later), distance: null })
    const day = dayKey(nextDay) === dayKey(first) ? formatTime(nextDay) : formatWeekdayTime(nextDay)
    expect(markerWhen(nextDay, 18_520, first).time).toBe(day)
    applyUnits({ speed: 'kmh', wind: 'kmh', distance: 'km', depth: 'm', temperature: 'c', pressure: 'hpa' })
    try {
      expect(markerWhen(later, 18_520, first).distance).toBe('19 km')
    } finally {
      applyUnits(undefined)
    }
  })

  it('angles to the course with PT / STBD (0.18)', () => {
    expect(angleText(40 * RADIANS, 0)).toBe('40° STBD')
    expect(angleText(-100 * RADIANS, 0)).toBe('100° PT')
    expect(angleText(Math.PI, 0)).toBe('180°')
    expect(angleText(null, 0)).toBeNull()
    expect(currentFrom(0)).toBe(Math.PI) // flows north: comes from the south
    expect(currentFrom(null)).toBeNull()
  })

  it("the table for screen readers says the angle with its side", () => {
    applyUnits(undefined)
    const row = (min: number, dir: number) => ({ ts: iso(min), along: 0, course: 0, weather: values(min, { windDirection: dir * RADIANS }) })
    const rows = [row(0, 40), row(60, -100), row(120, 180)].map((r, i) => ({ i, row: r, next: undefined }))
    render(<TopicTable rows={rows} topic="wind" label="Wind" onPick={() => {}} />)
    const cells = [...document.querySelectorAll('tbody tr')].filter((tr) => tr.children.length > 1).map((tr) => tr.lastElementChild!)
    expect(cells.map((c) => c.textContent)).toEqual(['40° STBD', '100° PT', '180°'])
    expect(document.querySelector('.topic-table')).toHaveClass('visually-hidden') // the chart and the map say it to the eye
  })

  it('the hours a topic’s sailing notes cover, half an hour either side; alerts mark none (2026-12-17)', () => {
    const warn = (kind: RouteRatingWarning['kind'], from: number, to: number): RouteRatingWarning => ({
      kind, from: iso(from), to: iso(to), fromAlong: 0, toAlong: 0, peak: 1, peakAt: iso(from), counts: false,
    })
    const ws = [warn('gusts', 60, 120), warn('sea', 0, 0), warn('darkArrival', 300, 300)]
    expect(sliceLine([[10, 54], [10, 54.1], [10.1, 54.1]], 2, 0.5, 1.5)).toHaveLength(3) // keeps the bend
    // a beat and too little wind are sailing notes (2026-12-17): only a beat's hours are marked (2026-12-27), the chart's line shows the other; the alerts' none
    const notes = [...ws, warn('upwind', 200, 260), warn('lightWind', 0, 0)]
    expect(noteWindows(notes, 'wind')).toEqual([
      { from: T0 + 170 * 60_000, to: T0 + 290 * 60_000 },
    ])
    expect(noteWindows(notes, 'waves')).toEqual([])
    // one after the other: the margins meet half way, never drawn twice (owner's report: it looked like both)
    expect(noteWindows([warn('lightWind', 0, 20), warn('upwind', 40, 200)], 'wind')).toEqual([
      { from: T0 + 30 * 60_000, to: T0 + 230 * 60_000 },
    ])
  })

  it('the outlined boat sits on the route’s own line, heading the way it sails; where the forecast ends', () => {
    // north 1 nm, then east: 1.5 nm along lies on the second leg, not on a straight line from start to end
    const bend = [[10, 54], [10, 54 + 1 / 60], [10 + 1 / 60 / Math.cos((54 * Math.PI) / 180), 54 + 1 / 60]]
    const length = 2 * NM
    const mid = positionAlong(false, bend, length, 1.5 * NM)
    expect(mid.position.latitude).toBeCloseTo(54 + 1 / 60, 6)
    expect(mid.position.longitude).toBeGreaterThan(10.005)
    expect(mid.direction!).toBeCloseTo(Math.PI / 2, 1) // east
    const back = positionAlong(true, bend, length, 0.5 * NM) // from the end: the same spot, sailed west
    expect(back.position.longitude).toBeCloseTo(mid.position.longitude, 6)
    expect(back.direction!).toBeCloseTo((3 * Math.PI) / 2, 1)
    expect(positionAlong(false, bend, length, 0).direction).toBeCloseTo(0, 6) // north from the start
    expect(positionAlong(false, bend, length, 5 * NM).position.latitude).toBeCloseTo(54 + 1 / 60, 6) // beyond the end: the end
    // across the 180° meridian the short way (0.18.1, QA review)
    const dateLine = [[179.5, -17], [-179.5, -17]]
    const half = positionAlong(false, dateLine, 57 * NM, 28.5 * NM).position.longitude
    expect(Math.abs(half)).toBeCloseTo(180, 6)
    expect(sliceLine(dateLine, 57 * NM, 14.25 * NM, 42.75 * NM).map(([lon]) => lon)).toEqual([expect.closeTo(179.75, 6), expect.closeTo(-179.75, 6)])
    const pts = points(3)
    expect(forecastStopsAt(pts)).toBeNull()
    expect(forecastStopsAt(points(3, (i) => (i === 2 ? { weather: null } : {})))).toBe(iso(24))
  })

  it('the mouse on the route’s line: the distance along to the nearest point, the passage’s sample nearest it (2026-12-18)', () => {
    const bend = [[10, 54], [10, 54 + 1 / 60], [10 + 1 / 60 / Math.cos((54 * Math.PI) / 180), 54 + 1 / 60]]
    const length = 2 * NM
    // a little off the second leg, halfway along it
    const mid = positionAlong(false, bend, length, 1.5 * NM).position
    expect(alongNearest(false, bend, length, mid.longitude, mid.latitude + 0.001) / NM).toBeCloseTo(1.5, 2)
    expect(alongNearest(true, bend, length, mid.longitude, mid.latitude + 0.001) / NM).toBeCloseTo(0.5, 2)
    expect(alongNearest(false, bend, length, 9.9, 53.9)).toBe(0) // beyond the start: the start
    // across the 180° meridian the short way
    expect(alongNearest(false, [[179.5, -17], [-179.5, -17]], 57 * NM, -179.75, -17) / NM).toBeCloseTo(42.75, 1)
    const timeline = [
      { phase: 'before', along: 0 },
      { phase: 'passage', along: 0 },
      { phase: 'passage', along: 1000 },
      { phase: 'passage', along: 2000 },
      { phase: 'after', along: 2000 },
    ]
    expect(sampleAlong(timeline, 0)).toBe(1) // the departure, not the hours before it
    expect(sampleAlong(timeline, 1400)).toBe(2)
    expect(sampleAlong(timeline, 5000)).toBe(3)
    expect(sampleAlong([], 0)).toBeNull()
  })

  it('chart data in display units; departure, arrival and the alert hours inside the passage', () => {
    applyUnits(undefined)
    const sample = (min: number, phase: RouteWeatherSample['phase']): RouteWeatherSample => ({
      ts: iso(min), phase, along: 0, position: { latitude: 54, longitude: 10 }, direction: 0, weather: values(min, { windSpeed: 10 * KNOT, waveHeight: null }),
    })
    const timeline = [
      sample(-120, 'before'),
      sample(-60, 'before'),
      sample(0, 'passage'),
      sample(60, 'passage'),
      sample(120, 'after'),
      sample(180, 'after'),
    ]
    const d = routeChartData(timeline)
    expect(d.x).toEqual(timeline.map((s) => Date.parse(s.ts) / 1000))
    expect(d.y.wind![0]).toBeCloseTo(10, 6)
    expect(d.y.waves).toEqual([null, null, null, null, null, null])
    expect(d.y.angle!.every((v) => v === null)).toBe(true) // no wind angle chart on routes (owner's wish, 0.18): the table and the map say it
    // rain's bars (0.18.1): one per whole hour; a sample between the hours (the departure's own) draws none
    const wet = [0, 37, 60].map((min) => ({ ...sample(min, 'passage'), weather: values(min, { rain1h: 1.2 }) }))
    const r = routeChartData(wet)
    expect(r.y.rain).toEqual([1.2, 1.2, 1.2])
    expect(r.y['rain:bars']).toEqual([1.2, null, 1.2])
    const deco = routeDecoration({ depart: iso(0), arrive: iso(100) })
    expect(deco.lines).toEqual([T0 / 1000, T0 / 1000 + 6000])
    expect(deco.marked).toBeUndefined() // alerts mark no hours (2026-12-17, owner's decision)
    expect(deco.noted).toEqual([])
    const noted = routeDecoration({ depart: iso(0), arrive: iso(100) }, [
      { from: T0 - 30 * 60_000, to: T0 + 30 * 60_000 },
      { from: T0 + 60 * 60_000, to: T0 + 200 * 60_000 },
    ]).noted
    // inside the passage only
    expect(noted).toEqual([
      { from: T0 / 1000, to: T0 / 1000 + 1800, label: 'Upwind' },
      { from: T0 / 1000 + 3600, to: T0 / 1000 + 6000, label: 'Upwind' },
    ])
  })
})

describe('the overview (0.18, pure)', () => {
  it('the rain tile: the highest chance, and the most in an hour always, none too (owner\u2019s wish)', () => {
    applyUnits(undefined)
    const rain = (amount: number | null) => tileText('rain', { rain: { chance: 0.37, amount } } as Parameters<typeof tileText>[1])
    expect(rain(1.4)).toEqual({ value: '37 %', sub: 'max 1.4 mm/h' })
    expect(rain(0)).toEqual({ value: '37 %', sub: '0 mm/h' })
    expect(rain(null)).toEqual({ value: '37 %', sub: null }) // no amount in the forecast
  })

  it('over the passing times: ranges, highs, the peak period of the highest wave, the tide at the harbours', () => {
    const vs = [
      values(0, { windSpeed: 4, windGust: 7, waveHeight: 0.5, wavePeakPeriod: 3, precipitation: 0.1, rain1h: 0.2, temperature: 285, feelsLike: 283, seaLevel: -0.2, currentDrift: 0.3 }),
      values(60, { windSpeed: 8, windGust: 12, waveHeight: 1.1, wavePeakPeriod: 5, precipitation: 0.6, rain1h: null, temperature: 289, feelsLike: 288, seaLevel: 0.5, currentDrift: 0.7 }),
      null,
    ]
    const turn = (kind: 'high' | 'low', min: number) => ({ kind, ts: iso(min), height: kind === 'high' ? 1 : -1 })
    const s = topicSummary(vs, { departure: { before: turn('low', -100), after: turn('high', 200) }, arrival: { before: turn('high', 300), after: turn('low', 600) } }, iso(400))
    expect(s.wind).toEqual({ min: 4, max: 8, gust: 12 })
    expect(s.waves).toEqual({ max: 1.1, period: 5 })
    expect(s.current).toEqual({ max: 0.7 })
    expect(s.rain).toEqual({ chance: 0.6, amount: 0.2 })
    expect(s.temperature).toEqual({ min: 285, max: 289, feelsMin: 283 })
    expect(s.tide!.departure).toMatchObject({ kind: 'high' }) // the first after the departure
    // the nearest to the arrival is the high water 100 min after the departure's: the same tide, so the next one
    expect(s.tide!.arrival).toMatchObject({ kind: 'low', ts: iso(600) })
    expect(s.tide!.range).toBeCloseTo(0.7, 6)
    expect(topicHasData(vs, 'current')).toBe(true)
    expect(topicHasData([values(0)], 'tide')).toBe(false)
  })

  it('the tide tile: never a turn before the departure, never the same twice, the day where not today (0.18.1)', () => {
    applyUnits(undefined)
    const turn = (kind: 'high' | 'low', min: number) => ({ kind, ts: iso(min), height: 1 })
    const sum = (departure: Parameters<typeof topicSummary>[1]['departure'], arrival: Parameters<typeof topicSummary>[1]['arrival'], arrive = 400) =>
      topicSummary([values(0, { seaLevel: 0.4 })], { departure, arrival }, iso(arrive))
    // the forecast ends before a turn after the departure: none, not the one before it
    expect(sum({ before: turn('high', -100), after: null }, null).tide!.departure).toBeNull()
    // a short hop: the same high water at both ends, and nothing after the arrival: shown once
    expect(sum({ before: null, after: turn('high', 200) }, { before: turn('high', 230), after: turn('high', 260) }).tide!.arrival).toBeNull()
    // a long passage: the nearest at the arrival, another tide
    expect(sum({ before: null, after: turn('high', 200) }, { before: turn('low', 3000), after: turn('high', 3400) }, 3100).tide!.arrival).toMatchObject({ kind: 'low' })
    // today the time, another day with the weekday (from local noon: no time zone puts midnight in between)
    const noon = new Date(2026, 5, 21, 12, 0)
    const at = (h: number) => new Date(noon.getTime() + h * 3_600_000).toISOString()
    const tile = tileText(
      'tide',
      topicSummary([values(0, { seaLevel: 0.4 })], { departure: { before: null, after: { kind: 'high', ts: at(2), height: 1 } }, arrival: { before: { kind: 'low', ts: at(48), height: 0 }, after: null } }, at(48)),
      noon,
    )!
    const nb = (x: string) => x.replaceAll(' ', '\u00a0') // a turn never breaks inside
    expect(tile.value).toBe(nb(`HW ${formatTime(at(2))}`))
    expect(tile.sub).toBe(`→ ${nb(`LW ${formatWeekdayTime(at(48))}`)}`)
    // the second turn on the first one's day (not today): no day again, so the line fits the tile (2026-12-17)
    const later = tileText(
      'tide',
      topicSummary([values(0, { seaLevel: 0.4 })], { departure: { before: null, after: { kind: 'low', ts: at(23), height: 0 } }, arrival: { before: { kind: 'high', ts: at(29), height: 1 }, after: null } }, at(29)),
      noon,
    )!
    expect([later.value, later.sub]).toEqual([nb(`LW ${formatWeekdayTime(at(23))}`), `→ ${nb(`HW ${formatTime(at(29))}`)}`])
  })

  it('the current tile says it is the most (0.18.1)', () => {
    applyUnits(undefined)
    expect(tileText('current', { current: { max: 0.514444 } } as Parameters<typeof tileText>[1])).toEqual({ value: 'max 1.0 kn', sub: null })
  })
})

describe('the map (0.18, pure)', () => {
  it('the route line by level: half way to the neighbours, the same levels joined, beyond the forecast 0; reversed from the end', () => {
    const pts = points(5, (i) => ({ level: [2, 2, 4, null, null][i]! }))
    const stretches = levelStretches({ points: pts, reverse: false }, LINE, 10 * NM)
    expect(stretches.map((x) => x.properties.level)).toEqual([2, 4, 0])
    const lat = (x: (typeof stretches)[number], end: 0 | -1) => (end === 0 ? x.geometry.coordinates[0]![1]! : x.geometry.coordinates.at(-1)![1]!)
    expect(lat(stretches[0]!, -1)).toBeCloseTo(54 + 1.5 / 60, 4)
    expect(lat(stretches[1]!, 0)).toBeCloseTo(54 + 1.5 / 60, 4)
    expect(lat(stretches[1]!, -1)).toBeCloseTo(54 + 2.5 / 60, 4)
    const back = levelStretches({ points: pts, reverse: true }, LINE, 10 * NM)
    // sailed from the route's end: the first stretch lies at its end (its line runs the route's way)
    expect(lat(back[0]!, -1)).toBeCloseTo(54 + 10 / 60, 4)
    expect(lat(back[0]!, 0)).toBeCloseTo(54 + 8.5 / 60, 4)
    expect(levelStretches({ points: [], reverse: false }, LINE, 10 * NM)).toEqual([])
  })

  it("an alert's stretch: half way to the neighbouring points, so one point shows too; reversed from the end (2026-12-17)", () => {
    const pts = points(5)
    const lat = (x: ReturnType<typeof alertStretch>[number], end: 0 | -1) => (end === 0 ? x.geometry.coordinates[0]![1]! : x.geometry.coordinates.at(-1)![1]!)
    const [run] = alertStretch({ points: pts, reverse: false }, { fromAlong: NM, toAlong: 2 * NM }, LINE, 10 * NM)
    expect([lat(run!, 0), lat(run!, -1)]).toEqual([expect.closeTo(54 + 0.5 / 60, 4), expect.closeTo(54 + 2.5 / 60, 4)])
    const [one] = alertStretch({ points: pts, reverse: false }, { fromAlong: 4 * NM, toAlong: 4 * NM }, LINE, 10 * NM)
    expect([lat(one!, 0), lat(one!, -1)]).toEqual([expect.closeTo(54 + 3.5 / 60, 4), expect.closeTo(54 + 4 / 60, 4)])
    const [back] = alertStretch({ points: pts, reverse: true }, { fromAlong: 0, toAlong: 0 }, LINE, 10 * NM)
    expect([lat(back!, 0), lat(back!, -1)]).toEqual([expect.closeTo(54 + 9.5 / 60, 4), expect.closeTo(54 + 10 / 60, 4)])
    expect(alertStretch({ points: [], reverse: false }, { fromAlong: 0, toAlong: 0 }, LINE, 10 * NM)).toEqual([])
  })

  it('the alerts a moment under way lies in, by the stretch the map marks; the mark on the boat’s badge (2026-12-18)', () => {
    applyUnits(undefined)
    const pts = points(5)
    const w = (kind: RouteRatingWarning['kind'], fromAlong: number, toAlong: number, counts = false): RouteRatingWarning => ({
      kind, from: iso(0), to: iso(60), fromAlong, toAlong, peak: 900, peakAt: iso(30), counts,
    })
    const alerts = mergeAlerts([w('visibility', NM, NM), w('upwind', 3 * NM, 4 * NM), w('visibility', 4 * NM, 4 * NM)])
    const at = (along: number, phase = 'passage') => alertsAt({ points: pts }, alerts, { phase, along }).map((a) => [a.alert.kind, a.runs.length])
    expect(at(1.4 * NM)).toEqual([['visibility', 1]]) // half way to the next point still marked
    expect(at(1.6 * NM)).toEqual([])
    expect(at(4 * NM)).toEqual([['visibility', 1], ['upwind', 1]]) // the later run only
    expect(at(4 * NM, 'after')).toEqual([]) // after arrival: none
    expect(alertLabel([])).toBeNull()
    expect(alertLabel(alerts)!.label).toBe(alerts.map(alertShort).join(', '))
  })

  it("a topic's badge: arrow, value, angle (PT / STBD), the tide's way", () => {
    applyUnits(undefined)
    const w = values(0, { windSpeed: 6, windGust: 9, windDirection: 40 * RADIANS, currentDrift: 0.8, currentSet: Math.PI, seaLevel: 0.3 })
    expect(topicBadge('wind', w, 0)).toMatchObject({ from: 40 * RADIANS, text: '12 (17) kn', angle: '40° STBD' })
    expect(topicBadge('wind', w, null)!.angle).toBeNull() // after arrival
    expect(topicBadge('current', w, 0)).toMatchObject({ from: 2 * Math.PI, text: '1.6 kn', angle: '0°' }) // the angle alone, no "against" (owner's wish)
    expect(topicBadge('tide', w, 0, 0.5)).toMatchObject({ tide: 'up', text: '0.3 m' })
    expect(topicBadge('tide', w, 0, 0.31)!.tide).toBeUndefined() // hardly moving
    // the chart's arrows: a downward arrow turned the way it goes; the tide up or down; none without a way
    expect(badgeTurn(topicBadge('wind', w, 0)!)).toBeCloseTo(40 * RADIANS)
    expect(badgeTurn(topicBadge('tide', w, 0, 0.5)!)).toBe(Math.PI)
    expect(badgeTurn(topicBadge('tide', w, 0, 0.1)!)).toBe(0)
    expect(badgeTurn(topicBadge('rain', w, 0)!)).toBeNull()
    expect(topicBadge('rain', w, 0)).toMatchObject({ from: null, text: '20 %' })
    expect(topicBadge('waves', values(0, { waveHeight: null }), 0)).toBeNull()
    expect(topicBadge('wind', null, 0)).toBeNull()
  })
})

describe('alerts (0.18, pure)', () => {
  const warn = (kind: RouteRatingWarning['kind'], v: Partial<RouteRatingWarning> = {}): RouteRatingWarning => ({
    kind, from: iso(0), to: iso(0), fromAlong: 0, toAlong: 0, peak: null, peakAt: null, counts: false, ...v,
  })
  it('in the user units, following chop said so, the sunset of a dark arrival', () => {
    applyUnits(undefined)
    expect(alertText(warn('wind', { peak: 22 * KNOT, counts: true }))).toBe('Strong wind, up to 22 kn')
    expect(alertText(warn('wind', { peak: 21.6 * KNOT, counts: true }))).toBe('Strong wind, up to 22 kn') // the server alerts by the rounded knot
    expect(alertText(warn('sea', { peak: 1.8 }))).toBe('Moderate sea, waves up to 1.8 m')
    expect(alertText(warn('sea', { peak: 2.5 }))).toBe('Rough sea, waves up to 2.5 m')
    expect(alertText(warn('windAgainstTide', { peak: 1.7 * KNOT }))).toBe('Wind against tide, current up to 1.7 kn')
    expect(alertText(warn('shortChop', { peak: 1, counts: false }))).toBe('Short chop from astern, up to 1.0 m')
    expect(alertText(warn('visibility', { peak: 926 }))).toBe('Poor visibility, down to 0.50 nm')
    expect(alertText(warn('darkArrival', { peakAt: iso(-90) }))).toBe(`Arrival after dark (sunset ${formatTime(iso(-90))})`) // older answers: no sunrise
    // in the twilight after sunset, then dark until sunrise (0.18.1, sailor review S7)
    expect(alertText(warn('darkArrival', { peakAt: iso(-30), afterDusk: false, sunrise: iso(900) }))).toBe(`Arrival after sunset (${formatTime(iso(-30))})`)
    const morning = warn('darkArrival', { peakAt: iso(-900), afterDusk: false, beforeSunrise: true, sunrise: iso(30) })
    expect([alertText(morning), alertShort(morning)]).toEqual([`Arrival before sunrise (${formatTime(iso(30))})`, 'arrival before sunrise'])
    expect(alertText(warn('darkArrival', { peakAt: iso(-90), afterDusk: true, sunrise: iso(900) }))).toBe(`Arrival after dark (sunrise ${formatTime(iso(900))})`)
    expect(alertShort(warn('darkArrival', { peakAt: iso(-30), afterDusk: false }))).toBe('arrival after sunset')
    expect(alertText(warn('darkArrival'))).toBe('Arrival in the polar night')
  })
  it('what sets the level: each axis at it with its worst value, the broken sea that lifts it (0.18.1)', () => {
    applyUnits(undefined)
    const by = (v: Partial<NonNullable<RouteRating['setBy']>>) => setByText({ wind: null, gust: null, waveHeight: null, broken: null, ...v })
    expect(by({ wind: 23 * KNOT })).toBe('Set by wind up to 23 kn')
    expect(by({ wind: 20 * KNOT, waveHeight: 1.4 })).toBe('Set by wind up to 20 kn and waves up to 1.4 m')
    expect(by({ wind: 15 * KNOT, broken: 'windAgainstTide' })).toBe('Set by wind up to 15 kn plus wind against tide')
    // gusts (0.19.1)
    expect(by({ gust: 27 * KNOT })).toBe('Set by gusts up to 27 kn')
    expect(by({ wind: 18 * KNOT, gust: 27 * KNOT, waveHeight: 1.3 })).toBe('Set by wind up to 18 kn, gusts up to 27 kn and waves up to 1.3 m')
  })
  it('the passage card has the Sail index, as the best departures rank by it, with the miles behind it (2026-12-20)', () => {
    applyUnits(undefined)
    const s = (v: Partial<PassageSailIndex>) => sailIndexText({ upwind: 0, lightWind: 0, sailIndex: 1, ...v })
    expect(s({})).toBe('Sail index 100 %')
    expect(s({ upwind: 3 * NM, lightWind: 1.5 * NM, sailIndex: 0.594 })).toBe('Sail index 59 % · 3.0 nm upwind · 1.5 nm with little wind')
    // under half a mile is no reason
    expect(s({ upwind: 0.3 * NM, sailIndex: 0.97 })).toBe('Sail index 97 %')
    // on the level's line, the miles on hover only (owner's decision 2026-12-20: the alerts list them)
    const rating = { level: 2, setBy: null, coveredUntil: null, warnings: [], broken: false, windLevel: 2 } as unknown as RouteRating
    render(<RatingBadge rating={rating} sailIndex={{ upwind: 3 * NM, lightWind: 0, sailIndex: 0.7 }} />)
    const badge = document.querySelector('.rating-row .sail-index-badge')!
    // the icon and the share only; the words hidden for screen readers (owner's wish 2026-12-20)
    expect(badge.textContent).toBe('Sail index 70 %')
    expect(badge.querySelector('.visually-hidden')!.textContent).toBe('Sail index ')
    expect(badge.getAttribute('title')).toBe('Sail index 70 % · 3.0 nm upwind')
    expect(document.querySelector('.rating')!.textContent).not.toContain('nm upwind')
    // the ⓘ beside it explains it, only where it shows (UX review U4)
    expect(screen.getByRole('button', { name: 'What the level and the Sail index mean' })).toBeInTheDocument()
    expect(document.querySelector('.rating-hint')!.textContent).toContain('Sail index 70 %: the share of the way that is neither upwind nor with less than 7 kn of wind.')
    cleanup()
    render(<RatingBadge rating={rating} />)
    expect(document.querySelector('.rating-hint')!.textContent).not.toContain('Sail index')
  })
  it('one short time: the worst moment, none for a dark arrival (0.18.1)', () => {
    // one short time, the worst moment (0.18.1, owner's decision); none for a dark arrival (the arrival shows above)
    expect(alertWhen(warn('rain', { to: iso(120), peakAt: iso(60) }))).toBe(formatWeekdayTime(iso(60)))
    expect(alertWhen(warn('thunder', { to: iso(120) }))).toBe(formatWeekdayTime(iso(0))) // no peak: where it starts
    expect(alertWhen(warn('darkArrival', { peakAt: iso(-90) }))).toBeNull()
    // to 10 minutes (sailor review S10): the points are 12 minutes apart
    expect(alertWhen(warn('rain', { peakAt: iso(64) }))).toBe(formatWeekdayTime(iso(60)))
    expect(alertWhen(warn('rain', { peakAt: iso(66) }))).toBe(formatWeekdayTime(iso(70)))
  })
  it('the wind on the course: a beat by its distance only (owner\'s wish), a calm; merged runs add up (2026-12-17)', () => {
    applyUnits(undefined)
    expect(alertText(warn('upwind', { peak: 30 * RADIANS, distance: 14 * NM }))).toBe('Upwind for 14.0 nm')
    expect(alertText(warn('lightWind', { peak: 3 * KNOT, distance: 6 * NM }))).toBe('Little wind for 6.0 nm')
    expect(alertShort(warn('lightWind', { peak: 3 * KNOT, distance: 6 * NM }))).toBe('little wind for 6.0 nm')
    const merged = mergeAlerts([
      warn('upwind', { peak: 30 * RADIANS, distance: 4 * NM, peakAt: iso(10) }),
      warn('upwind', { peak: 10 * RADIANS, distance: 6 * NM, peakAt: iso(90), from: iso(60), to: iso(120) }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ times: 2, peak: 10 * RADIANS, peakAt: iso(90), distance: 10 * NM, to: iso(120) })
  })
  it('the sample nearest a time', () => {
    const tl = [0, 60, 120].map((m) => ({ ts: iso(m) }) as RouteWeatherSample)
    expect(nearestSample(tl, iso(80))).toBe(1)
    expect(nearestSample(tl, iso(500))).toBe(2)
    expect(nearestSample([], iso(0))).toBeNull()
  })
})

describe('the route page section', () => {
  const route: PlannedRoute = {
    id: '5', creator: null, source: 'file', onBoard: false, lineEditable: true, distance: 10 * NM, pointCount: 2, geometry: { type: 'LineString', coordinates: LINE },
    createdAt: iso(0), updatedAt: iso(0),
    start: { position: { latitude: 54, longitude: 10 }, place: { name: 'Kiel', country: 'DE' }, placeEdited: false, home: false },
    end: { position: { latitude: 54 + 10 / 60, longitude: 10 }, place: { name: 'Laboe', country: 'DE' }, placeEdited: false, home: false },
  }
  const boat: BoatWithStatus = {
    id: '1', name: 'Blue Haven', signalkId: null, source: 'signalk', role: 'owner', owner: 'skipper', engine: null, ...NO_DETAILS,
    planningSpeed: 6 * KNOT, averageSpeed: 5.4 * KNOT, status: { state: 'moored', lastSeenAt: null, lastRecordAt: null },
  } as BoatWithStatus
  let asked: URLSearchParams[] = []
  /** The best departures' requests (2026-12-19), kept apart from the weather's. */
  let askedDepartures: URLSearchParams[] = []
  let reply: () => Response
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const noDepartures: Departures = { reverse: false, speed: 6 * KNOT, daylightOnly: true, departDaylight: false, enoughWater: false, settledFor: null, withCurrent: false, noneWithCurrent: false, forecastEnd: iso(7 * 24 * 60), departures: [], best: [], source: 'open-meteo', simulated: false }

  const noCurrent: RouteCurrent = { reverse: false, speed: 6 * KNOT, from: null, longer: [], lock: null, windows: [] }
  function serve(a: Answer, status = 200, departures: Departures = noDepartures) {
    asked = []
    askedDepartures = []
    reply = () => json(status === 200 ? a : { error: 'unavailable', message: 'x' }, status)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname.endsWith('/departures')) {
          askedDepartures.push(url.searchParams)
          return json(departures)
        }
        if (url.pathname.endsWith('/current')) return json(noCurrent)
        asked.push(url.searchParams)
        return reply()
      }),
    )
  }
  /** The page keeps the departure (0.36.0) and has its row above the tabs; here a stand-in for it. */
  function Page({ startPlan, water, ...props }: { boat: BoatWithStatus; onMap: (m: RouteWeatherMap) => void; startPlan: { depart: string | null } | null; water?: RouteWater | undefined }) {
    const passage = usePassageChoice(false, startPlan)
    return (
      <>
        <DepartureRow boat={props.boat} route={route} passage={passage} />
        <RouteWeather {...props} route={route} passage={passage} water={water} onShowWay={() => {}} startOpen={!!startPlan} />
      </>
    )
  }
  const show = (b: BoatWithStatus = boat, onMap: (m: RouteWeatherMap) => void = () => {}, startPlan: { depart: string | null } | null = null, water?: RouteWater) =>
    render(
      <MemoryRouter>
        <QueryClientProvider client={createQueryClient()}>
          <Page boat={b} onMap={onMap} startPlan={startPlan} water={water} />
        </QueryClientProvider>
      </MemoryRouter>,
    )
  afterEach(() => vi.unstubAllGlobals())

  it("asks with the boat's planning speed and says so, shows the arrival, the level and the tiles", async () => {
    applyUnits(undefined)
    const pts = points(11)
    const timeline = [0, 60, 120].map((min): RouteWeatherSample => ({ ts: iso(min), phase: 'passage', along: 0, position: pts[0]!.position, direction: 0, weather: values(min) }))
    serve(answer(pts, timeline))
    show()
    expect(await screen.findByText(/^Arrives/)).toBeTruthy()
    // the passage at a glance (0.18): the level, a tile per topic; no data, greyed out; no alert, nothing marked
    expect(document.querySelector('.rating-badge')!.textContent).toBe('Level 2Light')
    const tiles = [...document.querySelectorAll('.topic-tile')].map((el) => [
      el.querySelector('.topic-tile-name')!.textContent,
      el.querySelector('.weather-tile-value')!.textContent,
      el.querySelector('.weather-tile-sub')!.textContent,
      (el as HTMLButtonElement).disabled,
    ])
    expect(tiles).toEqual([
      // the weather on top, the sea below (owner's wish)
      ['Wind', '12 kn', 'gusts 17 kn', false],
      ['Temperature', '15 °C', 'feels 14 °C', false],
      ['Rain', '20 %', '\u00a0', false],
      ['Waves', '0.6 m', '4 s', false],
      ['Current', '—', 'No data', true],
      ['Tide', '—', 'No data', true],
    ])
    expect(asked[0]!.get('speed')).toBe(String(Math.round(6 * KNOT * 1e4) / 1e4))
    expect(asked[0]!.get('depart')).toBeNull() // now
    expect(screen.queryByRole('textbox')).toBeNull() // the speed is set in Settings only (owner's decision)
    // the speed in the arrival line; the owner's links to Settings
    expect(screen.getByRole('link', { name: '6.0 kn: the boat’s planning speed. Change it in Settings.' }).getAttribute('href')).toBe('/settings')
    // the table at the marker places (0.18): a 2-hour passage, the departure and the arrival; the wind topic's columns
    expect(document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')).toHaveLength(2)
    expect([...document.querySelectorAll('.topic-table thead th')].map((th) => th.textContent)).toEqual(['Time', 'Weather', 'Wind kn', 'Angle'])
    expect(screen.queryByText(/Marked on the map/)).toBeNull() // 0.16's legend: the alerts say it now (0.18)
    expect(screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Wind']) // the wind topic (0.18), the angle in the table and on the map
  })

  it('a tile chooses the topic; a topic without data cannot be chosen; alerts mark their tile; the level explained on a tap (0.18)', async () => {
    applyUnits(undefined)
    const pts = points(3, () => ({ weather: values(0, { seaLevel: 0.4 }) }))
    const timeline = [0, 60].map((min): RouteWeatherSample => ({ ts: iso(min), phase: 'passage', along: 0, position: pts[0]!.position, direction: 0, weather: values(min, { seaLevel: 0.2 + min / 300 }) }))
    const warn = { kind: 'rain' as const, from: iso(0), to: iso(0), fromAlong: 0, toAlong: 0, peak: 5, peakAt: iso(0), counts: false }
    serve({
      ...answer(pts, timeline),
      rating: { level: 3, setBy: { wind: null, gust: null, waveHeight: 1.4, broken: null }, windLevel: 2, seaLevel: 3, broken: false, coveredUntil: iso(30), warnings: [warn] },
      harbourTides: { departure: { before: null, after: { kind: 'high', ts: iso(200), height: 0.9 } }, arrival: null },
    })
    show()
    await screen.findByText(/^Arrives/)
    expect(document.querySelector('.rating-badge')!.textContent).toMatch(/^Level 3Sustaineduntil .+, where the forecast ends$/)
    const explain = screen.getByRole('button', { name: /^What the level/ })
    expect(document.querySelector('.rating-hint')!.hasAttribute('hidden')).toBe(true)
    await userEvent.click(explain)
    expect(explain.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.rating-hint')!.hasAttribute('hidden')).toBe(false)
    // what set the level, under the badge; the bands per level and the key to the marks in the ⓘ (0.18.1)
    expect(document.querySelector('.rating-set-by')!.textContent).toBe('Set by waves up to 1.4 m')
    expect([...document.querySelectorAll('.rating-bands li')].map((li) => li.textContent)).toEqual([
      '1Easywind under 11 kn · gusts under 17 kn · waves under 0.5 m',
      '2Lightwind 11 kn to 17 kn · gusts 17 kn to 26 kn · waves 0.5 m to 1.25 m',
      '3Sustainedwind 17 kn to 22 kn · gusts 26 kn to 33 kn · waves 1.25 m to 2.5 m',
      '4Demandingwind 22 kn to 28 kn · gusts 33 kn to 42 kn · waves 2.5 m to 4.0 m',
      '5Dangerouswind from 28 kn · gusts from 42 kn · waves from 4.0 m',
    ])
    expect(document.querySelector('.rating-key')!.textContent).toContain('Square mark: the alert sets or raises the level.')
    // the level, its alerts, then the tiles right above the charts (owner's wish after the UX review)
    expect([...document.querySelector('.route-passage-overview')!.children].map((c) => c.className)).toEqual(['rating', 'alerts', 'weather-tiles topic-tiles'])
    expect(document.querySelector('.weather-tile-warned')).toBeNull() // alerts mark no tile (2026-12-17, owner's decision)
    expect(screen.queryByRole('tab')).toBeNull() // the tiles are the only control (owner's decision after the UX review)
    await userEvent.click(tile('Temperature'))
    expect(tile('Temperature').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('region', { name: 'Temperature along the passage' })).toBeTruthy()
    expect(screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Temperature'])
    await userEvent.click(tile('Tide'))
    expect(tile('Tide').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Sea level'])
    expect(screen.getByText('Leaving Kiel').nextElementSibling!.textContent).toMatch(/^HW .+ 0\.9 m$/)
    expect(screen.getByText('Arriving at Laboe').nextElementSibling!.textContent).toBe('No tide to speak of')
    // no current anywhere: its tile stays, greyed, and cannot be chosen
    expect((tile('Current') as HTMLButtonElement).disabled).toBe(true)
  })

  it('the alerts above the charts: a tap chooses its topic and shows its moment (0.18)', async () => {
    applyUnits(undefined)
    const pts = points(3)
    const timeline = [0, 60, 120].map((min): RouteWeatherSample => ({ ts: iso(min), phase: 'passage', along: 0, position: pts[0]!.position, direction: 0, weather: values(min) }))
    const chop = { kind: 'shortChop' as const, from: iso(30), to: iso(90), fromAlong: 0, toAlong: NM, peak: 1.6, peakAt: iso(60), counts: true }
    serve({ ...answer(pts, timeline), rating: { level: 3, setBy: null, windLevel: 2, seaLevel: 3, broken: false, coveredUntil: null, warnings: [chop] } })
    show()
    const alert = await screen.findByRole('button', { name: /^Short chop, up to 1.6\sm/ })
    expect(alert.textContent).toContain('counts towards the level')
    expect(document.querySelector('.history-when')!.textContent).toMatch(/^Tap: where the boat would be/)
    await userEvent.click(alert)
    expect(tile('Waves').getAttribute('aria-pressed')).toBe('true')
    expect(alert.getAttribute('aria-current')).toBe('true') // marked while its moment shows
    // the peak's hour, and where the waves come from and their period (wind from 4 rad = 229°, peak period 4 s)
    expect(document.querySelector('.history-when')!.textContent).toBe(`${formatWeekdayTime(iso(60))} · 0 nm · from 229°, 131° PT, 4 s`)
    // another hour: still marked (2026-12-27, owner's wish), until it is tapped again
    await userEvent.click(document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')[0]!)
    expect(alert.getAttribute('aria-current')).toBe('true')
    await userEvent.click(alert)
    expect(alert.getAttribute('aria-current')).toBeNull()
  })

  it('one alert line per kind: the worst peak and its time, how often (0.18, owner\u2019s decision)', () => {
    applyUnits(undefined)
    const w = (kind: RouteRatingWarning['kind'], from: number, peak: number, counts = false): RouteRatingWarning => ({
      kind, from: iso(from), to: iso(from + 60), fromAlong: from * 100, toAlong: (from + 60) * 100, peak, peakAt: iso(from + 30), counts,
    })
    const merged = mergeAlerts([w('gusts', 0, 14), w('visibility', 30, 1500), w('gusts', 600, 15), w('visibility', 900, 900), w('shortChop', 100, 1, true), w('shortChop', 200, 1.2)])
    expect(merged.map((m) => [m.kind, m.times, m.peak, m.counts])).toEqual([
      ['gusts', 2, 15, false],
      ['visibility', 2, 900, false], // the lowest is the worst
      ['shortChop', 1, 1, true],
      ['shortChop', 1, 1.2, false], // from astern: apart
    ])
    expect(merged[0]!.from).toBe(iso(0))
    expect(merged[0]!.to).toBe(iso(660))
    expect([merged[0]!.fromAlong, merged[0]!.toAlong]).toEqual([0, 66_000]) // the distance spans every run too (QA Q9)
    expect(alertWhen(merged[0]!)).toBe(formatWeekdayTime(iso(630))) // the worst run's peak
  })

  it('more than three: those that count and thunder in rows, the rest folded into one line naming them (0.18.1)', async () => {
    applyUnits(undefined)
    const w = (kind: RouteRatingWarning['kind'], peak: number | null, counts = false): RouteRatingWarning => ({
      kind, from: iso(0), to: iso(60), fromAlong: 0, toAlong: 0, peak, peakAt: iso(30), counts,
    })
    const picks: string[] = []
    const { rerender } = render(
      <AlertsList warnings={[w('windAgainstTide', 1.2, true), w('thunder', null), w('visibility', 900), w('shortChop', 1.1), w('darkArrival', null)]} picked={null} onPick={(_, k) => picks.push(k)} />,
    )
    const rows = () => [...document.querySelectorAll('.alerts > .alerts-list .alert-text')].map((x) => x.textContent!.replaceAll('\u00a0', ' ')) // a number keeps its unit (non-breaking space)
    expect(rows()).toEqual(['Wind against tide, current up to 2.3 kn', 'Thunderstorms'])
    const more = document.querySelector('details.alerts-more')!
    expect(more.querySelector('summary')!.textContent).toBe('Also: visibility 0.49 nm, chop from astern, arrival after dark')
    expect(more.hasAttribute('open')).toBe(false)
    await userEvent.click(more.querySelector('summary')!)
    await userEvent.click(screen.getByRole('button', { name: /^Poor visibility/ }))
    expect(picks).toEqual(['visibility-false'])
    // three or fewer: every one in its own row
    rerender(<AlertsList warnings={[w('visibility', 900), w('shortChop', 1.1), w('darkArrival', null)]} picked={null} onPick={() => {}} />)
    expect(document.querySelector('details.alerts-more')).toBeNull()
    expect(rows()).toHaveLength(3)
    // the moment shown lies in one (2026-12-18): its row lit; a folded one lights the closed line
    rerender(<AlertsList warnings={[w('visibility', 900), w('shortChop', 1.1), w('darkArrival', null)]} picked={null} at={new Set(['shortChop-false'])} onPick={() => {}} />)
    expect([...document.querySelectorAll('.alert-row.at .alert-text')].map((x) => x.textContent!.replaceAll('\u00a0', ' '))).toEqual(['Short chop from astern, up to 1.1 m'])
    rerender(<AlertsList warnings={[w('windAgainstTide', 1.2, true), w('thunder', null), w('visibility', 900), w('shortChop', 1.1)]} picked={null} at={new Set(['visibility-false'])} onPick={() => {}} />)
    expect(document.querySelector('.alerts-more > summary')!.classList.contains('at')).toBe(true)
    // what the level, the tiles and the charts show is no alert (2026-12-17, owner's decision)
    rerender(<AlertsList warnings={[w('wind', 23 * KNOT, true), w('sea', 1.6, true), w('gusts', 29 * KNOT), w('rain', 5)]} picked={null} onPick={() => {}} />)
    expect(document.querySelector('.alerts-none')!.textContent).toBe('Nothing beyond the level.')
  })

  it('the server\'s order (by importance, 0.18.1) is kept; gusts name the mean wind at their worst', () => {
    applyUnits(undefined)
    const w = (kind: RouteRatingWarning['kind'], from: number, peak: number, v: Partial<RouteRatingWarning> = {}): RouteRatingWarning => ({
      kind, from: iso(from), to: iso(from + 60), fromAlong: 0, toAlong: 0, peak, peakAt: iso(from + 30), counts: false, ...v,
    })
    // a counting wind alert later than the gusts still comes first, as the server sent it
    const merged = mergeAlerts([
      w('wind', 300, 23 * KNOT, { counts: true }),
      w('gusts', 0, 27 * KNOT, { wind: 18 * KNOT }),
      w('gusts', 600, 29 * KNOT, { wind: 20 * KNOT }),
    ])
    expect(merged.map((m) => m.kind)).toEqual(['wind', 'gusts'])
    expect(alertText(merged[1]!)).toBe('Gusts up to 29 kn, wind 20 kn')
    expect(alertText(w('gusts', 0, 27 * KNOT))).toBe('Gusts up to 27 kn') // without the mean wind
  })

  it("the table's columns follow the topic; a row's moment goes to the charts (0.18)", async () => {
    applyUnits(undefined)
    const pts = points(3)
    const timeline = [0, 60, 120].map((min): RouteWeatherSample => ({
      ts: iso(min), phase: 'passage', along: (min / 60) * NM, position: pts[0]!.position, direction: 0,
      weather: values(min, { currentDrift: 0.8, currentSet: Math.PI, seaLevel: min / 100 }),
    }))
    serve({ ...answer(pts, timeline), arrive: iso(120) })
    show()
    await screen.findByText(/^Arrives/)
    const heads = () => [...document.querySelectorAll('.topic-table thead th')].map((th) => th.textContent)
    const cells = (r: number) => [...document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')[r]!.querySelectorAll('td')].map((td) => td.textContent)
    await userEvent.click(tile('Current'))
    expect(heads()).toEqual(['Time', 'Current kn', 'Angle'])
    // flowing south against a boat sailing north (the arrow's words for screen readers in the cell)
    expect(cells(0)[2]).toBe('0°') // flowing south against a boat sailing north: the angle alone
    await userEvent.click(tile('Tide'))
    expect(heads()).toEqual(['Time', 'Sea level m', 'Tide'])
    expect(cells(0)[2]).toBe('rising')
    await userEvent.click(document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')[1]!)
    expect(document.querySelector('.history-when')!.textContent).toBe(`${formatWeekdayTime(iso(120))} · 2 nm`)
  })

  it('an alert hovered marks its stretches on the map, each run of a merged one; a tap keeps them and has the map show them, until the next (2026-12-27)', async () => {
    applyUnits(undefined)
    const pts = points(5)
    const timeline = [0, 60, 120, 180, 240].map((min): RouteWeatherSample => ({
      ts: iso(min), phase: 'passage', along: (min / 60) * NM, position: pts[0]!.position, direction: 0, weather: values(min),
    }))
    const up = (from: number, to: number) => ({ kind: 'upwind' as const, from: iso(from * 60), to: iso(to * 60), fromAlong: from * NM, toAlong: to * NM, peak: 0.3, peakAt: iso(from * 60), counts: false, distance: (to - from + 1) * NM })
    serve({ ...answer(pts, timeline), rating: { level: 1, setBy: null, windLevel: 1, seaLevel: 1, broken: false, coveredUntil: null, warnings: [up(0, 1), up(3, 4)] } })
    const maps: RouteWeatherMap[] = []
    show(boat, (m) => maps.push(m))
    const row = await screen.findByRole('button', { name: /^Upwind for 4\.0\snm/ })
    expect(maps.at(-1)!.marked).toBeNull()
    expect(row.classList.contains('note')).toBe(true) // calm, not the warning colour (2026-12-17)
    await userEvent.hover(row)
    await waitFor(() => expect(maps.at(-1)!.marked).toHaveLength(2)) // the two beats, not the reach between
    await userEvent.unhover(row)
    await waitFor(() => expect(maps.at(-1)!.marked).toBeNull())
    expect(maps.at(-1)!.look ?? null).toBeNull() // hovering moves nothing
    await userEvent.click(row)
    await userEvent.unhover(row)
    await waitFor(() => expect(maps.at(-1)!.marked).toHaveLength(2))
    // the map is to show both beats, from the first's start to the last's end
    const look = maps.at(-1)!.look!
    expect(look.line).toEqual(maps.at(-1)!.marked!.flatMap((m) => m.geometry.coordinates))
    // another moment pointed at, between the beats: they stay marked, the map stays where it is
    await userEvent.click(document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')[1]!)
    expect(maps.at(-1)!.marked).toHaveLength(2)
    expect(maps.at(-1)!.look).toBe(look)
    // tapped again: gone, though the button keeps the focus
    await userEvent.click(row)
    await waitFor(() => expect(maps.at(-1)!.marked).toBeNull())
    expect(maps.at(-1)!.look).toBe(look)
  })

  it("to the map: the line by level, the topic's markers at the table's places (a listed alert in its label), the boat with the topic's badge (0.18)", async () => {
    applyUnits(undefined)
    const pts = points(3, (i) => ({ level: i + 1 }))
    const timeline = [0, 60, 120].map((min): RouteWeatherSample => ({
      ts: iso(min), phase: 'passage', along: (min / 60) * NM, position: pts[0]!.position, direction: 0, weather: values(min, { waveHeight: 0.5 + min / 100 }),
    }))
    const sea = { kind: 'sea' as const, from: iso(120), to: iso(120), fromAlong: 0, toAlong: 0, peak: 1.7, peakAt: iso(120), counts: true }
    const chop = { kind: 'shortChop' as const, from: iso(120), to: iso(120), fromAlong: 2 * NM, toAlong: 2 * NM, peak: 1.7, peakAt: iso(120), counts: true }
    serve({ ...answer(pts, timeline), arrive: iso(120), rating: { level: 3, setBy: null, windLevel: 2, seaLevel: 3, broken: false, coveredUntil: null, warnings: [sea, chop] } })
    const maps: RouteWeatherMap[] = []
    show(boat, (m) => maps.push(m))
    await screen.findByText(/^Arrives/)
    await waitFor(() => expect(maps.at(-1)!.badges).not.toBeNull())
    expect(maps.at(-1)!.levels!.map((x) => x.properties.level)).toEqual([1, 2, 3])
    expect(maps.at(-1)!.badges!.map((b) => b.badge.text)).toEqual(['12 (17) kn', '12 (17) kn'])
    // the route's line at each marker, so the map puts the badge beside it (2026-12-18)
    expect(maps.at(-1)!.badges!.every((b) => typeof b.direction === 'number')).toBe(true)
    await userEvent.click(tile('Waves'))
    await waitFor(() => expect(maps.at(-1)!.badges!.map((b) => b.badge.text)).toEqual(['0.5 m', '1.7 m']))
    // where a marker lies in a listed alert its label says so, for screen readers (no mark since 2026-12-19); the sea
    // is not listed (the level says it)
    expect(maps.at(-1)!.badges!.map((b) => b.alert?.label ?? null)).toEqual([null, alertShort(chop)])
    // the second row's time and distance (2026-12-19)
    expect(maps.at(-1)!.badges!.map((b) => b.along)).toEqual([0, 2 * NM])
    // a table row: the outlined boat there, with the waves' badge
    await userEvent.click(document.querySelectorAll('.topic-table tbody tr:not(.topic-table-day)')[1]!)
    await waitFor(() => expect(maps.at(-1)!.expected!.badge!.text).toBe('1.7 m'))
    expect(maps.at(-1)!.expected!.position.latitude).toBeCloseTo(54 + 2 / 60, 4)
    // the moment lies in the chop: its stretch marked, its row lit (2026-12-18), the boat's label says it; its time
    // and distance under the badge as on the markers (2026-12-19)
    expect(maps.at(-1)!.marked).toHaveLength(1)
    expect(maps.at(-1)!.expected!.alert!.label).toBe(alertShort(chop))
    expect(maps.at(-1)!.expected!.when).toEqual({ ts: iso(120), along: 2 * NM, firstTs: iso(0) })
    expect(document.querySelectorAll('.alert-row.at')).toHaveLength(1)
    // the arrows over the first chart, one per hour of the timeline: the waves' way (from 4 rad), none on the others
    const charts = screen.getAllByTestId('chart')
    expect(charts[0]!.getAttribute('data-arrows')).toBe('4.00 4.00 4.00')
    expect(charts.slice(1).every((c) => !c.hasAttribute('data-arrows'))).toBe(true)
    expect(document.querySelector('.topic-strip')).toBeNull()
    // the temperature has no way: the band stays (empty), so the chart starts where the others do (owner's wish)
    await userEvent.click(tile('Temperature'))
    await waitFor(() => expect(screen.getAllByTestId('chart')[0]!.getAttribute('data-arrows')).toBe('- - -'))
    // rain is one chart (0.18.1, owner's wish): the amount and the chance together, each with its range
    await userEvent.click(tile('Rain'))
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(1))
    expect(screen.getByTestId('chart').getAttribute('aria-label')).toBe('Rain: Rain in the hour; Chance of rain: 20.0 to 20.0 %') // no amounts here: the name alone
  })

  it('says so when there are no alerts', async () => {
    serve(answer(points(3)))
    show()
    expect(await screen.findByText('Nothing beyond the level.')).toBeTruthy()
  })

  it('another direction asks again; without a planning speed the default, said so; crew get no Settings link', async () => {
    applyUnits(undefined)
    serve(answer(points(3)))
    const { unmount } = show()
    await screen.findByText(/^Arrives/)
    // ⇅ beside the passage's two ends (0.18.1), a tap sails the other way; the pinned row holds the departure only
    const direction = screen.getByRole('button', { name: 'Kiel → Laboe. Sail Laboe → Kiel instead' })
    expect(direction.closest('.route-passage')).not.toBeNull()
    expect(document.querySelector('.route-weather-controls')!.contains(direction)).toBe(false)
    await userEvent.click(direction)
    await waitFor(() => expect(asked.at(-1)!.get('reverse')).toBe('true'))
    expect(await screen.findByRole('button', { name: 'Laboe → Kiel. Sail Kiel → Laboe instead' })).toBeTruthy()
    unmount()
    serve(answer(points(3)))
    show({ ...boat, planningSpeed: null, role: 'crew' })
    await screen.findByText(/^Arrives/)
    expect(asked[0]!.get('speed')).toBe(String(Math.round(5 * KNOT * 1e4) / 1e4))
    expect(screen.getByText(/no planning speed is set/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Change it in Settings/ })).toBeNull()
  })

  it('an hour later or earlier; never before now nor past the forecast', async () => {
    applyUnits(undefined)
    serve({ ...answer(points(3)), forecastEnd: new Date(Date.now() + 2.5 * 3_600_000).toISOString() })
    show()
    await screen.findByText(/^Arrives/)
    const earlier = screen.getByRole('button', { name: 'An hour earlier' })
    expect(earlier).toBeDisabled() // now
    await userEvent.click(screen.getByRole('button', { name: 'An hour later' }))
    await userEvent.click(screen.getByRole('button', { name: 'An hour later' }))
    await waitFor(() => expect(asked.at(-1)!.get('depart')).not.toBeNull())
    const later = Date.parse(asked.at(-1)!.get('depart')!)
    expect((later - Date.now()) / 3_600_000).toBeGreaterThan(1.9)
    expect((later - Date.now()) / 3_600_000).toBeLessThan(2.1)
    expect(screen.getByRole('button', { name: 'An hour later' })).toBeDisabled() // the forecast ends in 2.5 h
    await userEvent.click(earlier)
    await userEvent.click(earlier)
    expect(earlier).toBeDisabled() // back to now (its answer is cached: no new request)
    expect(screen.getByRole('button', { name: 'Now' })).toBeDisabled()
  })

  it('dragging the charts: the departure reads along, and the charts stay put until its answer is in (2026-12-19)', async () => {
    applyUnits(undefined)
    const timeline = [-60, 0, 60, 120].map((min): RouteWeatherSample => ({
      ts: iso(min), phase: min < 0 ? 'before' : min > 60 ? 'after' : 'passage', along: 0, position: { latitude: 54, longitude: 10 }, direction: 0, weather: values(min),
    }))
    const dragged = { ...answer(points(3), timeline), forecastEnd: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString() }
    serve(dragged)
    show()
    await screen.findByText(/^Arrives/)
    const lines = () => screen.getAllByTestId('chart')[0]!.dataset.lines!.split(' ').map(Number)
    const [depart] = lines()
    const when = () => document.querySelector('.route-depart-when')!.getAttribute('aria-label')
    // the y axis is held while dragging and until the chosen departure's answer is in (owner's decision): one change
    const hold = () => screen.getAllByTestId('chart')[0]!.dataset.hold
    expect(when()).toMatch(/^Departure: Now/)
    expect(hold()).toBe('no')
    // dragged 3 hours: the lines move with the window, the departure reads along
    let answerIt: () => void = () => {}
    reply = (() => new Promise<Response>((resolve) => (answerIt = () => resolve(new Response(JSON.stringify(dragged), { headers: { 'Content-Type': 'application/json' } }))))) as unknown as () => Response
    act(() => charts.onPan!(3, false))
    // (the line where that departure lies: the answer here departs on a fixed day, not now)
    expect(Math.abs(lines()[0]! - (Date.now() / 1000 + 3 * 3600))).toBeLessThan(120)
    expect(hold()).toBe('yes')
    // dragged back to where it began, still pressed: still a drag, the scale stays held (owner's report)
    act(() => charts.onPan!(0, false))
    expect(hold()).toBe('yes')
    expect(when()).toMatch(/^Departure: Now/)
    act(() => charts.onPan!(3, false))
    expect(when()).not.toMatch(/^Departure: Now/)
    // resting, still pressed: the departure under the pointer is asked for (owner's wish: the curves fill in)
    await waitFor(() => expect(asked.at(-1)!.get('depart')).not.toBeNull())
    const wanted = Date.parse(asked.at(-1)!.get('depart')!) / 1000
    expect(Math.abs(wanted - (Date.now() / 1000 + 3 * 3600))).toBeLessThan(120)
    expect(Math.abs(lines()[0]! - wanted)).toBeLessThan(60)
    // let go before it's in: nothing new asked, and the charts stay at the new departure (no jump back)
    const before = asked.length
    act(() => charts.onPan!(3, true))
    expect(Math.abs(lines()[0]! - wanted)).toBeLessThan(60)
    expect(hold()).toBe('yes')
    await new Promise((r) => setTimeout(r, 400))
    expect(asked).toHaveLength(before)
    // in: the answer's own departure
    act(() => answerIt())
    await waitFor(() => expect(lines()[0]).toBe(depart))
    expect(hold()).toBe('no')
    // never dragged before now
    act(() => charts.onPan!(-10, false))
    expect(when()).toMatch(/^Departure: Now/)
  })

  it("the departure's own picker: days to the forecast's end, the day's hours, closed by Done, an hour, Escape or a tap outside (2026-12-17)", async () => {
    applyUnits(undefined)
    const end = Date.now() + 2 * 24 * 3_600_000
    serve({ ...answer(points(3)), forecastEnd: new Date(end).toISOString() })
    show()
    await screen.findByText(/^Arrives/)
    const when = screen.getByRole('button', { name: /^Departure: Now/ })
    await userEvent.click(when)
    expect(when).toHaveAttribute('aria-expanded', 'true')
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button')
    expect(days.map((d) => d.textContent)).toEqual(pickerDays(Date.now(), end).map((d, i) => (i === 0 ? 'Today' : formatDay(new Date(d)))))
    expect(days[0]).toHaveAttribute('aria-pressed', 'true')
    // tomorrow at 09:00
    await userEvent.click(days[1]!)
    const nine = new Date(pickerDays(Date.now(), end)[1]!)
    nine.setHours(9)
    await userEvent.click(within(screen.getByRole('group', { name: 'Hour' })).getByRole('button', { name: formatTime(nine) }))
    expect(screen.queryByRole('group', { name: 'Hour' })).toBeNull() // an hour closes it
    await waitFor(() => expect(asked.at(-1)!.get('depart')).toBe(nine.toISOString()))
    // Done, Escape and a tap outside close it too
    await userEvent.click(when)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(when).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(when)
    await userEvent.keyboard('{Escape}')
    expect(when).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(when)
    await userEvent.click(screen.getByText(/^Arrives/))
    expect(when).toHaveAttribute('aria-expanded', 'false')
  })

  it('picker hours: after now, not past the forecast; days up to its end', () => {
    const now = new Date(2026, 11, 17, 14, 30).getTime()
    const days = pickerDays(now, new Date(2026, 11, 19, 6).getTime())
    expect(days.map((d) => new Date(d).getDate())).toEqual([17, 18, 19])
    expect(hourOk(days[0]!, 14, now, undefined)).toBe(false)
    expect(hourOk(days[0]!, 15, now, undefined)).toBe(true)
    expect(hourOk(days[2]!, 6, now, new Date(2026, 11, 19, 6).getTime())).toBe(true)
    expect(hourOk(days[2]!, 7, now, new Date(2026, 11, 19, 6).getTime())).toBe(false)
    expect(pickerDays(now, undefined)).toHaveLength(8) // a week ahead while the forecast's end is not known
  })

  it('opened with "Plan departure": the best departures unfolded, the suggested one chosen; one that has passed is now', async () => {
    const HOUR = 3_600_000
    const depart = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 3 * HOUR).toISOString()
    const best = { from: depart, to: depart, best: depart }
    const departure: RouteDeparture = {
      depart, arrive: new Date(Date.parse(depart) + 2 * HOUR).toISOString(), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, water: null, mostWater: null, current: null, wait: 0, closed: null, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null,
    }
    serve(answer(points(3)), 200, { ...noDepartures, departures: [departure], best: [best] })
    const { unmount } = show(undefined, undefined, { depart })
    expect((await screen.findByRole('button', { name: 'Best departures' })).getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.querySelector('.best-departure')!.getAttribute('aria-current')).toBe('true'))
    unmount()
    show(undefined, undefined, { depart: new Date(Date.now() - HOUR).toISOString() })
    await waitFor(() => expect(document.querySelector('.best-departure')).not.toBeNull())
    expect(document.querySelector('.best-departure')!.hasAttribute('aria-current')).toBe(false)
  })

  it('the best departures: suggested windows and every hour by level; a tap sets the departure, asked once (2026-12-19)', async () => {
    applyUnits(undefined)
    const HOUR = 3_600_000
    const first = Math.ceil(Date.now() / HOUR) * HOUR + 2 * HOUR
    const at = (h: number) => new Date(first + h * HOUR).toISOString()
    const dep = (h: number, v: Partial<RouteDeparture> = {}): RouteDeparture => ({
      depart: at(h), arrive: new Date(first + (h + 2) * HOUR).toISOString(), level: h < 3 ? 4 : h < 6 ? 1 : 3, dark: 'day', departDark: false, departLight: 'day', broken: false, water: null, mostWater: null, current: null, wait: 0, closed: null, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null, ...v,
    })
    const departures = Array.from({ length: 30 }, (_, h) => dep(h, h === 29 ? { covered: false } : h === 6 ? { departDark: true, departLight: 'dark', dark: 'sunset', upwind: 4 * NM, lightWind: 3 * NM, sailIndex: 0.3 } : {}))
    serve(answer(points(3)), 200, { ...noDepartures, departures, best: [{ from: at(3), to: at(5), best: at(3) }, { from: at(6), to: at(28), best: at(6) }] })
    show()
    // closed at first (owner's wish: it takes room), and asked for only once opened
    const toggle = await screen.findByRole('button', { name: 'Best departures' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await screen.findByText(/^Arrives/)
    expect(askedDepartures).toHaveLength(1) // for the box above, the same hours (2026-12-29)
    expect(document.querySelector('.departure-strip')).toBeNull()
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.querySelectorAll('.best-departure')).toHaveLength(2))
    // how they are ranked: behind an ⓘ (owner's wish)
    const hint = document.querySelector<HTMLElement>('.best-departures-hint')!
    expect(hint.hidden).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'How the departures are ranked' }))
    expect(hint.hidden).toBe(false)
    const rows = [...document.querySelectorAll<HTMLButtonElement>('.best-departure')]
    const end = (from: string, to: string) => (dayKey(from) === dayKey(to) ? formatTime(to) : formatWeekdayTime(to))
    expect(rows.map((r) => r.querySelector('.best-departure-when')!.textContent)).toEqual([
      `${formatWeekdayTime(at(3))}–${end(at(3), at(5))}`,
      `${formatWeekdayTime(at(6))}–${end(at(6), at(28))}`,
    ])
    expect(rows[0]!.querySelector('.rating-badge')!.textContent).toBe('Level 1Easy')
    // the Sail index beside the level (owner's decision 2026-12-20), its miles on hover; not again in the notes
    const sail = rows[1]!.querySelector('.sail-index-badge')!
    expect(sail.textContent).toBe('Sail index 30 %')
    expect(sail.getAttribute('title')).toBe('Sail index 30 % · 4.0 nm upwind · 3.0 nm with little wind')
    expect(rows[1]!.querySelector('.best-departure-notes')!.textContent).toBe(`2 h 00 min · arrives ${formatWeekdayTime(at(8))} · leaves in the dark · arrives after sunset`)
    // the miles stay for the details: the cell's label (and its hover card) says why not all of the way is sailed
    expect(askedDepartures[0]!.get('speed')).toBe(String(Math.round(6 * KNOT * 1e4) / 1e4))
    // the strip: a cell per hour, by level; the forecast ends before the last one arrives
    const strip = screen.getByRole('group', { name: 'Every departure hour, coloured by level' })
    const cells = strip.querySelectorAll('.departure-cell')
    expect(cells).toHaveLength(30)
    expect([...cells].slice(0, 7).map((c) => c.getAttribute('data-level'))).toEqual(['4', '4', '4', '1', '1', '1', '3'])
    expect(cells[29]!.getAttribute('data-covered')).toBe('false')
    expect(cells[29]!.getAttribute('aria-label')).toContain('the forecast ends before the arrival')
    // a minus only for a Sail index under 50 % (owner's decision 2026-12-20); none where not covered
    expect(cells[0]!.hasAttribute('data-low')).toBe(false)
    expect(cells[6]!.getAttribute('data-low')).toBe('true')
    expect(cells[29]!.hasAttribute('data-low')).toBe(false)
    expect(cells[6]!.getAttribute('aria-label')).toContain('leaves in the dark, Sail index 30 %, arrives after sunset, 4.0 nm upwind, 3.0 nm with little wind')
    expect(strip.querySelector('.departure-strip-key')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Easy Sustained Demanding Sail index under 50 % left out by the filters forecast ends on the way')
    // the date beside the weekday
    expect(strip.querySelector('.departure-strip-label')!.textContent).toBe(formatWeekdayDay(at(0)))
    // a suggestion sets its best hour as the departure; it and its cell show it
    await userEvent.click(rows[0]!)
    await waitFor(() => expect(asked.at(-1)!.get('depart')).toBe(at(3)))
    expect(rows[0]!.getAttribute('aria-current')).toBe('true')
    expect(cells[3]!.getAttribute('aria-pressed')).toBe('true')
    // a cell sets its hour
    await userEvent.click(cells[10]!)
    await waitFor(() => expect(asked.at(-1)!.get('depart')).toBe(at(10)))
    expect(cells[10]!.getAttribute('aria-pressed')).toBe('true')
    expect(rows[1]!.getAttribute('aria-current')).toBe('true')
    expect(askedDepartures).toHaveLength(1) // another departure asks nothing new
    // the filters (2026-12-19): "Arrive in daylight" on by default, its hours after sunset dimmed; "Depart in daylight"
    // off; a tap asks again and is kept for this route
    expect(askedDepartures[0]!.get('daylight')).toBe('true')
    expect(askedDepartures[0]!.get('departDaylight')).toBe('false')
    expect(cells[6]!.getAttribute('data-out')).toBe('true') // arrives after sunset
    expect(cells[5]!.getAttribute('data-out')).toBeNull()
    const filters = screen.getByRole('group', { name: 'Suggest only' })
    const arrive = within(filters).getByRole('button', { name: 'Arrive in daylight' })
    const leave = within(filters).getByRole('button', { name: 'Depart in daylight' })
    expect(arrive.getAttribute('aria-pressed')).toBe('true')
    expect(leave.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(arrive)
    await userEvent.click(leave)
    await waitFor(() => expect(askedDepartures.at(-1)!.get('departDaylight')).toBe('true'))
    expect(askedDepartures.at(-1)!.get('daylight')).toBe('false')
    expect(JSON.parse(localStorage.getItem('tellwind.departureFilters.1.5')!)).toEqual({ arrive: false, depart: true, water: true, current: true })
    await userEvent.click(arrive)
    await userEvent.click(leave)
    expect(localStorage.getItem('tellwind.departureFilters.1.5')).toBeNull() // the defaults again
  })

  it('the best departures by the water (0.36.0): a filter on from the start, a blue bar under each day, hours without enough dimmed', async () => {
    const HOUR = 3_600_000
    const first = Math.ceil(Date.now() / HOUR) * HOUR
    const at = (h: number) => new Date(first + h * HOUR).toISOString()
    const kinds = ['shallow', 'tight', 'enough', null] as const
    const departures = kinds.map((water, h): RouteDeparture => ({
      depart: at(h), arrive: at(h + 2), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null, water, mostWater: null, current: null, wait: 0, closed: null,
    }))
    const water: RouteWater = {
      status: 'ready', reverse: false, speed: 3, current: true, from: at(0), to: at(167), always: null, decides: null, atBest: null, most: [], windUntil: null, passing: null,
      windows: [{ from: at(1), to: at(1.75), kind: 'tight' }, { from: at(2), to: at(2.75), kind: 'enough' }],
    }
    serve(answer(points(3)), 200, { ...noDepartures, enoughWater: true, departures, best: [{ from: at(2), to: at(2), best: at(2) }] })
    show(boat, undefined, { depart: null }, water)
    await waitFor(() => expect(document.querySelectorAll('.departure-cell')).toHaveLength(4))
    expect(askedDepartures[0]!.get('enoughWater')).toBe('true')
    const cells = [...document.querySelectorAll('.departure-cell')]
    expect(cells.map((c) => c.getAttribute('data-out'))).toEqual(['true', 'true', null, null])
    expect(cells[0]!.getAttribute('aria-label')).toContain('too little water')
    expect(cells[1]!.getAttribute('aria-label')).toContain('just enough water')
    expect(document.querySelectorAll('.departure-water')).toHaveLength(document.querySelectorAll('.departure-strip-day').length)
    expect(document.querySelectorAll('.departure-water i[data-kind="enough"]').length).toBeGreaterThan(0)
    expect(document.querySelector('.departure-strip-key')!.textContent).toMatch(/enough water.*just enough/)
    const pill = within(screen.getByRole('group', { name: 'Suggest only' })).getByRole('button', { name: 'With enough water' })
    expect(pill.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(pill)
    await waitFor(() => expect(askedDepartures.at(-1)!.get('enoughWater')).toBe('false'))
    await userEvent.click(pill)
  })

  it('the best departures with the current (0.39): a filter on from the start, the others dimmed; none with it says so', async () => {
    const HOUR = 3_600_000
    const first = Math.ceil(Date.now() / HOUR) * HOUR
    const at = (h: number) => new Date(first + h * HOUR).toISOString()
    const departures = [{ fair: true, longer: 0 }, { fair: false, longer: 4080 }, null].map((current, h): RouteDeparture => ({
      depart: at(h), arrive: at(h + 2), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null, water: null, mostWater: null, current, wait: 0, closed: null,
    }))
    const best = [{ from: at(0), to: at(0), best: at(0) }]
    serve(answer(points(3)), 200, { ...noDepartures, withCurrent: true, departures, best })
    show(boat, undefined, { depart: null })
    await waitFor(() => expect(document.querySelectorAll('.departure-cell')).toHaveLength(3))
    expect(askedDepartures[0]!.get('withCurrent')).toBe('true')
    const cells = [...document.querySelectorAll('.departure-cell')]
    expect(cells.map((c) => c.getAttribute('data-out'))).toEqual([null, 'true', null])
    expect(cells[1]!.getAttribute('aria-label')).toContain('1 h 10 min longer by the current')
    const pill = within(screen.getByRole('group', { name: 'Suggest only' })).getByRole('button', { name: 'With the current' })
    expect(pill.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(pill)
    await waitFor(() => expect(askedDepartures.at(-1)!.get('withCurrent')).toBe('false'))
    await userEvent.click(pill)
    cleanup()
    serve(answer(points(3)), 200, { ...noDepartures, noneWithCurrent: true, departures, best })
    show(boat, undefined, { depart: null })
    expect(await screen.findByText('None of these has the current with it.')).toBeTruthy()
    expect([...document.querySelectorAll('.departure-cell')].every((c) => !c.hasAttribute('data-out'))).toBe(true)
  })

  it('never enough water: the hours with the most are suggested, with the depth, the others dimmed (owner 2026-12-26)', async () => {
    const HOUR = 3_600_000
    const first = Math.ceil(Date.now() / HOUR) * HOUR
    const at = (h: number) => new Date(first + h * HOUR).toISOString()
    const departures = [null, 1.62, null].map((mostWater, h): RouteDeparture => ({
      depart: at(h), arrive: at(h + 2), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false, upwind: 0, lightWind: 0, sailIndex: 1, covered: true, rank: null, water: 'shallow', mostWater, current: null, wait: 0, closed: null,
    }))
    const water: RouteWater = {
      status: 'ready', reverse: false, speed: 3, current: true, from: at(0), to: at(167), always: null, decides: null, atBest: 1.62, windUntil: null, passing: null, windows: [],
      most: [{ from: at(0.75), to: at(1.25), best: at(1), depth: 1.62, depths: [1.6, 1.62, 1.6] }],
    }
    serve(answer(points(3)), 200, { ...noDepartures, enoughWater: true, settledFor: 'most', departures, best: [{ from: at(1), to: at(1), best: at(1) }] })
    show(boat, undefined, { depart: null }, water)
    await waitFor(() => expect(document.querySelectorAll('.departure-cell')).toHaveLength(3))
    expect([...document.querySelectorAll('.departure-cell')].map((c) => c.getAttribute('data-out'))).toEqual(['true', null, 'true'])
    expect(document.querySelector('.best-departure')!.textContent).toContain('too little water, 1.6 m')
    expect(screen.getByRole('button', { name: 'With the most water' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('.departure-water i[data-kind="most"]').length).toBeGreaterThan(0)
    expect(document.querySelector('.departure-strip-key')!.textContent).toContain('most water, still too little')
  })

  it('beyond the forecast, and when the weather is not available', async () => {
    serve(answer(points(3, (i) => (i === 2 ? { weather: null } : {}))))
    const { unmount } = show()
    expect(await screen.findByText(/The forecast ends before the boat gets there/)).toBeTruthy()
    unmount()
    serve(answer(points(3)), 503)
    const second = show()
    expect(await screen.findByText('Weather not available')).toBeTruthy()
    second.unmount()
    // past the forecast (0.18.1): how far it reaches and "Now", not "the weather service isn't answering"
    const end = new Date(Date.now() + 3 * 24 * 3_600_000).toISOString()
    serve(answer(points(3)))
    reply = () => new Response(JSON.stringify({ error: 'beyond_forecast', message: 'depart: within the forecast', forecastEnd: end }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    show()
    expect(await screen.findByText(`The forecast reaches to ${formatDay(end)}, ${formatTime(end)}.`)).toBeTruthy()
    expect(screen.queryByText('Weather not available')).toBeNull()
    expect(screen.getByText('Pick an earlier departure.')).toBeTruthy()
    // the picker's days stop at the forecast's end
    await userEvent.click(screen.getByRole('button', { name: /^Departure: Now/ }))
    expect(within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button').at(-1)!.textContent).toBe(formatDay(end))
  })
})
