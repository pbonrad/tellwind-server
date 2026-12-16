import type { ReactNode } from 'react'
import { WindArrow } from '../components/WindArrow.tsx'

/**
 * An arrow pointing downwind (`from` as in `WindArrow`), the value, and the direction in words for screen readers: the
 * tables' wind, waves and current (in weather/ since 0.18.1, maintainer review C3; it was in tracks/WeatherList.tsx).
 */
export function Directed({ from, words, children }: { from: number | null; words: string | null; children: ReactNode }) {
  return (
    <span className="weather-track-directed">
      {from !== null ? <WindArrow from={from} /> : null}
      {children}
      {words ? <span className="visually-hidden"> {words}</span> : null}
    </span>
  )
}
