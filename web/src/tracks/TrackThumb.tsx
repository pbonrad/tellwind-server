import type { Map as MapLibreMap } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import type { LineString } from '../api/schema.gen.ts'
import { TrackOutline } from './TrackOutline.tsx'
import { canDrawThumbnails, createThumbnailMap, showLine, useThumbnail } from './thumbnails.ts'

/**
 * The picture on a track card: a map thumbnail of a finished track, or a live map of the track
 * under way (a boat has at most one, so at most one live map). The outline shows until the map
 * is there, and where none can be drawn.
 */
export function TrackThumb({ trackId, geometry, ended }: { trackId: string; geometry: LineString; ended: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const url = useThumbnail(trackId, geometry.coordinates, ended, ref)
  return (
    <div className="track-thumb" ref={ref}>
      {!ended ? (
        <LiveTrackMap geometry={geometry} />
      ) : url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        <TrackOutline geometry={geometry} ended />
      )}
    </div>
  )
}

/**
 * A small live map in the thumbnails' look; the line follows the track as the list refreshes it.
 * Not interactive: the card around it is the link.
 */
function LiveTrackMap({ geometry }: { geometry: LineString }) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibreMap | undefined>(undefined)
  const [ready, setReady] = useState(false)
  const coordinates = useRef(geometry.coordinates)
  coordinates.current = geometry.coordinates

  useEffect(() => {
    const el = container.current
    if (!el || !canDrawThumbnails()) return
    let active = true
    createThumbnailMap(el)
      .then((m) => {
        if (!active) return m.remove()
        map.current = m
        showLine(m, coordinates.current)
        m.once('idle', () => active && setReady(true))
      })
      .catch(() => undefined) // offline or no WebGL: the outline stays
    return () => {
      active = false
      map.current?.remove()
      map.current = undefined
    }
  }, [])

  useEffect(() => {
    if (map.current) showLine(map.current, geometry.coordinates)
  }, [geometry])

  return (
    <div className="live-thumb">
      {ready ? null : <TrackOutline geometry={geometry} ended={false} />}
      <div ref={container} className={ready ? 'live-thumb-map' : 'live-thumb-map live-thumb-loading'} aria-hidden="true" />
    </div>
  )
}
