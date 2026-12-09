/**
 * The map's markers, small, for lists next to the map. Decorative: the text beside them says what
 * they are.
 * - `start` / `end`: the pins (BoatMap `.map-pin`: same teardrop, `--pin-start` / `--pin-end`, white
 *   centre). Nudged down (CSS) so the round head, not the whole teardrop, lines up with the text.
 * - `boat`: the boat marker (BoatMap `boatElement`), for a track that has no end yet.
 */
export function PinIcon({ kind, size = 16, home = false }: { kind: 'start' | 'end' | 'boat'; size?: number; home?: boolean }) {
  if (kind === 'boat') {
    return (
      <svg className="pin-icon pin-icon-boat" viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
        <path d="M16 3 L25 27 L16 22 L7 27 Z" />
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
