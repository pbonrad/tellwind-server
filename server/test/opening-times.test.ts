import { describe, expect, it } from 'vitest'
import { bestWindows, type DepartureDto } from '../src/planned/departures.ts'
import { closedAt, findAt, MOST_WAIT_S, steadyPace, type Stop } from '../src/planned/pace.ts'
import { stopsOf } from '../src/planned/stops.ts'
import { easter, holiday, slotsOn, windowsOf, type Hours, type Slot, type Window } from '../src/registers/hours.ts'
import { schedulesOf } from '../src/registers/netherlands.ts'

const ZONE = 'Europe/Amsterdam'
const HOUR = 3_600_000
const at = (iso: string) => Date.parse(iso)
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16)
const week = (...slots: Slot[]): Slot[][] => Array.from({ length: 7 }, () => slots)
const always = (...slots: Slot[]): Hours => ({ seasons: [{ from: '01-01', days: week(...slots) }], holidays: [], dates: [] })
const spans = (hours: Hours, from: string, to: string) => windowsOf({ zone: ZONE, hours }, at(from), at(to)).map((w) => `${iso(w.from)} ${iso(w.to)}${w.call ? ' call' : ''}`)

describe('opening times (0.37)', () => {
  it('the holidays', () => {
    expect([2026, 2027, 2028].map((y) => iso(easter(y)).slice(0, 10))).toEqual(['2026-04-05', '2027-03-28', '2028-04-16'])
    expect(iso(holiday('ASCENSION', 2027))).toMatch(/^2027-05-06/)
    expect(iso(holiday('PENTECOST', 2027))).toMatch(/^2027-05-16/)
    expect(iso(holiday('KINGS_DAY', 2025))).toMatch(/^2025-04-26/) // the 27th is a Sunday
  })

  it('season, weekday, holiday and single day; the year\'s last season goes on until the first begins', () => {
    const [summer, winter, feast, eve]: Slot[] = [[360, 1320, 'yes'], [480, 960, 'yes'], [540, 600, 'yes'], [360, 720, 'yes']]
    const days = week(winter!)
    days[6] = []
    const hours: Hours = {
      seasons: [{ from: '04-01', days: week(summer!) }, { from: '11-01', days }],
      holidays: [{ day: 'NEW_YEAR', offset: 0, slots: [] }, { day: 'NEW_YEAR', offset: -1, slots: [feast!] }, { day: 'EASTER', offset: 1, slots: [feast!] }],
      dates: [{ day: '12-24', slots: [eve!] }],
    }
    const on = (day: string) => slotsOn(hours, at(`${day}T00:00:00Z`))
    expect(on('2027-07-14')).toEqual([summer])
    expect(on('2027-02-03')).toEqual([winter])
    expect(on('2027-02-07')).toEqual([]) // a Sunday
    expect(on('2027-01-01')).toEqual([])
    expect(on('2026-12-31')).toEqual([feast])
    expect(on('2027-03-29')).toEqual([feast])
    expect(on('2026-12-24')).toEqual([eve])
  })

  it('in local time, over a clock change and past midnight; days that join are one', () => {
    // CEST begins on 28 March 2027 at 02:00
    expect(spans(always([480, 960, 'yes']), '2027-03-27T00:00:00Z', '2027-03-28T20:00:00Z')).toEqual(['2027-03-27T07:00 2027-03-27T15:00', '2027-03-28T06:00 2027-03-28T14:00', '2027-03-29T06:00 2027-03-29T14:00'])
    expect(spans(always([1320, 1560, 'yes']), '2027-07-01T12:00:00Z', '2027-07-02T12:00:00Z')).toEqual(['2027-07-01T20:00 2027-07-02T00:00', '2027-07-02T20:00 2027-07-03T00:00'])
    expect(windowsOf({ zone: ZONE, hours: always([0, 1440, 'yes']) }, at('2027-07-01T00:00:00Z'), at('2027-07-05T00:00:00Z'))).toHaveLength(1)
  })

  it('on call beside worked anyway; the next season when it is closed now; none within a year', () => {
    expect(spans(always([480, 720, 'yes'], [600, 900, 'call']), '2027-07-01T00:00:00Z', '2027-07-01T12:00:00Z').slice(0, 2)).toEqual(['2027-07-01T06:00 2027-07-01T10:00', '2027-07-01T10:00 2027-07-01T13:00 call'])
    const summer: Hours = { seasons: [{ from: '04-01', days: week([480, 960, 'yes']) }, { from: '11-01', days: week() }], holidays: [], dates: [] }
    expect(spans(summer, '2026-12-27T00:00:00Z', '2027-01-10T00:00:00Z')).toEqual(['2027-04-01T06:00 2027-04-01T14:00'])
    expect(spans(always(), '2026-12-27T00:00:00Z', '2027-01-10T00:00:00Z')).toEqual([])
  })

  it('the Dutch register\'s codes; one not known here leaves the times unknown', () => {
    const day = (...o: [string, string, string?, string?][]) => ({ OperatingTimes: o.map(([FromTime, ToTime, Recommendation, Note]) => ({ FromTime, ToTime, ...(Recommendation ? { Recommendation } : {}), ...(Note ? { Note } : {}) })) })
    const raw = (d: ReturnType<typeof day>, Id = 1) => ({ Id, NormalSchedules: [{ From: '--01-01', Mon: d, Tue: d, Wed: d, Thu: d, Fri: d, Sat: d, Sun: day(['00:00', '23:59', 'GEEN']) }], HolidaySchedules: [{ ...day(['09:00', '12:00']), Holiday: 'EASTER', OffsetDays: 1 }, { OperatingTimes: [], Holiday: 'CHRISTMAS', OffsetDays: 0 }], ExceptionSchedules: [{ ...day(['06:00', '18:00']), ValidOnDay: '--12-24' }] })
    const [s] = schedulesOf([raw(day(['06:00', '07:00', 'BERP'], ['07:00', '09:00'], ['09:00', '10:00', 'VERZ'], ['10:00', '11:00', 'BVAF'], ['12:00', '13:00', undefined, 'Geen bediening'], ['22:00', '02:00'], ['20:00', '23:59', 'ZELF']))])
    expect(s).toMatchObject({ ref: '1', zone: ZONE, hours: { holidays: [{ day: 'EASTER', offset: 1, slots: [[540, 720, 'yes']] }], dates: [{ day: '12-24', slots: [[360, 1080, 'yes']] }] } })
    expect(s!.hours.seasons[0]!.days[0]).toEqual([[420, 540, 'yes'], [540, 600, 'call'], [1320, 1560, 'yes'], [1200, 1440, 'yes']])
    expect(s!.hours.seasons[0]!.days[6]).toEqual([])
    expect(schedulesOf([raw(day(['06:00', '07:00', 'NIEUW'])), { Id: 2 }])).toEqual([])
  })
})

describe('getting there (0.37)', () => {
  const NOW = at('2027-07-14T10:00:00Z')
  const win = (from: number, to: number, call = false): Window => ({ from: NOW + from * HOUR, to: NOW + to * HOUR, call })
  const stop = (along: number, ...hours: Window[][]): Stop => ({ along, kind: 'bridge', seconds: 600, ids: ['a', 'b'], hours: hours.map((windows, i) => ({ id: 'ab'[i]!, windows })) })

  it('worked, a wait, on call, closed for longer than it waits, never', () => {
    expect(findAt({}, NOW)).toEqual({ wait: 0, closed: null, heldBy: null, onCall: [] })
    expect(findAt(stop(0, [win(-1, 1)]), NOW)).toEqual({ wait: 0, closed: null, heldBy: null, onCall: [] })
    expect(findAt(stop(0, [win(-1, 1, true)]), NOW)).toMatchObject({ wait: 0, onCall: ['a'] })
    expect(findAt(stop(0, [win(-3, 0), win(1, 4)]), NOW)).toMatchObject({ wait: 3600, closed: null, heldBy: 'a' })
    expect(findAt(stop(0, [win(MOST_WAIT_S / 3600, 9)]), NOW)).toMatchObject({ wait: 7200, closed: null })
    expect(findAt(stop(0, [win(8, 9)]), NOW)).toMatchObject({ wait: 0, closed: { until: NOW + 8 * HOUR }, heldBy: 'a' })
    expect(findAt(stop(0, []), NOW)).toMatchObject({ closed: { until: null }, heldBy: 'a' })
  })

  it('a lock and the bridge at it: until both are worked', () => {
    expect(findAt(stop(0, [win(0.5, 1), win(1.5, 3)], [win(1.2, 5)]), NOW)).toMatchObject({ wait: 1.5 * 3600, heldBy: 'a' })
  })

  it('the wait is in the time of all that follows, and what follows is closed later', () => {
    const p = steadyPace(20_000, 2, [stop(7200, [win(1.5, 9)]), { ...stop(14_400, [win(0, 3)]), ids: ['a'] }], NOW)
    // there after 1 h, on after 1 h 30 + 10 min, then another hour: 2 h 40
    expect(p.at(7200)).toBeCloseTo(3600, 0)
    expect(p.at(14_400)).toBeCloseTo(9600, 0)
    expect(p.stops.map((s) => [s.wait, s.closed])).toEqual([[1800, null], [0, null]])
    expect(p.seconds).toBeCloseTo(10_000 + 1200 + 1800, 0)
    expect(p.current).toBeCloseTo(0, 0)
    expect(closedAt(p)).toBeNull()
    expect(closedAt(steadyPace(20_000, 2, [stop(7200, [win(20, 21)])], NOW))).toMatchObject({ along: 7200 })
  })

  it('out of service says so by itself: its times do not count', () => {
    const windows = new Map([['b1', [[win(20, 21)]]]])
    const bridge = (closure: object | null) => ({ locks: [], bridges: [{ id: 'b1', distance: 500, verdict: 'mustOpen', closure }] }) as unknown as Parameters<typeof stopsOf>[0]
    expect(stopsOf(bridge(null), 1000, { reverse: false, windows })[0]!.hours).toHaveLength(1)
    expect(stopsOf(bridge({ effect: 'noService', from: '2027-01-01T00:00:00Z', until: null }), 1000, { reverse: false, windows }, NOW)[0]!.hours).toBeUndefined()
  })

  it('a departure that finds a bridge closed is suggested last, however easy', () => {
    const d = (h: number, over: Partial<DepartureDto>): DepartureDto => ({
      depart: new Date(NOW + h * HOUR).toISOString(), arrive: new Date(NOW + (h + 3) * HOUR).toISOString(), level: 1, dark: 'day', departDark: false, departLight: 'day', broken: false,
      sailIndex: 1, upwind: 0, lightWind: 0, water: null, mostWater: null, current: null, wait: 0, closed: null, covered: true, ...over,
    })
    const closed = { kind: 'bridge' as const, until: '2027-07-15T04:00:00Z' }
    const best = bestWindows([d(0, { level: 3 }), d(1, { closed }), d(2, { closed })])
    expect(best.map((w) => w.best)).toEqual([d(0, {}).depart, d(1, {}).depart])
    expect(best[1]!.to).toBe(d(2, {}).depart)
  })
})
