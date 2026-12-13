import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ForecastStep } from '../src/api/schema.gen.ts'
import { Forecast } from '../src/dashboard/Forecast.tsx'
import { forecastChartData, forecastDecoration, temperatureRange } from '../src/dashboard/ForecastCharts.tsx'

vi.mock('../src/charts/TimeChart.tsx', () => ({
  smallStep: () => 0.5,
  TimeChart: (p: { label: string; decorate?: { marked?: unknown[]; lines?: number[] } }) => (
    <div data-testid="chart" aria-label={p.label} data-marked={p.decorate?.marked?.length ?? 0} data-lines={p.decorate?.lines?.length ?? 0} />
  ),
}))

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

  it('List / Chart: the charts instead of the list, the choice remembered', () => {
    const view = steps('2026-06-10T12:00:00Z', 16, (i) => ({ waveHeight: 0.5 + i * 0.1, precipitation: i === 3 ? 0.6 : 0.1, rain3h: i === 3 ? 1.2 : 0 }))
    const { unmount } = render(<Forecast steps={view} now={now} timeZone="UTC" marked={[view[2]!.ts]} />)
    const switcher = screen.getByRole('group', { name: 'Show the forecast as' })
    expect(within(switcher).getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(switcher).getByRole('button', { name: 'Chart' }))
    expect(screen.queryByRole('list', { name: 'Next 24 hours' })).toBeNull()
    expect(screen.queryByRole('table', { name: 'Next days' })).toBeNull()
    const charts = screen.getAllByTestId('chart')
    expect(charts.map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Wind', 'Waves', 'Temperature', 'Chance of rain'])
    expect(charts[0]).toHaveAttribute('aria-label', 'Wind: 10 to 10 kn')
    expect(charts[0]).toHaveAttribute('data-marked', '1') // the warning's peak
    expect(charts[0]).toHaveAttribute('data-lines', '2') // midnights UTC: the 11th and the 12th
    // legends: the first step until the pointer is on a chart
    expect(screen.getAllByRole('figure')[2]).toHaveTextContent('Temperature15 °C')
    unmount()
    render(<Forecast steps={view} now={now} timeZone="UTC" />)
    expect(screen.getByRole('button', { name: 'Chart' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('no waves inland: no waves chart', () => {
    render(<Forecast steps={steps('2026-06-10T12:00:00Z', 16)} now={now} timeZone="UTC" />)
    fireEvent.click(screen.getByRole('button', { name: 'Chart' }))
    expect(screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Wind', 'Temperature', 'Chance of rain'])
  })
})

describe('forecast charts', () => {
  it('columns in display units: wind in kn, rain chance in %, rain and snow summed', () => {
    const d = forecastChartData([step('2026-06-10T12:00:00Z', { precipitation: 0.4, rain3h: 1, snow3h: 0.5, temperature: 273.15 }), step('2026-06-10T15:00:00Z', { windGust: null })])
    expect(d.x).toEqual([Date.parse('2026-06-10T12:00:00Z') / 1000, Date.parse('2026-06-10T15:00:00Z') / 1000])
    expect(d.y.wind![0]).toBeCloseTo(9.72, 1)
    expect(d.y.gusts![1]).toBeNull()
    expect(d.y.rain![0]).toBeCloseTo(40)
    expect(d.y.rainAmount).toEqual([1.5, null])
    expect(d.y.temperature![0]).toBeCloseTo(0)
  })

  it('temperature axis: whole steps around the data, below 0 too', () => {
    expect(temperatureRange(-3.2, 4.1)).toEqual([-5, 10])
    expect(temperatureRange(-1, 3)).toEqual([-2, 4])
    expect(temperatureRange(12, 24)).toEqual([10, 25])
    expect(temperatureRange(null, null)).toEqual([0, 10])
  })

  it('midnight lines in the given time zone', () => {
    const s = steps('2026-06-10T18:00:00Z', 4) // 20:00, 23:00, 02:00, 05:00 in Berlin (UTC+2)
    expect(forecastDecoration(s, [], 'Europe/Berlin').lines).toEqual([Date.parse('2026-06-10T22:00:00Z') / 1000])
  })
})
