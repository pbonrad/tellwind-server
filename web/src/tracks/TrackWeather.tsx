import { useEffect, useMemo, useState } from 'react'
import type { Position, WeatherObservation } from '../api/schema.gen.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { currentUnitsKey, format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { extremesOf, observationRows } from '../weather/rows.ts'
import { WeatherCharts, weatherChartData } from '../weather/WeatherCharts.tsx'
import { WeatherExtremes } from '../weather/WeatherExtremes.tsx'
import { WeatherList } from './WeatherList.tsx'

/** Where the map shows the boat for a moment of the weather (an outlined boat, as on a route's weather). */
export type ExpectedAt = { position: Position; direction: number | null } | null

/**
 * A track's weather like the weather along a planned route (release 0.17, owner's wish): the tiles (wind lowest to
 * highest, max gusts, max waves), wind and wave charts over the track's time, then the table by day. Pointing at a
 * chart or a row shows where the boat was on the map (`onExpected`). Under way (`newestFirst`) the table starts with
 * the newest reading.
 */
export function TrackWeather({
  weather,
  start,
  end,
  newestFirst = false,
  onExpected,
}: {
  weather: WeatherObservation[]
  start: string
  end: string
  newestFirst?: boolean
  onExpected?: (at: ExpectedAt) => void
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const rows = useMemo(() => observationRows(weather), [weather])
  const unitsKey = currentUnitsKey()
  const data = useMemo(
    () => weatherChartData(rows.map((r) => ({ ts: r.ts, windSpeed: r.weather?.windSpeed ?? null, windGust: r.weather?.windGust ?? null, waveHeight: r.weather?.waveHeight ?? null }))),
    [rows, unitsKey], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const at = hovered !== null ? rows[hovered] : undefined
  useEffect(() => onExpected?.(at ? { position: at.position, direction: null } : null), [at?.key]) // eslint-disable-line react-hooks/exhaustive-deps
  // the map's boat goes when the tab does
  useEffect(() => () => onExpected?.(null), []) // eslint-disable-line react-hooks/exhaustive-deps
  const range: [number, number] = [Date.parse(start) / 1000, Math.max(Date.parse(end), Date.parse(start) + 60_000) / 1000]
  return (
    <div className="track-weather">
      <WeatherExtremes x={extremesOf(rows)} label={t('trackWeather.extremes')} />
      <WeatherCharts
        data={data}
        range={range}
        hovered={hovered}
        onHover={setHovered}
        caption={at ? [formatWeekdayTime(at.ts), at.along !== null && format('distance', at.along)].filter(Boolean).join(' · ') : t('trackWeather.chartHint')}
        syncKey="track-weather"
      />
      <WeatherList weather={weather} newestFirst={newestFirst} hovered={hovered} onHover={setHovered} />
    </div>
  )
}
