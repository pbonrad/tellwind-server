/**
 * Display units. The server stores and serves raw Signal K (SI) units; this is the one place
 * that converts them. Units are fixed for now (owner's decision); a unit setting would change
 * the conversions here and nothing else.
 *
 * Numbers and dates are formatted for the browser's locale (decimal comma in Germany …);
 * the interface texts come from `i18n/`.
 */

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

export const UNITS = {
  speed: 'kn',
  distance: 'nm',
  depth: 'm',
  temperature: '°C',
  pressure: 'hPa',
} as const

/** Conversions from SI (Signal K) units. */
export const convert = {
  /** m/s → knots */
  knots: (ms: number) => ms * (3600 / 1852),
  /** m → nautical miles */
  nauticalMiles: (m: number) => m / 1852,
  /** rad → degrees 0 ≤ x < 360 */
  degrees: (rad: number) => (((rad * 180) / Math.PI) % 360 + 360) % 360,
  /** K → °C */
  celsius: (k: number) => k - 273.15,
  /** Pa → hPa */
  hectopascal: (pa: number) => pa / 100,
  /** ratio 0–1 → % */
  percent: (ratio: number) => ratio * 100,
}

/** What a value measures; decides conversion, precision and unit. */
export type Quantity =
  | 'speed'
  | 'distance'
  | 'bearing'
  | 'angle'
  | 'temperature'
  | 'pressure'
  | 'percent'
  | 'depth'
  | 'voltage'
  | 'current'
  | 'precipitation'

/** A display value split into number and unit (big number, small unit). `value` is "—" when missing. */
export interface Measure {
  value: string
  unit: string
}

/** SI value → display number and unit. */
export function measure(quantity: Quantity, si: number | null | undefined, digits?: number): Measure {
  const m = (value: string, unit: string): Measure => ({ value: missing(si) ? NONE : value, unit })
  const v = missing(si) ? 0 : si
  switch (quantity) {
    case 'speed':
      return m(num(convert.knots(v), digits ?? 1), UNITS.speed)
    case 'distance': {
      const nm = convert.nauticalMiles(v)
      return m(num(nm, digits ?? (nm < 1 ? 2 : nm < 100 ? 1 : 0)), UNITS.distance)
    }
    case 'bearing':
      return m(String(Math.round(convert.degrees(v)) % 360).padStart(3, '0'), '°')
    case 'angle': {
      const deg = Math.round((v * 180) / Math.PI)
      return m(String((((deg + 180) % 360) + 360) % 360 - 180), '°')
    }
    case 'temperature':
      return m(num(convert.celsius(v), digits ?? 1), UNITS.temperature)
    case 'pressure':
      return m(num(convert.hectopascal(v), digits ?? 0), UNITS.pressure)
    case 'percent':
      return m(num(convert.percent(v), digits ?? 0), '%')
    case 'depth':
      return m(num(v, digits ?? 1), UNITS.depth)
    case 'voltage':
      return m(num(v, digits ?? 1), 'V')
    case 'current':
      return m(num(v, digits ?? 1), 'A')
    case 'precipitation':
      return m(num(v, digits ?? 1), 'mm/h')
  }
}

/** "5.2 kn"; degrees without a space ("045°"); "—" when missing. */
export function format(quantity: Quantity, si: number | null | undefined, digits?: number): string {
  const { value, unit } = measure(quantity, si, digits)
  if (value === NONE) return NONE
  return unit === '°' ? `${value}°` : `${value} ${unit}`
}

/** Speed (m/s) in knots: "5.2 kn". */
export const formatSpeed = (ms: number | null | undefined, digits = 1) => format('speed', ms, digits)
/** Distance (m) in nautical miles: "0.35 nm", "12.3 nm", "1,234 nm". */
export const formatDistance = (m: number | null | undefined) => format('distance', m)
/** Direction (rad) in whole degrees, three digits: "045°". Course, heading, wind direction. */
export const formatBearing = (rad: number | null | undefined) => format('bearing', rad)
/** Signed angle (rad), e.g. apparent wind angle: "-35°" (port) / "35°" (starboard). */
export const formatAngle = (rad: number | null | undefined) => format('angle', rad)
/** Temperature (K) in °C: "18.4 °C". */
export const formatTemperature = (k: number | null | undefined) => format('temperature', k)
/** Pressure (Pa) in hPa: "1013 hPa". */
export const formatPressure = (pa: number | null | undefined) => format('pressure', pa)
/** Ratio 0–1 in percent: "65 %". Humidity, clouds, state of charge. */
export const formatPercent = (ratio: number | null | undefined) => format('percent', ratio)
/** Depth or other length (m): "4.2 m". */
export const formatDepth = (m: number | null | undefined) => format('depth', m)
/** Electric potential (V): "12.6 V". */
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
