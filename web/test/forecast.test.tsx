import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ForecastStep } from '../src/api/schema.gen.ts'
import { Forecast } from '../src/dashboard/Forecast.tsx'

const step = (ts: string, over: Partial<ForecastStep> = {}): ForecastStep => ({
  ts,
  temperature: 288.15,
  windSpeed: 5,
  windDirection: Math.PI, // from the south
  windGust: 8,
  pressure: 101_300,
  humidity: 0.7,
  clouds: 0.4,
  precipitation: 0,
  rain3h: null,
  snow3h: null,
  conditionId: 802,
  condition: 'Clouds',
  description: 'scattered clouds',
  icon: '03d',
  waveHeight: null,
  ...over,
})

/** OpenWeatherMap's steps: every 3 hours UTC from `first`, `count` of them. */
const steps = (first: string, count: number, over: (i: number) => Partial<ForecastStep> = () => ({})) =>
  Array.from({ length: count }, (_, i) => step(new Date(Date.parse(first) + i * 3 * 3_600_000).toISOString(), over(i)))

describe('Forecast', () => {
  const now = new Date('2026-06-10T10:20:00Z')

  it('the next 24 hours step by step, then whole days; past steps and a short last day left out', () => {
    // 09:00 (past) … 5 days on, ending at 06:00 on the last day (3 steps only)
    render(<Forecast steps={steps('2026-06-10T09:00:00Z', 39)} now={now} timeZone="UTC" />)
    const hours = screen.getByRole('list', { name: 'Next 24 hours' })
    const items = within(hours).getAllByRole('listitem')
    expect(items).toHaveLength(8) // 12:00 … 09:00 next day
    expect(items[0]).toHaveTextContent('12:00')
    expect(items[0]).toHaveTextContent('15 °C')
    expect(items[0]).toHaveTextContent('9.7 kn from 180°')
    expect(items[0]).toHaveTextContent('gusts 15.6 kn') // under the wind, as the warnings speak of gusts (sailor review S5)
    expect(items[0]).toHaveTextContent('0 %') // every step, so the waves below line up

    const days = within(screen.getByRole('table', { name: 'Next days' })).getAllByRole('row').slice(1)
    // 11th to 14th; today is left out (its hours are above), the 15th has 3 steps only
    expect(days.map((r) => within(r).getByRole('rowheader').textContent)).toEqual(['Thu 11 Jun', 'Fri 12 Jun', 'Sat 13 Jun', 'Sun 14 Jun'])
  })

  it('a day: lowest to highest temperature, strongest wind with gusts, chance of rain', () => {
    const temps = [280.15, 282.15, 286.15, 290.15, 291.15, 289.15, 285.15, 283.15]
    render(
      <Forecast
        steps={steps('2026-06-11T00:00:00Z', 8, (i) => ({ temperature: temps[i]!, windSpeed: i === 4 ? 10 : 5, windGust: i === 4 ? 15 : 8, precipitation: i === 6 ? 0.45 : 0.1 }))}
        now={now}
        timeZone="UTC"
      />,
    )
    const row = within(screen.getByRole('table', { name: 'Next days' })).getAllByRole('row')[1]!
    const range = row.querySelector('.forecast-range')!
    expect([...range.children].map((c) => c.textContent)).toEqual(['max 18 °C', 'min 7 °C']) // highest above lowest
    expect(row).toHaveTextContent('19.4 kn')
    expect(row).toHaveTextContent('gusts 29.2 kn')
    expect(row).toHaveTextContent('45 %')
  })

  it('a day: the chance of rain and the highest waves share one column', () => {
    render(<Forecast steps={steps('2026-06-11T00:00:00Z', 8, (i) => ({ precipitation: 0.45, waveHeight: i === 3 ? 1.2 : 0.5 }))} now={now} timeZone="UTC" />)
    const row = within(screen.getByRole('table', { name: 'Next days' })).getAllByRole('row')[1]!
    const cell = row.querySelector('.forecast-rain-waves')!
    expect(cell).toHaveTextContent('45 %')
    expect(cell).toHaveTextContent('Waves 1.2 m')
    expect(row.querySelectorAll('td')).toHaveLength(4)
  })

  it('nothing ahead: nothing shown', () => {
    const { container } = render(<Forecast steps={steps('2026-06-09T00:00:00Z', 4)} now={now} timeZone="UTC" />)
    expect(container).toBeEmptyDOMElement()
  })
})
