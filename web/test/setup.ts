import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { setFormatLocale } from '../src/format/units.ts'

// jsdom has no matchMedia (uPlot and the theme ask for it): a light device that never changes.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList
}

// Numbers and dates in a fixed locale, so tests don't depend on the machine.
setFormatLocale('en-GB')

afterEach(() => {
  cleanup()
  localStorage.clear()
})
