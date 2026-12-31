import { QueryClient } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchForUpdates } from '../src/app/update.ts'
import { UpdateBanner } from '../src/components/UpdateBanner.tsx'

const page = (js: string, css = 'a') => `<!doctype html><head><script type="module" crossorigin src="/assets/index-${js}.js"></script><link rel="stylesheet" crossorigin href="/assets/index-${css}.css"></head><div id="root"></div>`

let served: string
let failures: number
let stop: () => void
const reload = vi.fn()
const client = new QueryClient()

/** The page is hidden and shown again. */
async function comeBack() {
  for (const state of ['hidden', 'visible']) {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state as DocumentVisibilityState)
    document.dispatchEvent(new Event('visibilitychange'))
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  reload.mockClear()
  served = page('old')
  failures = 0
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (failures-- > 0) throw new TypeError('Failed to fetch')
    return new Response(served)
  }))
  document.head.innerHTML = '<script type="module" src="/assets/index-old.js"></script><link rel="stylesheet" href="/assets/index-a.css">'
  document.head.querySelector('script')!.type = 'text/plain'
  stop = watchForUpdates(client, reload)
  render(<UpdateBanner />)
})
afterEach(() => {
  act(() => stop())
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a page left open over an update', () => {
  it('stays with the same version, reloads for a new one (also when only the styles changed)', async () => {
    await comeBack()
    expect(reload).not.toHaveBeenCalled()
    served = page('old', 'b')
    await comeBack()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads only once for the same version, and again for the next', async () => {
    served = page('new')
    await comeBack()
    await comeBack()
    expect(reload).toHaveBeenCalledTimes(1)
    served = page('newer')
    await comeBack()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it("ignores a page that is not Tellwind's", async () => {
    served = '<html><body>Bad gateway</body></html>'
    await comeBack()
    expect(reload).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('asks once more when the first request after waking up fails', async () => {
    served = page('new')
    failures = 1
    await comeBack()
    expect(reload).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a dialog', '<dialog open></dialog>'],
    ['a key shown once', '<input class="settings-token" readonly>'],
    ['a marked edit', '<div data-unsaved="true"></div>'],
  ])('offers it instead over %s, and reloads the next time without', async (_, html) => {
    const el = document.body.appendChild(document.createElement('div'))
    el.innerHTML = html
    served = page('new')
    await comeBack()
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('New version of Tellwind')
    el.remove()
    await comeBack()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('offers it instead after typing, not after moving a slider', async () => {
    const el = document.body.appendChild(document.createElement('div'))
    el.innerHTML = '<input type="range"><input type="text">'
    const [range, text] = [...el.querySelectorAll('input')]
    text!.dispatchEvent(new Event('input', { bubbles: true }))
    served = page('new')
    await comeBack()
    expect(reload).not.toHaveBeenCalled()
    text!.remove()
    range!.dispatchEvent(new Event('input', { bubbles: true }))
    await comeBack()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('offers it instead while a page asks before closing (a drawn route)', async () => {
    const ask = (e: Event) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    served = page('new')
    await comeBack()
    window.removeEventListener('beforeunload', ask)
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  })
})
