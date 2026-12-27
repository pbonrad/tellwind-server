import { useEffect, useState, type RefObject } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'

/** Below this width every page puts its map above the rest and scrolls as a whole (styles: `min-width: 900px`). */
const STACKED = '(max-width: 899px)'

function useStacked(): boolean {
  const [stacked, setStacked] = useState(() => window.matchMedia(STACKED).matches)
  useEffect(() => {
    const query = window.matchMedia(STACKED)
    const update = () => setStacked(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return stacked
}

/** Whether the page has its map above the rest and scrolls as a whole (phones). */
export const mapAbove = (): boolean => window.matchMedia?.(STACKED).matches ?? false

/** On phones the map may be scrolled away above the list whose row was tapped: the page goes back up to it; not where it is in view. */
export function scrollToMap(map: MapLibreMap): void {
  if (!mapAbove()) return
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  map.getContainer().closest('.boat-map')?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' })
}

/**
 * Scrolling a page doesn't get stuck on its map (0.29, owner's wish): the wheel and one finger scroll the page, ⌘ / Ctrl
 * and the wheel or two fingers move the map, which says so when it is tried without. On phones for every map; on wider
 * screens only for one `inPage`, in the middle of a page, as elsewhere the map is the main thing. Never in full screen.
 * Call it after the effect that creates the map.
 */
export function usePageScroll(map: RefObject<MapLibreMap | undefined>, { inPage = false, full = false }: { inPage?: boolean; full?: boolean } = {}): void {
  const stacked = useStacked()
  const on = !full && (inPage || stacked)
  useEffect(() => {
    if (on) map.current?.cooperativeGestures.enable()
    else map.current?.cooperativeGestures.disable()
  }, [map, on])
}
