import { focusManager, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../src/app/session.ts'
import { useWeatherNow } from '../src/dashboard/mooring.ts'

const MINUTE = 60_000

describe('the weather after the page was hidden', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })))
  })
  afterEach(() => {
    cleanup()
    focusManager.setFocused(undefined)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const away = async (ms: number) => {
    await act(async () => focusManager.setFocused(false))
    await act(async () => vi.advanceTimersByTimeAsync(ms))
    const before = vi.mocked(fetch).mock.calls.length
    await act(async () => {
      focusManager.setFocused(true)
      await vi.advanceTimersByTimeAsync(100)
    })
    return vi.mocked(fetch).mock.calls.length - before
  }

  it('is fetched at once when it is old, not after a short look elsewhere', async () => {
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useWeatherNow({ boatId: '7' }, { latitude: 54.5, longitude: 10.2 }), { wrapper })
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await away(5 * MINUTE)).toBe(0)
    expect(await away(4 * 60 * MINUTE + 7 * MINUTE)).toBe(1)
  })

  it('stays while the boat sails on, until the new answer; not for another boat or another point', async () => {
    let n = 0
    vi.mocked(fetch).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 1000))
      return new Response(JSON.stringify({ n: ++n }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const at = (latitude: number) => ({ latitude, longitude: 10.2 })
    const { result, rerender } = renderHook(({ boat, lat, point }: { boat: string; lat: number; point?: boolean }) => useWeatherNow(point ? { boatId: boat, at: at(lat) } : { boatId: boat }, at(lat)), { wrapper, initialProps: { boat: '7', lat: 54.5 } as { boat: string; lat: number; point?: boolean } })
    const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
    await wait(1100)
    expect(result.current.data).toEqual({ n: 1 })
    rerender({ boat: '7', lat: 54.6 })
    expect([result.current.isPending, result.current.data]).toEqual([false, { n: 1 }])
    await wait(1100)
    expect(result.current.data).toEqual({ n: 2 })
    rerender({ boat: '8', lat: 54.6 })
    expect(result.current.isPending).toBe(true)
    await wait(1100)
    rerender({ boat: '8', lat: 54.7, point: true })
    expect(result.current.isPending).toBe(true)
    await wait(1100)
    rerender({ boat: '8', lat: 54.8, point: true })
    expect(result.current.isPending).toBe(true)
  })

  it('stays without internet, however long; an answer that says no ends it', async () => {
    let answer: () => Response = () => new Response('{"n":1}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    vi.mocked(fetch).mockImplementation(async () => answer())
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result, rerender } = renderHook(({ lat }) => useWeatherNow({ boatId: '7' }, { latitude: lat, longitude: 10.2 }), { wrapper, initialProps: { lat: 54.5 } })
    const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
    await wait(100)
    answer = () => { throw new TypeError('Failed to fetch') }
    rerender({ lat: 54.6 })
    await wait(3 * 60 * MINUTE)
    expect([result.current.isError, result.current.data]).toEqual([true, { n: 1 }])
    answer = () => new Response('{"error":"not_found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    rerender({ lat: 54.7 })
    await wait(5000)
    expect(result.current.data).toBeUndefined()
  })
})
