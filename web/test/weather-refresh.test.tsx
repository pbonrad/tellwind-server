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
})
