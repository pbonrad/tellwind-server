/**
 * Display units. The server stores and serves raw Signal K (SI) units; this is the one place
 * that converts them, into the units the user chose (Settings → Units; share pages use the
 * boat owner's). `applyUnits` sets them: the app does so from the session before a page renders
 * (routes.tsx), share pages from the shared view, so every format… call below uses them.
 *
 * Numbers and dates are formatted for the browser's locale (decimal comma in Germany …);
 * the interface texts come from `i18n/`.
 */
import type { Units } from '../api/schema.gen.ts'

export type { Units }

const NONE = '—'

let locale: string | undefined // undefined = the browser's locale

/** Fixes the number/date locale (tests); `undefined` = the browser's. */
export function setFormatLocale(value: string | undefined): void {
  locale = value
  numberFormats.clear()
}
export const formatLocale = (): string | undefined => locale

const numberFormats = new Map<string, Intl.NumberFormat>()
function num(value: number, digits: number): string {
  const key = String(digits)
  let f = numberFormats.get(key)
  if (!f) numberFormats.set(key, (f = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })))
  // avoid "-0.0"
  const rounded = Number(value.toFixed(digits))
  return f.format(Object.is(rounded, -0) ? 0 : rounded)
}

const missing = (v: number | null | undefined): v is null | undefined => v === null || v === undefined || !Number.isFinite(v)

/** Knots, nautical miles, metres, °C, hPa: the default (= `Units.default` in contract/api.yaml). */
export const DEFAULT_UNITS: Units = { speed: 'kn', wind: 'kn', distance: 'nm', depth: 'm', temperature: 'c', pressure: 'hpa' }

/** The ready-made sets in Settings; anything else is "custom". */
export const UNIT_PRESETS = {
  nautical: DEFAULT_UNITS,
  nauticalImperial: { speed: 'kn', wind: 'kn', distance: 'nm', depth: 'ft', temperature: 'f', pressure: 'inhg' },
  metric: { speed: 'kmh', wind: 'kmh', distance: 'km', depth: 'm', temperature: 'c', pressure: 'hpa' },
} as const satisfies Record<string, Units>
export type UnitPreset = keyof typeof UNIT_PRESETS

/** The choices per kind of value, in the order Settings offers them. */
export const UNIT_CHOICES = {
  speed: ['kn', 'kmh', 'mph'],
  wind: ['kn', 'ms', 'kmh'],
  distance: ['nm', 'km', 'mi'],
  depth: ['m', 'ft', 'fm'],
  temperature: ['c', 'f'],
  pressure: ['hpa', 'inhg'],
} as const satisfies { [K in keyof Units]: ReadonlyArray<Units[K]> }

/** Unit symbols as shown next to numbers. */
export const UNIT_SYMBOLS: Record<string, string> = {
  kn: 'kn',
  kmh: 'km/h',
  mph: 'mph',
  ms: 'm/s',
  nm: 'nm',
  km: 'km',
  mi: 'mi',
  m: 'm',
  ft: 'ft',
  fm: 'fm',
  c: '°C',
  f: '°F',
  hpa: 'hPa',
  inhg: 'inHg',
}

let units: Units = DEFAULT_UNITS
let unitsKey = JSON.stringify(DEFAULT_UNITS)

/** Sets the units every format… call uses. Cheap when nothing changed (called while rendering). */
export function applyUnits(next: Units | undefined): void {
  const value = next ?? DEFAULT_UNITS
  const key = JSON.stringify(value)
  if (key === unitsKey) return
  units = value
  unitsKey = key
}
export const currentUnits = (): Units => units
/** Changes whenever the units do: for memoised values (charts) that hold converted numbers. */
export const currentUnitsKey = (): string => unitsKey

/** Which ready-made set these units are, or `custom`. */
export function presetOf(u: Units): UnitPreset | 'custom' {
  for (const [name, preset] of Object.entries(UNIT_PRESETS) as Array<[UnitPreset, Units]>) {
    if ((Object.keys(preset) as Array<keyof Units>).every((k) => preset[k] === u[k])) return name
  }
  return 'custom'
}

/** Conversions from SI (Signal K) units. */
export const convert = {
  /** m/s → knots */
  knots: (ms: number) => ms * (3600 / 1852),
  /** m/s → km/h */
  kmh: (ms: number) => ms * 3.6,
  /** m/s → miles per hour */
  mph: (ms: number) => ms * (3600 / 1609.344),
  /** m → nautical miles */
  nauticalMiles: (m: number) => m / 1852,
  /** m → statute miles */
  miles: (m: number) => m / 1609.344,
  /** m → feet */
  feet: (m: number) => m / 0.3048,
  /** m → fathoms (6 ft) */
  fathoms: (m: number) => m / 1.8288,
  /** rad → degrees 0 ≤ x < 360 */
  degrees: (rad: number) => (((rad * 180) / Math.PI) % 360 + 360) % 360,
  /** K → °C */
  celsius: (k: number) => k - 273.15,
  /** K → °F */
  fahrenheit: (k: number) => ((k - 273.15) * 9) / 5 + 32,
  /** Pa → hPa */
  hectopascal: (pa: number) => pa / 100,
  /** Pa → inches of mercury */
  inchesOfMercury: (pa: number) => pa / 3386.389,
  /** ratio 0–1 → % */
  percent: (ratio: number) => ratio * 100,
}

const speedIn = (unit: Units['speed'] | Units['wind'], ms: number) =>
  unit === 'kn' ? convert.knots(ms) : unit === 'kmh' ? convert.kmh(ms) : unit === 'mph' ? convert.mph(ms) : ms

/** SI → the number shown, in the current units (charts draw these). */
export function toDisplay(quantity: 'speed' | 'windSpeed' | 'distance' | 'depth' | 'temperature' | 'pressure', si: number): number {
  switch (quantity) {
    case 'speed':
      return speedIn(units.speed, si)
    case 'windSpeed':
      return speedIn(units.wind, si)
    case 'distance':
      return units.distance === 'nm' ? convert.nauticalMiles(si) : units.distance === 'km' ? si / 1000 : convert.miles(si)
    case 'depth':
      return units.depth === 'm' ? si : units.depth === 'ft' ? convert.feet(si) : convert.fathoms(si)
    case 'temperature':
      return units.temperature === 'c' ? convert.celsius(si) : convert.fahrenheit(si)
    case 'pressure':
      return units.pressure === 'hpa' ? convert.hectopascal(si) : convert.inchesOfMercury(si)
  }
}

/** The symbol shown for a quantity in the current units ("kn", "km/h", "°F" …). */
export function unitOf(quantity: 'speed' | 'windSpeed' | 'distance' | 'depth' | 'temperature' | 'pressure'): string {
  const key = quantity === 'windSpeed' ? units.wind : units[quantity]
  return UNIT_SYMBOLS[key]!
}

/** What a value measures; decides conversion, precision and unit. */
export type Quantity =
  | 'speed'
  | 'windSpeed'
  | 'distance'
  | 'bearing'
  | 'angle'
  | 'temperature'
  | 'pressure'
  | 'percent'
  | 'depth'
  | 'boatLength'
  | 'waveHeight'
  | 'period'
  | 'voltage'
  | 'current'
  | 'precipitation'
  | 'rainAmount'

/** A display value split into number and unit (big number, small unit). `value` is "—" when missing. */
export interface Measure {
  value: string
  unit: string
}

/** SI value → display number and unit, in the current units. */
export function measure(quantity: Quantity, si: number | null | undefined, digits?: number): Measure {
  const m = (value: string, unit: string): Measure => ({ value: missing(si) ? NONE : value, unit })
  const v = missing(si) ? 0 : si
  switch (quantity) {
    case 'speed':
    case 'windSpeed':
    case 'temperature':
      return m(num(toDisplay(quantity, v), digits ?? 1), unitOf(quantity))
    case 'distance': {
      const d = toDisplay('distance', v)
      return m(num(d, digits ?? (d < 1 ? 2 : d < 100 ? 1 : 0)), unitOf('distance'))
    }
    case 'bearing':
      return m(String(Math.round(convert.degrees(v)) % 360).padStart(3, '0'), '°')
    case 'angle': {
      const deg = Math.round((v * 180) / Math.PI)
      return m(String((((deg + 180) % 360) + 360) % 360 - 180), '°')
    }
    case 'pressure':
      return m(num(toDisplay('pressure', v), digits ?? (units.pressure === 'inhg' ? 2 : 0)), unitOf('pressure'))
    case 'percent':
      return m(num(convert.percent(v), digits ?? 0), '%')
    case 'depth':
      return m(num(toDisplay('depth', v), digits ?? 1), unitOf('depth'))
    case 'boatLength':
      return boatLengthUnit() === 'ft' ? m(num(convert.feet(v), digits ?? 1), 'ft') : m(num(v, digits ?? 2), 'm')
    case 'waveHeight':
      // like boat lengths: feet when depth is in feet, else metres
      return boatLengthUnit() === 'ft' ? m(num(convert.feet(v), digits ?? 1), 'ft') : m(num(v, digits ?? 1), 'm')
    case 'period':
      return m(num(v, digits ?? 0), 's')
    case 'voltage':
      return m(num(v, digits ?? 1), 'V')
    case 'current':
      return m(num(v, digits ?? 1), 'A')
    case 'precipitation':
      return m(num(v, digits ?? 1), 'mm/h')
    case 'rainAmount':
      return m(num(v, digits ?? (v > 0 && v < 9.95 ? 1 : 0)), 'mm')
  }
}

/** A number already in display units (charts) with the unit of `quantity`: "5.2 kn". */
export function measureDisplay(quantity: 'speed' | 'windSpeed', value: number | null, digits = 1): Measure {
  return { value: value === null || !Number.isFinite(value) ? NONE : num(value, digits), unit: unitOf(quantity) }
}

/** "5.2 kn"; degrees without a space ("045°"); "—" when missing. */
export function format(quantity: Quantity, si: number | null | undefined, digits?: number): string {
  const { value, unit } = measure(quantity, si, digits)
  if (value === NONE) return NONE
  return unit === '°' ? `${value}°` : `${value} ${unit}`
}

/** A change of air pressure (Pa, sign dropped): "2.1 hPa", "0.06 inHg". */
export const formatPressureChange = (pa: number) => format('pressure', Math.abs(pa), units.pressure === 'inhg' ? 2 : 1)
/** Boat speed (m/s): "5.2 kn". */
export const formatSpeed = (ms: number | null | undefined, digits = 1) => format('speed', ms, digits)
/** Wind speed (m/s), in the wind unit: "14.2 kn", "7.3 m/s". */
export const formatWindSpeed = (ms: number | null | undefined, digits = 1) => format('windSpeed', ms, digits)
/** Distance (m): "0.35 nm", "12.3 nm", "1,234 nm". */
export const formatDistance = (m: number | null | undefined) => format('distance', m)
/** Direction (rad) in whole degrees, three digits: "045°". Course, heading, wind direction. */
export const formatBearing = (rad: number | null | undefined) => format('bearing', rad)
/** Signed angle (rad), e.g. apparent wind angle: "-35°" (port) / "35°" (starboard). */
export const formatAngle = (rad: number | null | undefined) => format('angle', rad)
/** Temperature (K): "18.4 °C". */
export const formatTemperature = (k: number | null | undefined) => format('temperature', k)
/** Pressure (Pa): "1013 hPa", "29.92 inHg". */
export const formatPressure = (pa: number | null | undefined) => format('pressure', pa)
/** Ratio 0–1 in percent: "65 %". Humidity, clouds, state of charge. */
export const formatPercent = (ratio: number | null | undefined) => format('percent', ratio)
/** Depth (m): "4.2 m", "13.8 ft". */
export const formatDepth = (m: number | null | undefined) => format('depth', m)
/** Electric potential (V): "12.6 V". */
/** Boat dimensions (length, beam, draft, air height): feet when depth is in feet, else metres (fathoms are for water). */
export const boatLengthUnit = (): 'm' | 'ft' => (units.depth === 'ft' ? 'ft' : 'm')
export const formatBoatLength = (m: number | null | undefined) => format('boatLength', m)
/** A short distance (m), e.g. a rock's from the line: "40 m", "131 ft". */
export const formatNear = (m: number) => format('boatLength', m, 0)
/** m → the number to put in a form field, in `boatLengthUnit()` (no grouping, the user's decimal mark). */
export function boatLengthInput(m: number | null): string {
  if (m === null) return ''
  const v = boatLengthUnit() === 'ft' ? Math.round(convert.feet(m) * 10) / 10 : m
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false }).format(v)
}
/** A form field's text in `boatLengthUnit()` → m; '' → null; undefined when it is no number ("9,4" and "9.4" both work). */
export function parseBoatLength(text: string): number | null | undefined {
  const s = text.trim().replace(',', '.')
  if (!s) return null
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return undefined
  const v = Number(s)
  return boatLengthUnit() === 'ft' ? Math.round(v * 0.3048 * 100) / 100 : v
}

export const formatVoltage = (v: number | null | undefined) => format('voltage', v)
/** Current (A): "-3.4 A" (negative = discharging). */
export const formatCurrent = (a: number | null | undefined) => format('current', a)
/** Rain/snow (mm per hour): "0.4 mm/h". */
export const formatPrecipitation = (mmPerHour: number | null | undefined) => format('precipitation', mmPerHour)

/** Position in degrees and decimal minutes: 54°19.398'N 010°08.364'E (as in the TXT logbook). */
export function formatPosition(latitude: number, longitude: number): string {
  return `${dm(latitude, 2, 'N', 'S')} ${dm(longitude, 3, 'E', 'W')}`
}

function dm(value: number, degDigits: number, pos: string, neg: string): string {
  const abs = Math.abs(value)
  let deg = Math.floor(abs)
  let min = Number(((abs - deg) * 60).toFixed(3))
  if (min >= 60) {
    deg += 1
    min = 0
  }
  return `${String(deg).padStart(degDigits, '0')}°${min.toFixed(3).padStart(6, '0')}'${value < 0 ? neg : pos}`
}

/** Duration (s): "45 min", "1 h 05 min", "3 d 4 h". */
export function formatDuration(seconds: number | null | undefined): string {
  if (missing(seconds)) return NONE
  const total = Math.max(0, Math.round(seconds / 60))
  const d = Math.floor(total / 1440)
  const h = Math.floor((total % 1440) / 60)
  const m = total % 60
  if (d > 0) return `${d} d ${h} h`
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`
  return `${m} min`
}

/** A boat speed (m/s) as a form field's text in the user's speed unit, one decimal at most. */
export function speedInput(ms: number | null): string {
  if (ms === null) return ''
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }).format(toDisplay('speed', ms))
}
/** A form field's text in the user's speed unit → m/s; '' → null; undefined when it is no number. */
export function parseSpeed(text: string): number | null | undefined {
  const s = text.trim().replace(',', '.')
  if (!s) return null
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return undefined
  return Number(s) / toDisplay('speed', 1)
}
