import { LngLatBounds } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { BORDER_ZOOM, CLOSE_ZOOM, closeUp, type WayMarker } from '../src/map/WayMarkers.tsx'

const item = (more: Partial<WayMarker> = {}): WayMarker => ({ id: '1', icon: 'bridge', position: { latitude: 53, longitude: 5 }, tone: 'plain', label: 'Bridge', ...more })

/** A map at `zoom` that shows the item or not; a stretch fits at `fits`. */
const map = (zoom: number, inView = true, fits = 12) =>
  ({
    getZoom: () => zoom,
    getBounds: () => (inView ? new LngLatBounds([4, 52], [6, 54]) : new LngLatBounds([8, 52], [9, 54])),
    getContainer: () => ({ clientWidth: 600, clientHeight: 400 }) as HTMLElement,
    cameraForBounds: (bounds: LngLatBounds, options: { maxZoom: number }) => ({ center: bounds.getCenter(), zoom: Math.min(fits, options.maxZoom) }),
  }) as unknown as Parameters<typeof closeUp>[0]

describe('a click on a row of "On the way" (2026-12-26)', () => {
  it('goes close to a bridge, less close to a border', () => {
    expect(closeUp(map(9), item())).toEqual({ center: [5, 53], zoom: CLOSE_ZOOM })
    expect(closeUp(map(9), item({ zoom: BORDER_ZOOM }))).toEqual({ center: [5, 53], zoom: BORDER_ZOOM })
  })

  it('never zooms out: in view it stays, off screen it only moves', () => {
    expect(closeUp(map(15), item())).toBeNull()
    expect(closeUp(map(15, false), item())).toEqual({ center: [5, 53] })
    expect(closeUp(map(12), item({ zoom: BORDER_ZOOM }))).toBeNull()
  })

  it('shows the whole of a stretch, a short one no closer than a bridge', () => {
    const line = [[5, 53], [5.2, 53.1]]
    const camera = closeUp(map(9), item({ line }))
    expect(camera).toMatchObject({ zoom: 12 })
    expect((camera!.center as { lng: number }).lng).toBeCloseTo(5.1)
    expect(closeUp(map(9, true, 18), item({ line }))).toMatchObject({ zoom: CLOSE_ZOOM })
    expect(closeUp(map(13), item({ line }))).toBeNull()
  })
})
