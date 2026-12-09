/** The wind's direction as an arrow pointing where it blows to (meteorology gives where it comes from). */
export function WindArrow({ from }: { from: number | null }) {
  if (from === null) return null
  return (
    <svg className="wind-arrow" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: `rotate(${(from * 180) / Math.PI + 180}deg)` }}>
      <path d="M6 1v9M2.5 6.5 6 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
