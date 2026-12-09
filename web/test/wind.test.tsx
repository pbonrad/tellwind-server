import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WindField } from '../src/api/schema.gen.ts'
import { StyleMenu } from '../src/map/BoatMap.tsx'
import { currentHour, reloadWindOverlay, sampleWind, windBucket } from '../src/map/windField.ts'

/** 2 × 2 points 0.1° apart; hour 0: u = 0, 10, 0, 10 (west to east), v = 2 everywhere; hour 1: no data. */
const field: WindField = {
  lat0: 54,
  lon0: 10,
  step: 0.1,
  nx: 2,
  ny: 2,
  times: ['2026-06-21T10:00:00Z', '2026-06-21T11:00:00Z'],
  u: [
    [0, 10, 0, 10],
    [null, null, null, null],
  ],
  v: [
    [2, 2, 2, 2],
    [null, null, null, null],
  ],
}

describe('wind field', () => {
  it('interpolates between the grid points; nothing outside or without data', () => {
    expect(sampleWind(field, 0, 54.05, 10.05)).toEqual({ u: expect.closeTo(5, 9), v: expect.closeTo(2, 9) })
    expect(sampleWind(field, 0, 54, 10)).toEqual({ u: 0, v: 2 })
    expect(sampleWind(field, 0, 54.1, 10.1)).toEqual({ u: expect.closeTo(10, 9), v: expect.closeTo(2, 9) })
    expect(sampleWind(field, 0, 53.9, 10.05)).toBeNull()
    expect(sampleWind(field, 1, 54.05, 10.05)).toBeNull()
    expect(sampleWind(field, 5, 54.05, 10.05)).toBeNull()
  })

  it('Beaufort buckets and the hour now', () => {
    expect([0, 3.3, 3.4, 9, 12, 25].map(windBucket)).toEqual([0, 0, 1, 2, 3, 4])
    expect(currentHour(field.times, Date.parse('2026-06-21T10:40:00Z'))).toBe(0)
    expect(currentHour(field.times, Date.parse('2026-06-21T11:05:00Z'))).toBe(1)
    expect(currentHour(field.times, Date.parse('2026-06-21T09:00:00Z'))).toBe(0)
  })
})

describe('Map menu', () => {
  beforeEach(() => {
    localStorage.clear()
    reloadWindOverlay()
  })

  it('"Wind" on the dashboard only; the choice is remembered', async () => {
    const { unmount } = render(<StyleMenu style="nautical" />)
    await userEvent.click(screen.getByRole('button', { name: /Map style/ }))
    expect(screen.queryByRole('button', { name: /^Wind/ })).toBeNull()
    unmount()

    render(<StyleMenu style="nautical" wind />)
    await userEvent.click(screen.getByRole('button', { name: /Map style/ }))
    const toggle = screen.getByRole('button', { name: /^Wind/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('tellwind.windOverlay')).toBe('on')
  })
})
