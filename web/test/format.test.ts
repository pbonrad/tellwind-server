import { afterEach, describe, expect, it } from 'vitest'
import { compass } from '../src/format/compass.ts'
import { formatDate, formatDateTime, formatLastSeen, formatMonth, formatRelative, formatTime } from '../src/format/time.ts'
import {
  convert,
  formatAngle,
  formatBearing,
  formatCurrent,
  formatDepth,
  formatDistance,
  formatDuration,
  formatPercent,
  formatPosition,
  formatPrecipitation,
  formatPressure,
  formatSpeed,
  formatTemperature,
  formatVoltage,
  formatWindSpeed,
  applyUnits,
  currentUnitsKey,
  DEFAULT_UNITS,
  presetOf,
  UNIT_PRESETS,
  toDisplay,
} from '../src/format/units.ts'

describe('units (SI → nautical display units)', () => {
  it('speed in knots', () => {
    expect(formatSpeed(2.572)).toBe('5.0 kn')
    expect(formatSpeed(0)).toBe('0.0 kn')
    expect(formatSpeed(-0.01)).toBe('0.0 kn') // no "-0.0"
    expect(formatSpeed(10.2889, 0)).toBe('20 kn')
    expect(convert.knots(1852 / 3600)).toBeCloseTo(1, 10)
  })

  it('distance in nautical miles, precision by size', () => {
    expect(formatDistance(1852 * 0.35)).toBe('0.35 nm')
    expect(formatDistance(1852 * 12.34)).toBe('12.3 nm')
    expect(formatDistance(1852 * 1234.4)).toBe('1,234 nm')
  })

  it('bearings: whole degrees 000–359, three digits', () => {
    expect(formatBearing(Math.PI / 4)).toBe('045°')
    expect(formatBearing(0)).toBe('000°')
    expect(formatBearing(2 * Math.PI - 0.001)).toBe('000°') // 359.94° rounds to 360 = 000
    expect(formatBearing(-Math.PI / 2)).toBe('270°')
  })

  it('signed angles: -180 … 180', () => {
    expect(formatAngle(-0.6109)).toBe('-35°')
    expect(formatAngle(0.6109)).toBe('35°')
    expect(formatAngle((190 * Math.PI) / 180)).toBe('-170°')
  })

  it('weather and electrical values', () => {
    expect(formatTemperature(291.55)).toBe('18.4 °C')
    expect(formatTemperature(263.15)).toBe('-10.0 °C')
    expect(formatPressure(101325)).toBe('1,013 hPa')
    expect(formatPercent(0.654)).toBe('65 %')
    expect(formatDepth(4.23)).toBe('4.2 m')
    expect(formatVoltage(12.64)).toBe('12.6 V')
    expect(formatCurrent(-3.42)).toBe('-3.4 A')
    expect(formatPrecipitation(0.42)).toBe('0.4 mm/h')
  })

  it('missing values show a dash', () => {
    for (const f of [formatSpeed, formatDistance, formatBearing, formatTemperature, formatPressure, formatPercent, formatDuration]) {
      expect(f(null)).toBe('—')
      expect(f(undefined)).toBe('—')
      expect(f(Number.NaN)).toBe('—')
    }
  })

  it('positions in degrees and decimal minutes (same as the TXT logbook)', () => {
    expect(formatPosition(54.3233, 10.1394)).toBe("54°19.398'N 010°08.364'E")
    expect(formatPosition(-33.8568, -151.2153)).toBe("33°51.408'S 151°12.918'W")
    expect(formatPosition(10.99999999, 0)).toBe("11°00.000'N 000°00.000'E")
  })

  it('durations', () => {
    expect(formatDuration(45 * 60)).toBe('45 min')
    expect(formatDuration(65 * 60)).toBe('1 h 05 min')
    expect(formatDuration(3 * 86400 + 4 * 3600 + 59)).toBe('3 d 4 h')
    expect(formatDuration(20)).toBe('0 min')
  })
})

describe('chosen units', () => {
  afterEach(() => applyUnits(undefined))

  it('default: nautical, wind like boat speed', () => {
    expect(formatWindSpeed(5.144)).toBe('10.0 kn')
    expect(presetOf(DEFAULT_UNITS)).toBe('nautical')
  })

  it('each choice converts and names its unit', () => {
    applyUnits({ speed: 'kmh', wind: 'ms', distance: 'km', depth: 'ft', temperature: 'f', pressure: 'inhg' })
    expect(formatSpeed(2.5)).toBe('9.0 km/h')
    expect(formatWindSpeed(7.25)).toBe('7.3 m/s') // wind on its own
    expect(formatDistance(12_345)).toBe('12.3 km')
    expect(formatDistance(800)).toBe('0.80 km')
    expect(formatDepth(3)).toBe('9.8 ft')
    expect(formatTemperature(273.15 + 20)).toBe('68.0 °F')
    expect(formatPressure(101_325)).toBe('29.92 inHg')
    applyUnits({ speed: 'mph', wind: 'kmh', distance: 'mi', depth: 'fm', temperature: 'c', pressure: 'hpa' })
    expect(formatSpeed(4.4704)).toBe('10.0 mph')
    expect(formatWindSpeed(10)).toBe('36.0 km/h')
    expect(formatDistance(1609.344 * 5)).toBe('5.0 mi')
    expect(formatDepth(1.8288 * 3)).toBe('3.0 fm')
    expect(toDisplay('speed', 4.4704)).toBeCloseTo(10, 6)
  })

  it('knows the ready-made sets; anything else is custom', () => {
    expect(presetOf(UNIT_PRESETS.metric)).toBe('metric')
    expect(presetOf(UNIT_PRESETS.nauticalImperial)).toBe('nauticalImperial')
    expect(presetOf({ ...DEFAULT_UNITS, wind: 'ms' })).toBe('custom')
  })

  it('the key changes with the units (charts recompute)', () => {
    const before = currentUnitsKey()
    applyUnits(UNIT_PRESETS.metric)
    expect(currentUnitsKey()).not.toBe(before)
  })
})

describe('time (browser time zone; fixed here)', () => {
  const ts = '2026-06-01T08:30:00Z'
  it('formats in the given time zone', () => {
    expect(formatDateTime(ts, 'Europe/Berlin')).toBe('1 Jun 2026, 10:30')
    expect(formatTime(ts, 'Europe/Berlin')).toBe('10:30')
    expect(formatDate('2026-06-01T23:30:00Z', 'Europe/Berlin')).toBe('2 Jun 2026') // next day in Berlin
    expect(formatMonth(ts, 'UTC')).toBe('June 2026')
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime('not a date')).toBe('—')
  })

  it('relative times in the interface language', () => {
    const now = new Date('2026-06-01T12:00:00Z')
    expect(formatRelative('2026-06-01T11:59:40Z', 'en', now)).toBe('now')
    expect(formatRelative('2026-06-01T11:55:00Z', 'en', now)).toBe('5 minutes ago')
    expect(formatRelative('2026-06-01T09:00:00Z', 'en', now)).toBe('3 hours ago')
    expect(formatRelative('2026-05-31T12:00:00Z', 'en', now)).toBe('yesterday')
    expect(formatRelative('2026-03-01T12:00:00Z', 'en', now)).toBe('3 months ago')
  })

  it('an offline boat was last seen at a time, not just "yesterday"', () => {
    const now = new Date(2026, 5, 10, 13, 0) // local times: a local calendar day decides
    expect(formatLastSeen(new Date(2026, 5, 10, 12, 48), 'en', now)).toBe('12 minutes ago')
    expect(formatLastSeen(new Date(2026, 5, 10, 9, 5), 'en', now)).toMatch(/^today 0?9:05/)
    expect(formatLastSeen(new Date(2026, 5, 9, 21, 0), 'en', now)).toMatch(/^yesterday (21|0?9):00/)
    expect(formatLastSeen(new Date(2026, 5, 8, 23, 0), 'en', now)).toMatch(/Mon.*8.*(23|11):00/)
    expect(formatLastSeen(new Date(2025, 5, 8, 23, 0), 'en', now)).toMatch(/2025/)
    expect(formatLastSeen(new Date(2026, 5, 10, 0, 10), 'en', new Date(2026, 5, 10, 0, 40))).toBe('30 minutes ago')
  })

  it('a direction in letters', () => {
    expect([0, Math.PI / 4, 3.9, 2 * Math.PI - 0.1, -Math.PI / 2, null].map(compass)).toEqual(['N', 'NE', 'SW', 'N', 'W', ''])
  })
})
