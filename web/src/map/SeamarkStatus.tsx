import type { ErrorEvent, Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl'
import { useEffect, useState } from 'react'
import { t } from '../i18n/index.ts'
import { POINT_MIN_ZOOM, SEAMARK_HITS } from './seamarks.ts'

/** Loading this long before the pill shows (a cached tile comes at once). */
export const LOADING_DELAY_MS = 400

type State = 'ready' | 'loading' | 'failed'

/**
 * Whether the seamarks under the pointer can be clicked yet (0.23, owner's wish: after zooming into another area
 * nothing seemed clickable, with no sign why): a quiet pill "Loading seamarks…" while Seamap's tiles for the view are
 * still coming, "Seamarks could not be loaded" when a tile failed (until a tile loads again). Only at zooms where
 * seamarks are clickable, on the maps that have them.
 */
export function SeamarkStatus({ map }: { map: MapLibreMap }) {
  const [state, setState] = useState<State>('ready')
  const [zoomed, setZoomed] = useState(() => map.getZoom() >= POINT_MIN_ZOOM)

  useEffect(() => {
    // the Sea chart's own source, else Nautical's invisible one
    const source = () => (map.getSource('seamap') ? 'seamap' : map.getSource(SEAMARK_HITS) ? SEAMARK_HITS : null)
    let timer: ReturnType<typeof setTimeout> | undefined
    let failed = false
    const loaded = (id: string) => {
      try {
        return map.isSourceLoaded(id)
      } catch {
        return true // gone with a style change
      }
    }
    const onLoading = (e: MapSourceDataEvent) => {
      const id = source()
      if (!id || e.sourceId !== id || timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (!loaded(id)) setState((s) => (s === 'failed' ? s : 'loading'))
      }, LOADING_DELAY_MS)
    }
    const onData = (e: MapSourceDataEvent) => {
      const id = source()
      if (!id || e.sourceId !== id) return
      // a tile came: the source works again
      if (e.tile) failed = false
      if (loaded(id)) setState(failed ? 'failed' : 'ready')
    }
    const onError = (e: ErrorEvent & { sourceId?: string }) => {
      const id = source()
      if (!id || e.sourceId !== id) return
      failed = true
      setState('failed')
    }
    const onZoom = () => setZoomed(map.getZoom() >= POINT_MIN_ZOOM)
    map.on('dataloading', onLoading as never)
    map.on('sourcedata', onData)
    map.on('error', onError)
    map.on('zoomend', onZoom)
    return () => {
      clearTimeout(timer)
      map.off('dataloading', onLoading as never)
      map.off('sourcedata', onData)
      map.off('error', onError)
      map.off('zoomend', onZoom)
    }
  }, [map])

  if (state === 'ready' || !zoomed) return null
  return (
    <div className={`map-status${state === 'failed' ? ' map-status-failed' : ''}`} role="status">
      {t(state === 'failed' ? 'seamark.failed' : 'seamark.loading')}
    </div>
  )
}
