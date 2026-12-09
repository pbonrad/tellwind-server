import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { reloadMapStyle, setMapStyle, useMapStyle } from '../src/map/mapPreference.ts'
import { MAP_STYLE_KEYS, MAP_STYLES } from '../src/map/mapStyle.ts'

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
    localStorage.setItem('tellwind.mapStyle', 'satellite')
    reloadMapStyle()
    expect(renderHook(() => useMapStyle('nautical')).result.current).toBe('nautical')
  })

  it("OpenSeaMap's seamarks only on the nautical map; the sea chart has its own", () => {
    expect(MAP_STYLE_KEYS).toEqual(['nautical', 'standard', 'seamap'])
    expect(Object.fromEntries(MAP_STYLE_KEYS.map((k) => [k, [MAP_STYLES[k].url, MAP_STYLES[k].seamarks]]))).toEqual({
      nautical: ['https://tiles.openfreemap.org/styles/positron', true],
      standard: ['https://tiles.openfreemap.org/styles/liberty', false],
      seamap: ['https://tiles.openwaters.io/seamap/style.json', false],
    })
  })

  it('a stored sea chart choice is kept', () => {
    localStorage.setItem('tellwind.mapStyle', 'seamap')
    reloadMapStyle()
    expect(renderHook(() => useMapStyle('nautical')).result.current).toBe('seamap')
  })
})
