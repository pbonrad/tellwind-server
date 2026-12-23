// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePageScroll } from '../src/map/pageScroll.ts'

let change: (() => void) | undefined
function screenIs(phone: boolean) {
  const query = { matches: phone, addEventListener: (_: string, f: () => void) => (change = f), removeEventListener() {} }
  vi.spyOn(window, 'matchMedia').mockReturnValue(query as unknown as MediaQueryList)
  return query
}
function mapRef() {
  let on = false
  const map = { cooperativeGestures: { enable: () => (on = true), disable: () => (on = false) } } as unknown as MapLibreMap
  return { ref: { current: map }, on: () => on }
}

afterEach(() => vi.restoreAllMocks())

describe('usePageScroll', () => {
  it.each([
    ['phone', true, {}, true],
    ['phone, full screen', true, { full: true }, false],
    ['computer', false, {}, false],
    ['computer, map in the middle of a page', false, { inPage: true }, true],
    ['computer, that map in full screen', false, { inPage: true, full: true }, false],
  ])('%s', (_name, phone, options, expected) => {
    screenIs(phone)
    const map = mapRef()
    renderHook(() => usePageScroll(map.ref, options))
    expect(map.on()).toBe(expected)
  })

  it('follows a tablet being turned', () => {
    const query = screenIs(false)
    const map = mapRef()
    renderHook(() => usePageScroll(map.ref))
    act(() => {
      query.matches = true
      change!()
    })
    expect(map.on()).toBe(true)
  })
})
