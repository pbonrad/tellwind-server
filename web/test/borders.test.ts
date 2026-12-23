import type { Map as MapLibreMap } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { addBorders, borderLayers, borderPlace, limitLayers, SEA_MIN_ZOOM } from '../src/map/borders.ts'
import { MAP_STYLE_KEYS, SATELLITE_STYLE } from '../src/map/mapStyle.ts'

/** The few MapLibre calls `addBorders` makes, over a plain list of layers. */
function fakeMap(sources: string[], layers: Array<{ id: string; type: string }>) {
  const hidden: string[] = []
  const listeners = new Set<() => void>()
  let zoom = 5
  const map = {
    getSource: (id: string) => (sources.includes(id) ? {} : undefined),
    getLayer: (id: string) => layers.find((l) => l.id === id),
    getStyle: () => ({ layers }),
    addSource: (id: string) => sources.push(id),
    getZoom: () => zoom,
    on: (_: string, f: () => void) => listeners.add(f),
    off: (_: string, f: () => void) => listeners.delete(f),
    setLayoutProperty: (id: string) => hidden.push(id),
    addLayer: (l: { id: string; type: string }, before?: string) => layers.splice(before ? layers.findIndex((x) => x.id === before) : layers.length, 0, l),
  }
  return { map: map as unknown as MapLibreMap, hidden, sources, ids: () => layers.map((l) => l.id), zoomTo: (z: number) => { zoom = z; for (const f of [...listeners]) f() } }
}
const OURS = ['border-land-casing', 'border-land', 'border-sea-casing', 'border-sea', 'border-sea-names']
const LIMITS = ['border-limit-casing', 'border-limit', 'border-limit-names']
const line = (id: string) => ({ id, type: 'line' })
const symbol = (id: string) => ({ id, type: 'symbol' })

describe('country borders', () => {
  it('every map draws them, on land from tiles it has, disputed ones included, and at sea', () => {
    for (const key of MAP_STYLE_KEYS) {
      const layers = borderLayers(key)
      expect(layers.map((l) => l.id)).toEqual(OURS)
      const [, land, , sea] = layers
      const limit = limitLayers(key)[1]!
      expect(land!.source).toBe(key === 'seamap' ? 'versatiles-shortbread' : 'openmaptiles')
      expect([sea!.source, limit.source]).toEqual(['sea-borders', 'territorial-limits'])
      expect(sea!.paint).toEqual(land!.paint) // one style on land and at sea
      expect(limit.paint).toEqual(land!.paint)
      expect(JSON.stringify(layers)).not.toContain('disputed')
    }
  })

  it("take the place of the style's own, which are hidden", () => {
    const m = fakeMap(['openmaptiles'], [line('road'), line('boundary_3'), line('boundary_2'), line('boundary_disputed'), symbol('city')])
    addBorders(m.map, 'nautical')
    expect(m.ids()).toEqual(['road', 'boundary_3', ...OURS, 'boundary_2', 'boundary_disputed', 'city'])
    expect(m.hidden).toEqual(['boundary_2', 'boundary_disputed'])
    addBorders(m.map, 'nautical') // once only
    expect(m.ids().filter((id) => id === 'border-land')).toHaveLength(1)
  })

  it("above the land on the sea chart, whose depths are labels below it, even if its border layers are renamed", () => {
    const m = fakeMap(['versatiles-shortbread'], [symbol('soundings'), { id: 'land_area', type: 'fill' }, symbol('label-city')])
    addBorders(m.map, 'seamap')
    expect(m.ids()).toEqual(['soundings', 'land_area', ...OURS, 'label-city'])
  })

  it('under the names on the satellite map', () => {
    expect(borderPlace(SATELLITE_STYLE.layers, [])).toBe('road-name')
  })

  it('the outer limits only once the map is zoomed in, their file not asked for before', () => {
    const m = fakeMap(['openmaptiles'], [symbol('city')])
    addBorders(m.map, 'nautical')
    m.zoomTo(SEA_MIN_ZOOM - 0.1)
    expect(m.sources).toEqual(['openmaptiles', 'sea-borders'])
    m.zoomTo(SEA_MIN_ZOOM)
    m.zoomTo(11)
    expect(m.sources).toEqual(['openmaptiles', 'sea-borders', 'territorial-limits'])
    expect(m.ids()).toEqual([...LIMITS, ...OURS, 'city'])
    expect(limitLayers('nautical').every((l) => l.minzoom === SEA_MIN_ZOOM)).toBe(true)
  })

  it('leave a style without the tiles alone', () => {
    const m = fakeMap([], [symbol('city')])
    addBorders(m.map, 'nautical')
    expect(m.ids()).toEqual(['city'])
  })
})
