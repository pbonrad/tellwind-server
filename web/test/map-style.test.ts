import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { reloadMapStyle, setMapStyle, useMapStyle } from '../src/map/mapPreference.ts'
import { MAP_HOSTS, MAP_STYLE_KEYS, MAP_STYLES, SATELLITE_STYLE, SATELLITE_WATER } from '../src/map/mapStyle.ts'

afterEach(() => {
  localStorage.clear()
  reloadMapStyle()
})

describe('map style', () => {
  it("each map's own default until the user picks one; then the choice everywhere, remembered", () => {
    const app = renderHook(() => useMapStyle('nautical'))
    const share = renderHook(() => useMapStyle('standard'))
    expect(app.result.current).toBe('nautical')
    expect(share.result.current).toBe('standard')

    act(() => setMapStyle('standard'))
    expect(app.result.current).toBe('standard')
    expect(localStorage.getItem('tellwind.mapStyle')).toBe('standard')

    act(() => {
      localStorage.setItem('tellwind.mapStyle', 'nautical')
      reloadMapStyle() // next visit
    })
    expect(share.result.current).toBe('nautical')
  })

  it('ignores unknown stored values', () => {
    localStorage.setItem('tellwind.mapStyle', 'terrain')
    reloadMapStyle()
    expect(renderHook(() => useMapStyle('nautical')).result.current).toBe('nautical')
  })

  it("OpenSeaMap's seamarks on the nautical and satellite maps; the sea chart has its own", () => {
    expect(MAP_STYLE_KEYS).toEqual(['nautical', 'standard', 'seamap', 'satellite'])
    expect(Object.fromEntries(MAP_STYLE_KEYS.map((k) => [k, [MAP_STYLES[k].style, MAP_STYLES[k].seamarks]]))).toEqual({
      nautical: ['https://tiles.openfreemap.org/styles/bright', true],
      standard: ['https://tiles.openfreemap.org/styles/liberty', false],
      seamap: ['https://tiles.openwaters.io/seamap/style.json', false],
      satellite: [SATELLITE_STYLE, true],
    })
  })

  it('the satellite map: Esri pictures under the names, every host it loads from allowed', () => {
    const sources = Object.values(SATELLITE_STYLE.sources)
    expect(SATELLITE_STYLE.layers[0]).toMatchObject({ type: 'raster', source: 'satellite' })
    // the water only for the current arrows, not seen
    expect(SATELLITE_STYLE.layers.slice(1).every((l) => l.type === 'symbol' || (l.id === SATELLITE_WATER && l.type === 'fill' && l.paint?.['fill-opacity'] === 0))).toBe(true)
    const urls = [SATELLITE_STYLE.glyphs, ...sources.flatMap((s) => ('tiles' in s && s.tiles) || ('url' in s && s.url ? [s.url] : []))]
    for (const url of urls) expect(MAP_HOSTS.some((h) => url?.startsWith(`${h}/`))).toBe(true)
    expect(JSON.stringify(sources)).toContain('Powered by Esri')
  })

  it('a stored sea chart choice is kept', () => {
    localStorage.setItem('tellwind.mapStyle', 'seamap')
    reloadMapStyle()
    expect(renderHook(() => useMapStyle('nautical')).result.current).toBe('seamap')
  })
})
