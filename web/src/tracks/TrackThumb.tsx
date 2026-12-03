import type { Map as MapLibreMap } from 'maplibre-gl'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LineString } from '../api/schema.gen.ts'
import { TrackOutline } from './TrackOutline.tsx'
import { canDrawThumbnails, createThumbnailMap, showLine, useThumbnail, type Lines } from './thumbnails.ts'

/**
 * The picture on a track card: a map thumbnail of a finished track, or a live map of the track
 * under way (a boat has at most one, so at most one live map). The outline shows until the map
 * is there, and where none can be drawn.
 */
export function TrackThumb({ trackId, geometry, ended }: { trackId: string; geometry: LineString; ended: boolean }) {
  return (
    <MapThumb cacheKey={trackId} lines={geometry} live={!ended} fallback={<TrackOutline geometry={geometry} ended={ended} />} />
  )
}

/**
 * A map thumbnail of lines (a track, a trip's tracks): a stored picture, or a live map while
 * they still grow (`live`: the track under way, the current trip). `fallback` shows until the
 * map is there, and where none can be drawn.
 */
export function MapThumb({ cacheKey, lines, live, fallback }: { cacheKey: string; lines: Lines | null; live: boolean; fallback: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const url = useThumbnail(cacheKey, lines, !live, ref)
  return (
    <div className="track-thumb" ref={ref}>
      {live && lines ? (
        <LiveMap lines={lines} fallback={fallback} />
      ) : url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        fallback
      )}
    </div>
  )
}

/**
 * A small live map in the thumbnails' look; the lines follow as the list refreshes them.
 * Not interactive: the card around it is the link.
 */
function LiveMap({ lines, fallback }: { lines: Lines; fallback: ReactNode }) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibreMap | undefined>(undefined)
  const [ready, setReady] = useState(false)
  const current = useRef(lines)
  current.current = lines

  useEffect(() => {
    const el = container.current
    if (!el || !canDrawThumbnails()) return
    let active = true
    createThumbnailMap(el)
      .then((m) => {
        if (!active) return m.remove()
        map.current = m
        showLine(m, current.current)
        m.once('idle', () => active && setReady(true))
      })
      .catch(() => undefined) // offline or no WebGL: the fallback stays
    return () => {
      active = false
      map.current?.remove()
      map.current = undefined
    }
  }, [])

  useEffect(() => {
    if (map.current) showLine(map.current, lines)
  }, [lines])

  return (
    <div className="live-thumb">
      {ready ? null : fallback}
      <div ref={container} className={ready ? 'live-thumb-map' : 'live-thumb-map live-thumb-loading'} aria-hidden="true" />
    </div>
  )
}
