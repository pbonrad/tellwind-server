import { useMemo, type ReactNode } from 'react'
import type { WeatherObservation } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { observationRows } from '../weather/rows.ts'
import { WeatherTable } from '../weather/WeatherTable.tsx'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WindArrow } from '../components/WindArrow.tsx'

/**
 * The weather recorded along a track (track page, dashboard, share pages) as a table like the route weather's (0.17,
 * owner's wish): a heading row per day, Time (the distance sailed small under it) / sky / Temp / Wind (gusts under it) /
 * Waves / Current / Rain (mm in the hour), waves and current only when an observation has them. `newestFirst` under
 * way (the dashboard, a live share page); `hovered` / `onHover` index into `weather` (the map's boat on the track page).
 */
export function WeatherList({
  weather,
  title,
  newestFirst = false,
  hovered = null,
  onHover = () => {},
}: {
  weather: WeatherObservation[]
  title?: string
  newestFirst?: boolean
  hovered?: number | null
  onHover?: (i: number | null) => void
}) {
  const rows = useMemo(() => observationRows(weather), [weather])
  const order = useMemo(() => (newestFirst ? rows.map((_, i) => rows.length - 1 - i) : undefined), [rows, newestFirst])
  return (
    <section className="weather-along" aria-label={title ?? t('track.weather')}>
      {title ? <h2 className="section-label">{title}</h2> : null}
      <WeatherTable
        rows={rows}
        {...(order ? { shown: order } : {})}
        rain="amount"
        temperature
        label={title ?? t('track.weather')}
        hovered={hovered}
        onHover={onHover}
      />
      {credit(weather)}
    </section>
  )
}

/** An arrow pointing downwind (`from` as in `WindArrow`), the value, and the direction in words for screen readers. */
export function Directed({ from, words, children }: { from: number | null; words: string | null; children: ReactNode }) {
  return (
    <span className="weather-track-directed">
      {from !== null ? <WindArrow from={from} /> : null}
      {children}
      {words ? <span className="visually-hidden"> {words}</span> : null}
    </span>
  )
}

/** The credit for the services the list's weather came from (Open-Meteo asks for it wherever its data are shown). */
export function credit(weather: WeatherObservation[]) {
  const sources = new Set(weather.map((w) => w.source))
  if (!sources.has('open-meteo') && !sources.has('openweathermap')) return null
  return (
    <p className="weather-source muted">
      {sources.has('open-meteo') ? <WeatherCredit source="open-meteo" /> : null}
      {sources.has('open-meteo') && sources.has('openweathermap') ? ' · ' : null}
      {sources.has('openweathermap') ? <WeatherCredit source="openweathermap" /> : null}
    </p>
  )
}

/** Two small waves (the words are there for screen readers). */
export function WaveGlyph() {
  return (
    <svg className="wave-glyph" width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
      <path d="M1 4c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0M1 8.5c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}
