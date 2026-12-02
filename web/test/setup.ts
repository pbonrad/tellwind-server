import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { setFormatLocale } from '../src/format/units.ts'

// Numbers and dates in a fixed locale, so tests don't depend on the machine.
setFormatLocale('en-GB')

afterEach(() => {
  cleanup()
  localStorage.clear()
})
