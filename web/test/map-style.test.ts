import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { reloadMapStyle, setMapStyle, useMapStyle } from '../src/map/mapPreference.ts'
import { BASE_STYLES, showSeamarks } from '../src/map/mapStyle.ts'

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

  it('seamarks only on the nautical map; both maps light, from OpenFreeMap', () => {
    expect(showSeamarks('nautical')).toBe(true)
    expect(showSeamarks('standard')).toBe(false)
    expect(BASE_STYLES).toEqual({
      nautical: 'https://tiles.openfreemap.org/styles/positron',
      standard: 'https://tiles.openfreemap.org/styles/liberty',
    })
  })
})
