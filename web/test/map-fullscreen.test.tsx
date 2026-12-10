// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('maplibre-gl', () => ({ Map: class {}, Marker: class {}, NavigationControl: class {}, ScaleControl: class {}, setWorkerUrl: () => {} }))
vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?url', () => ({ default: '' }))

const { FullscreenToggle } = await import('../src/map/BoatMap.tsx')

function Harness({ onResize }: { onResize: () => void }) {
  const [full, setFull] = useState(false)
  return <FullscreenToggle full={full} onChange={setFull} onResize={onResize} />
}

afterEach(() => document.documentElement.classList.remove('map-full'))

describe('FullscreenToggle', () => {
  it('turns full screen on and off, Escape leaves it, the map is resized', () => {
    const resize = vi.fn()
    render(<Harness onResize={resize} />)
    const button = screen.getByRole('button', { name: 'Full screen' })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: 'Leave full screen' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.documentElement.classList.contains('map-full')).toBe(true)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(screen.getByRole('button', { name: 'Full screen' })).toBeTruthy()
    expect(document.documentElement.classList.contains('map-full')).toBe(false)
    expect(resize).toHaveBeenCalledTimes(3)
  })
})
