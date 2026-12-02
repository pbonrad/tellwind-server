import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { reloadMapStyle, setMapStyle, useMapStyle } from '../src/map/mapPreference.ts'
import { BASE_STYLES, mapTone, showSeamarks } from '../src/map/mapStyle.ts'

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

  it('seamarks only on the nautical map; a light and a dark variant of each, all from OpenFreeMap', () => {
    expect(showSeamarks('nautical')).toBe(true)
    expect(showSeamarks('standard')).toBe(false)
    for (const style of Object.values(BASE_STYLES)) {
      expect(style.light).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\//)
      expect(style.dark).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\//)
    }
  })

  it('the standard map is always light, also in dark mode; track colours follow the map, not the theme', () => {
    expect(BASE_STYLES.standard.dark).toBe(BASE_STYLES.standard.light)
    expect(BASE_STYLES.nautical.dark).not.toBe(BASE_STYLES.nautical.light)
    expect(mapTone('standard', 'dark')).toBe('light')
    expect(mapTone('nautical', 'dark')).toBe('dark')
    expect(mapTone('nautical', 'light')).toBe('light')
  })
})
