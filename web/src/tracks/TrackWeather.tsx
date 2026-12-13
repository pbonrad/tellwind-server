import { useEffect, useMemo, useState } from 'react'
import type { WeatherObservation } from '../api/schema.gen.ts'
import type { ExpectedBoat } from '../map/BoatMap.tsx'
import { formatWeekdayTime } from '../format/time.ts'
import { currentUnitsKey, format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { extremesOf, observationRows } from '../weather/rows.ts'
import { WeatherCharts, weatherChartData } from '../weather/WeatherCharts.tsx'
import { WeatherExtremes } from '../weather/WeatherExtremes.tsx'
import { WeatherList } from './WeatherList.tsx'
import { positionAlong } from '../planned/routeWeather.ts'
import { pointOfSail } from '../weather/pointOfSail.ts'

/** Where the map shows the boat for a moment of the weather (an outlined boat, as on a route's weather, with the
 * wind there in its Weather tab). */
export type ExpectedAt = ExpectedBoat | null

/**
 * A track's weather like the weather along a planned route (release 0.17, owner's wish): the tiles (wind lowest to
 * highest, max gusts, max waves), wind and wave charts over the track's time, then the table by day. Pointing at a
 * chart or a row shows where the boat was on the map (`onExpected`). Under way (`newestFirst`) the table starts with
 * the newest reading.
 */
export function TrackWeather({
  weather,
  line,
  distance,
  start,
  end,
  newestFirst = false,
  onExpected,
}: {
  weather: WeatherObservation[]
  /** The track's line ([lon, lat]) and length: the outlined boat is placed on it by its distance sailed, heading its way. */
  line: number[][]
  distance: number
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
  useEffect(() => {
    if (!at) return onExpected?.(null)
    // on the line by the distance sailed, with the course there (like a route's weather): the wind angle too
    const along = at.along
    const boat = along !== null && line.length > 1 ? positionAlong(false, line, distance, along) : { position: at.position, direction: null }
    const w = at.weather
    onExpected?.({
      ...boat,
      wind: w?.windDirection != null && w.windSpeed != null ? { from: w.windDirection, speed: w.windSpeed, angle: pointOfSail(w.windDirection, boat.direction) } : null,
    })
  }, [at?.key]) // eslint-disable-line react-hooks/exhaustive-deps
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
