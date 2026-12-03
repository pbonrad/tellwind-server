/**
 * The map's start/end pin (BoatMap `.map-pin`: same teardrop, colours `--pin-start` / `--pin-end`,
 * white centre), small, for lists next to the map. Decorative: the text beside it says start/end.
 */
export function PinIcon({ kind, size = 16 }: { kind: 'start' | 'end'; size?: number }) {
  return (
    <svg className={`pin-icon pin-icon-${kind}`} viewBox="0 0 22 30" width={(size * 22) / 30} height={size} aria-hidden="true">
      <path d="M11 0C5 0 0 4.8 0 10.8 0 18 11 30 11 30S22 18 22 10.8C22 4.8 17 0 11 0Z" fill={`var(--pin-${kind})`} />
      <circle cx="11" cy="11" r="4" fill="#fff" />
    </svg>
  )
}
