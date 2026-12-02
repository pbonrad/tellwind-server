import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentPreference, initTheme, setThemePreference } from '../src/app/theme.ts'
import { ThemeToggle } from '../src/components/ThemeToggle.tsx'

/** A device setting the tests can change, like switching the phone to dark mode at sunset. */
function fakeDevice(dark: boolean) {
  const listeners = new Set<() => void>()
  const media = {
    get matches() {
      return dark
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }
  vi.stubGlobal('matchMedia', () => media)
  return {
    set(value: boolean) {
      dark = value
      for (const l of listeners) l()
    },
  }
}

let stop: () => void = () => {}
beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})
afterEach(() => {
  stop()
  vi.unstubAllGlobals()
})

const theme = () => document.documentElement.dataset.theme

describe('theme', () => {
  it('follows the device until a choice is made', () => {
    const device = fakeDevice(true)
    stop = initTheme()
    expect(theme()).toBe('dark')
    expect(currentPreference()).toBe('system')
    act(() => device.set(false))
    expect(theme()).toBe('light')
  })

  it('the switch picks the other scheme, remembers it and ignores the device from then on', async () => {
    const device = fakeDevice(false)
    stop = initTheme()
    render(<ThemeToggle />)
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }))
    expect(theme()).toBe('dark')
    expect(localStorage.getItem('tellwind.theme')).toBe('dark')
    expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeInTheDocument()

    act(() => device.set(false)) // the device changing no longer matters
    expect(theme()).toBe('dark')

    stop()
    stop = initTheme() // next visit
    expect(theme()).toBe('dark')
  })

  it('back to the device setting', () => {
    fakeDevice(true)
    stop = initTheme()
    setThemePreference('light')
    expect(theme()).toBe('light')
    setThemePreference('system')
    expect(theme()).toBe('dark')
    expect(localStorage.getItem('tellwind.theme')).toBeNull()
  })

  it('sets the browser toolbar colour to match', () => {
    fakeDevice(false)
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.media = '(prefers-color-scheme: light)'
    document.head.append(meta)
    stop = initTheme()
    setThemePreference('dark')
    expect(meta.content).toBe('#152230')
    expect(meta.hasAttribute('media')).toBe(false)
    meta.remove()
  })
})
