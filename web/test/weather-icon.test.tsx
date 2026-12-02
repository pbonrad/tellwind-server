import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { WeatherIcon, weatherKind } from '../src/components/WeatherIcon.tsx'

describe('weather icons', () => {
  it('every OpenWeatherMap icon code, by day and by night', () => {
    const codes: Record<string, string> = {
      '01': 'clear',
      '02': 'few',
      '03': 'scattered',
      '04': 'broken',
      '09': 'shower',
      '10': 'rain',
      '11': 'thunder',
      '13': 'snow',
      '50': 'mist',
    }
    for (const [code, kind] of Object.entries(codes)) {
      expect(weatherKind(`${code}d`)).toEqual({ kind, night: false })
      expect(weatherKind(`${code}n`)).toEqual({ kind, night: true })
    }
  })

  it('without an icon code: from the condition id', () => {
    expect(weatherKind(null, 211)?.kind).toBe('thunder')
    expect(weatherKind(null, 301)?.kind).toBe('shower')
    expect(weatherKind(null, 501)?.kind).toBe('rain')
    expect(weatherKind(null, 511)?.kind).toBe('snow') // freezing rain
    expect(weatherKind(null, 521)?.kind).toBe('shower')
    expect(weatherKind(null, 601)?.kind).toBe('snow')
    expect(weatherKind(null, 741)?.kind).toBe('mist')
    expect(weatherKind(null, 800)?.kind).toBe('clear')
    expect(weatherKind(null, 804)?.kind).toBe('broken')
    expect(weatherKind('xx', null)).toBeNull()
    expect(weatherKind(null, 999)).toBeNull()
  })

  it('named image with a label, decoration without; nothing for unknown weather', () => {
    const { container, rerender } = render(<WeatherIcon icon="10n" label="light rain" />)
    const svg = container.querySelector('svg')!
    expect(svg).toHaveAttribute('role', 'img')
    expect(svg).toHaveAttribute('aria-label', 'light rain')
    expect(svg).toHaveClass('wi-rain', 'wi-night')
    rerender(<WeatherIcon icon="01d" />)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    rerender(<WeatherIcon icon={null} />)
    expect(container.querySelector('svg')).toBeNull()
  })
})
