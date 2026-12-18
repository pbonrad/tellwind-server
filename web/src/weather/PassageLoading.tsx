/**
 * While the first answer comes (2026-12-17, owner's wish: nicer than a grey line): the words with a spinner, and
 * shimmering stand-ins shaped like what follows (the overview, the six tiles, a chart), so the page does not jump. A
 * route's weather and, since 0.20, a track's.
 */
export function PassageLoading({ text }: { text: string }) {
  return (
    <div className="route-weather-loading">
      <p className="route-weather-loading-text" role="status">
        <span className="spinner" aria-hidden="true" />
        {text}
      </p>
      <div className="route-weather-loading-shapes" aria-hidden="true">
        <span className="skeleton-line" style={{ inlineSize: '55%' }} />
        <span className="skeleton-line" style={{ inlineSize: '40%' }} />
        <span className="skeleton-line skeleton-line-short" />
        <div className="route-weather-loading-tiles">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="skeleton-line" />
          ))}
        </div>
        <span className="skeleton-line route-weather-loading-chart" />
      </div>
    </div>
  )
}
