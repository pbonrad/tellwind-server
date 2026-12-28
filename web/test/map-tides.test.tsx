import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TidesToggle } from '../src/map/BoatMap.tsx'
import { useClosing } from '../src/map/MapPanel.tsx'
import { reloadMapTides } from '../src/map/mapPreference.ts'

afterEach(cleanup)

describe('Tides and currents button', () => {
  beforeEach(() => {
    localStorage.clear()
    reloadMapTides()
  })

  it('on until switched off; one press each way; remembered', async () => {
    render(<TidesToggle />)
    const toggle = screen.getByRole('button', { name: 'Tides and currents' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(localStorage.getItem('tellwind.mapTides')).toBe('off')
    reloadMapTides()
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
  })

  it('an open panel counts as closed once its symbols are taken off the map', () => {
    const map = { on: () => {}, off: () => {} } as unknown as MapLibreMap
    const onOpen = vi.fn()
    const Panel = () => {
      useClosing(map, true, () => {}, null, onOpen)
      return null
    }
    const { unmount } = render(<Panel />)
    expect(onOpen).toHaveBeenLastCalledWith(true)
    unmount()
    expect(onOpen).toHaveBeenLastCalledWith(false)
  })
})
