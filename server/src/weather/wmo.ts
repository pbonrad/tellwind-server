/**
 * WMO weather interpretation codes (Open-Meteo's `weather_code`) → the OpenWeatherMap-style condition id,
 * group, description and icon the stored data and the web app's icons already use
 * (https://openweathermap.org/weather-conditions). The raw code stays in the stored response.
 */
const TABLE: Record<number, [id: number, condition: string, description: string, icon: string]> = {
  0: [800, 'Clear', 'clear sky', '01'],
  1: [801, 'Clouds', 'mainly clear', '02'],
  2: [802, 'Clouds', 'partly cloudy', '03'],
  3: [804, 'Clouds', 'overcast', '04'],
  45: [741, 'Fog', 'fog', '50'],
  48: [741, 'Fog', 'freezing fog', '50'],
  51: [300, 'Drizzle', 'light drizzle', '09'],
  53: [301, 'Drizzle', 'drizzle', '09'],
  55: [302, 'Drizzle', 'heavy drizzle', '09'],
  56: [300, 'Drizzle', 'light freezing drizzle', '09'],
  57: [302, 'Drizzle', 'freezing drizzle', '09'],
  61: [500, 'Rain', 'light rain', '10'],
  63: [501, 'Rain', 'moderate rain', '10'],
  65: [502, 'Rain', 'heavy rain', '10'],
  66: [511, 'Rain', 'light freezing rain', '13'],
  67: [511, 'Rain', 'freezing rain', '13'],
  71: [600, 'Snow', 'light snow', '13'],
  73: [601, 'Snow', 'snow', '13'],
  75: [602, 'Snow', 'heavy snow', '13'],
  77: [600, 'Snow', 'snow grains', '13'],
  80: [520, 'Rain', 'light rain showers', '09'],
  81: [521, 'Rain', 'rain showers', '09'],
  82: [522, 'Rain', 'heavy rain showers', '09'],
  85: [620, 'Snow', 'light snow showers', '13'],
  86: [621, 'Snow', 'snow showers', '13'],
  95: [211, 'Thunderstorm', 'thunderstorm', '11'],
  96: [201, 'Thunderstorm', 'thunderstorm with hail', '11'],
  99: [202, 'Thunderstorm', 'thunderstorm with heavy hail', '11'],
}

export interface Condition {
  conditionId: number | null
  condition: string | null
  description: string | null
  icon: string | null
}

const NONE: Condition = { conditionId: null, condition: null, description: null, icon: null }

/** The condition for a WMO code; `isDay` picks the day or night icon (day when unknown). */
export function wmoCondition(code: number | null | undefined, isDay?: number | boolean | null): Condition {
  const row = code == null ? undefined : TABLE[code]
  if (!row) return NONE
  const [conditionId, condition, description, icon] = row
  const night = isDay === 0 || isDay === false
  return { conditionId, condition, description, icon: `${icon}${night ? 'n' : 'd'}` }
}
