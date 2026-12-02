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

/** Speed (m/s) in knots: "5.2 kn". */
export function formatSpeed(ms: number | null | undefined, digits = 1): string {
  return missing(ms) ? NONE : `${num(convert.knots(ms), digits)} ${UNITS.speed}`
}

/** Distance (m) in nautical miles: "0.35 nm", "12.3 nm", "1,234 nm". */
export function formatDistance(m: number | null | undefined): string {
  if (missing(m)) return NONE
  const nm = convert.nauticalMiles(m)
  const digits = nm < 1 ? 2 : nm < 100 ? 1 : 0
  return `${num(nm, digits)} ${UNITS.distance}`
}

/** Direction (rad) in whole degrees, three digits: "045°". Course, heading, wind direction. */
export function formatBearing(rad: number | null | undefined): string {
  if (missing(rad)) return NONE
  const deg = Math.round(convert.degrees(rad)) % 360
  return `${String(deg).padStart(3, '0')}°`
}

/** Signed angle (rad), e.g. apparent wind angle: "-35°" (port) / "35°" (starboard). */
export function formatAngle(rad: number | null | undefined): string {
  if (missing(rad)) return NONE
  let deg = Math.round((rad * 180) / Math.PI)
  deg = ((deg + 180) % 360 + 360) % 360 - 180
  return `${deg}°`
}

/** Temperature (K) in °C: "18.4 °C". */
export function formatTemperature(k: number | null | undefined): string {
  return missing(k) ? NONE : `${num(convert.celsius(k), 1)} ${UNITS.temperature}`
}

/** Pressure (Pa) in hPa: "1013 hPa". */
export function formatPressure(pa: number | null | undefined): string {
  return missing(pa) ? NONE : `${num(convert.hectopascal(pa), 0)} ${UNITS.pressure}`
}

/** Ratio 0–1 in percent: "65 %". Humidity, clouds, state of charge. */
export function formatPercent(ratio: number | null | undefined): string {
  return missing(ratio) ? NONE : `${num(convert.percent(ratio), 0)} %`
}

/** Depth or other length (m): "4.2 m". */
export function formatDepth(m: number | null | undefined): string {
  return missing(m) ? NONE : `${num(m, 1)} ${UNITS.depth}`
}

/** Electric potential (V): "12.6 V". */
export function formatVoltage(v: number | null | undefined): string {
  return missing(v) ? NONE : `${num(v, 1)} V`
}

/** Current (A): "-3.4 A" (negative = discharging). */
export function formatCurrent(a: number | null | undefined): string {
  return missing(a) ? NONE : `${num(a, 1)} A`
}

/** Rain/snow (mm per hour): "0.4 mm/h". */
export function formatPrecipitation(mmPerHour: number | null | undefined): string {
  return missing(mmPerHour) ? NONE : `${num(mmPerHour, 1)} mm/h`
}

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
