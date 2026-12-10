/**
 * The map's markers, small, for lists next to the map. Decorative: the text beside them says what
 * they are.
 * - `start` / `end`: the pins (BoatMap `.map-pin`: same teardrop, `--pin-start` / `--pin-end`, white
 *   centre). Nudged down (CSS) so the round head, not the whole teardrop, lines up with the text.
 * - `destination`: the end's pin, hollow: the boat is not there yet.
 * - `boat`: the boat marker (BoatMap `boatElement`), for a track that has no end yet.
 */
export function PinIcon({ kind, size = 16, home = false }: { kind: 'start' | 'end' | 'boat' | 'destination'; size?: number; home?: boolean }) {
  if (kind === 'boat') {
    return (
      <svg className="pin-icon pin-icon-boat" viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
        <path d="M16 3 L25 27 L16 22 L7 27 Z" />
      </svg>
    )
  }
  if (kind === 'destination') {
    const color = home ? 'var(--pin-home)' : 'var(--pin-end)'
    return (
      <svg className="pin-icon pin-icon-destination" viewBox="0 0 22 30" width={(size * 22) / 30} height={size} aria-hidden="true">
        <path d="M11 1.8C6 1.8 1.8 5.8 1.8 10.8 1.8 16.5 11 27.2 11 27.2S20.2 16.5 20.2 10.8C20.2 5.8 16 1.8 11 1.8Z" fill="none" stroke={color} strokeWidth={3} />
        {home ? <path d="M11 5 16.5 10h-1.6v5H7.1v-5H5.5Z" fill={color} /> : <circle cx="11" cy="11" r="3" fill={color} />}
      </svg>
    )
  }
  return (
    <svg className={`pin-icon pin-icon-${kind}`} viewBox="0 0 22 30" width={(size * 22) / 30} height={size} aria-hidden="true">
      <path d="M11 0C5 0 0 4.8 0 10.8 0 18 11 30 11 30S22 18 22 10.8C22 4.8 17 0 11 0Z" fill={home ? 'var(--pin-home)' : `var(--pin-${kind})`} />
      {/* home harbour: a house, like on the map */}
      {home ? <path d="M11 4.5 17 10h-1.7v5.5H6.7V10H5Z" fill="#fff" /> : <circle cx="11" cy="11" r="4" fill="#fff" />}
    </svg>
  )
}
