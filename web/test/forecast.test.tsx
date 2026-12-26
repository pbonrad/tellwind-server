import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForecastStep, WeatherNow } from '../src/api/schema.gen.ts'
import { Forecast } from '../src/dashboard/Forecast.tsx'
import { forecastDays } from '../src/dashboard/forecastDays.ts'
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
  waveDirection: null,
  wavePeriod: null,
  ...over,
})

/** OpenWeatherMap's steps: every 3 hours UTC from `first`, `count` of them. */
const steps = (first: string, count: number, over: (i: number) => Partial<ForecastStep> = () => ({})) =>
  Array.from({ length: count }, (_, i) => step(new Date(Date.parse(first) + i * 3 * 3_600_000).toISOString(), over(i)))

describe('Forecast', () => {
  const now = new Date('2026-06-10T10:20:00Z')

  const current = {
    temperature: 287.15, windSpeed: 4, windDirection: 0, windGust: 6, pressure: 101_300, humidity: 0.7, clouds: 0.4,
    conditionId: 802, condition: 'Clouds', description: 'scattered clouds', icon: '03d', waves: null,
  } as WeatherNow['current']
  const hours = () => within(screen.getByRole('list', { name: 'Next 24 hours' })).getAllByRole('button')
  const days = () => within(screen.getByRole('list', { name: 'Next days' })).getAllByRole('button')
  const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  beforeEach(() => localStorage.clear())

  it('Temperature first: now, the next 24 hours, today and whole days; past hours and a short last day left out', () => {
    // 09:00 (past) … 5 days on, ending at 06:00 on the last day (3 steps only)
    render(<Forecast steps={steps('2026-06-10T09:00:00Z', 39)} current={current} now={now} timeZone="UTC" />)
    expect(screen.getByRole('button', { name: 'Temperature' })).toHaveAttribute('aria-pressed', 'true')
    expect(hours()).toHaveLength(9) // now, 12:00 … 09:00 next day
    expect(hours()[0]).toHaveTextContent('Now 14°')
    expect(hours()[1]).toHaveTextContent('12:00 15°')
    expect(days().map((r) => r.querySelector('.forecast-day')!.textContent!.trim())).toEqual(['Today', 'Thu 11 Jun', 'Fri 12 Jun', 'Sat 13 Jun', 'Sun 14 Jun'])
    expect(days()[0]).toHaveTextContent('lowest 14°highest 15°') // the weather now counts
  })

  it('Temperature: one scale for the week; a chance of rain only from 20 %', () => {
    // the 11th from 0 to 10 °C, the 12th from 10 to 20 °C
    const at = (i: number) => 273.15 + (i < 8 ? (i === 4 ? 10 : 0) : i === 12 ? 20 : 10)
    render(<Forecast steps={steps('2026-06-11T00:00:00Z', 16, (i) => ({ temperature: at(i), precipitation: i === 12 ? 0.45 : 0.1 }))} now={now} timeZone="UTC" />)
    const bars = days().map((d) => d.querySelector<HTMLElement>('.forecast-bar > span')!.style)
    expect(bars.map((b) => [b.left, b.right])).toEqual([['0%', '50%'], ['50%', '0%']])
    expect(days()[0]).not.toHaveTextContent('%')
    expect(days()[1]).toHaveTextContent('45 %')
  })

  it('Wind: direction, speed and gusts; a day from lightest to strongest', () => {
    render(<Forecast steps={steps('2026-06-11T00:00:00Z', 8, (i) => (i === 4 ? { windSpeed: 10, windGust: 15, windDirection: Math.PI / 2 } : {}))} now={now} timeZone="UTC" />)
    choose('Wind')
    expect(hours()[0]).toHaveTextContent('from 180° 10 kngusts 16 kn')
    expect(days()[0]).toHaveTextContent('from 090° 10–19 kngusts 29 kn') // the strongest wind's direction
  })

  it('Rain: each tile named by the start of its 3 hours; the evening counts for its own day', () => {
    // 3 mm with the step at midnight = rain between 21:00 and 24:00 on the 10th
    render(<Forecast steps={steps('2026-06-10T12:00:00Z', 16, (i) => ({ rain3h: i === 4 ? 3 : 0, precipitation: i === 4 ? 0.8 : 0 }))} current={current} now={now} timeZone="UTC" />)
    choose('Rain')
    expect(hours()[0]).toHaveTextContent('Now 0 mm')
    expect(hours()[4]).toHaveTextContent('21:00 3.0 mmChance of rain: 80 %')
    expect(days()[0]).toHaveTextContent('Rain 3.0 mmChance of rain: 80 %')
    expect(days()[1]).toHaveTextContent('Rain 0 mmChance of rain: 0 %')
  })

  it('Waves only at sea; a stored choice falls back to Temperature inland', () => {
    const { unmount } = render(<Forecast steps={steps('2026-06-11T00:00:00Z', 8, (i) => ({ waveHeight: i === 3 ? 1.2 : 0.5, waveDirection: 0, wavePeriod: 4 }))} now={now} timeZone="UTC" />)
    choose('Waves')
    expect(days()[0]).toHaveTextContent('from 000° 0.5–1.2 mevery 4 s')
    unmount()
    render(<Forecast steps={steps('2026-06-11T00:00:00Z', 8)} now={now} timeZone="UTC" />)
    expect(screen.queryByRole('button', { name: 'Waves' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Temperature' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('the topic is remembered; the same whole tiles are marked in each topic', () => {
    const s = steps('2026-06-10T12:00:00Z', 16)
    const { unmount } = render(<Forecast steps={s} current={current} now={now} timeZone="UTC" marked={[{ from: '2026-06-10T15:00:00Z', to: '2026-06-11T00:00:00Z' }, { from: '2026-06-11T04:00:00Z', to: '2026-06-11T05:00:00Z' }]} />)
    for (const topic of ['Temperature', 'Rain', 'Wind']) {
      choose(topic)
      const warned = hours().filter((h) => h.classList.contains('forecast-warned')).map((h) => h.querySelector('.forecast-time')!.textContent!.slice(0, 5))
      // to midnight: its tile starts after the warning. 04:00 to 05:00 lies in the tile from 03:00
      expect(warned).toEqual(['15:00', '18:00', '21:00', '03:00'])
    }
    unmount()
    render(<Forecast steps={s} now={now} timeZone="UTC" />)
    expect(screen.getByRole('button', { name: 'Wind' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('a tile shows the gusts, the rain and the thunderstorm of its own 3 hours', () => {
    // the step at 18:00 sums up 15:00 to 18:00
    const s = steps('2026-06-10T12:00:00Z', 16, (i) => (i === 2 ? { windGust: 15, temperature: 290.15, conditionId: 211, description: 'thunderstorm', precipitation: 0.9 } : {}))
    render(<Forecast steps={s} current={current} now={now} timeZone="UTC" />)
    expect(hours()[2]).toHaveTextContent('15:00 Chance of rain: 90 %15°')
    expect(within(hours()[2]!).getByLabelText('thunderstorm')).toBeInTheDocument()
    expect(within(hours()[3]!).queryByLabelText('thunderstorm')).toBeNull()
    expect(hours()[3]).toHaveTextContent('18:00 17°')
    choose('Wind')
    expect(hours()[2]).toHaveTextContent('gusts 29 kn')
    expect(hours()[3]).toHaveTextContent('gusts 16 kn')
  })

  it('nothing ahead: nothing shown', () => {
    const { container } = render(<Forecast steps={steps('2026-06-09T00:00:00Z', 4)} now={now} timeZone="UTC" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('an hour or a day shows the charts in the list\'s place, at its time and with the topic on top', () => {
    const view = steps('2026-06-10T12:00:00Z', 16, (i) => ({ temperature: 288.15 + i, waveHeight: 0.5, precipitation: 0.1 }))
    render(<Forecast steps={view} now={now} timeZone="UTC" marked={[{ from: '2026-06-10T16:00:00Z', to: '2026-06-10T18:00:00Z' }]} />)
    const titles = () => screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])
    const back = () => screen.getByRole('button', { name: 'Forecast' })
    const hour = hours()[2]!
    fireEvent.click(hour)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Next days' })).toBeNull()
    expect(back()).toHaveFocus()
    expect(titles()).toEqual(['Temperature', 'Wind', 'Waves', 'Chance of rain'])
    expect(screen.getAllByRole('figure')[0]).toHaveTextContent('Temperature17 °C') // the third step
    expect(screen.getAllByTestId('chart')[0]).toHaveAttribute('data-marked', '1') // the warning
    expect(screen.getAllByTestId('chart')[0]).toHaveAttribute('data-lines', '2') // midnights UTC: the 11th and the 12th
    expect(screen.queryByRole('group', { name: 'Show in the forecast' })).toBeNull() // all topics are there
    fireEvent.click(back())
    expect(screen.queryByTestId('chart')).toBeNull()
    expect(hour).toHaveFocus() // where one was

    fireEvent.click(days()[1]!)
    expect(screen.getByRole('region', { name: 'Forecast' })).toHaveTextContent('Temperature19 °C') // the 11th, 00:00
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('chart')).toBeNull()

    choose('Rain')
    fireEvent.click(days()[0]!)
    expect(titles()[0]).toBe('Chance of rain')
  })

  it('no waves inland: no waves chart', () => {
    render(<Forecast steps={steps('2026-06-10T12:00:00Z', 16)} now={now} timeZone="UTC" />)
    fireEvent.click(hours()[0]!)
    expect(screen.getAllByTestId('chart').map((c) => c.getAttribute('aria-label')!.split(':')[0])).toEqual(['Temperature', 'Wind', 'Chance of rain'])
  })

  it("today's row is the whole day, its past too; yesterday counts nowhere", () => {
    // from 18:00 the evening before to 09:00, strongest at 03:00, now 10:20
    const earlier = steps('2026-06-09T18:00:00Z', 6, (i) =>
      i < 2 ? { temperature: 263.15, windSpeed: 30, rain3h: 9 } : i === 3 ? { temperature: 280.15, windSpeed: 12, windGust: 18, rain3h: 2, precipitation: 0.9 } : { rain3h: 0 })
    const { container } = render(<Forecast steps={steps('2026-06-10T12:00:00Z', 16, () => ({ rain3h: 0, precipitation: 0.3 }))} earlier={earlier} current={current} now={now} timeZone="UTC" />)
    expect(hours()).toHaveLength(9) // the hours still start now
    expect(days()[0]).toHaveTextContent('Chance of rain: 30 %') // not the night's
    expect(days()[0]).toHaveTextContent('lowest 7°highest 15°')
    choose('Rain')
    expect(days()[0]).toHaveTextContent('Rain 2.0 mmChance of rain: 30 %')
    expect(container.querySelectorAll('.forecast-cell-past')).toHaveLength(3)
    choose('Wind')
    expect(days()[0]).toHaveTextContent('8–23 kngusts 35 kn')
    expect(container.querySelectorAll('.forecast-past')).toHaveLength(1)
  })

  it('the parts of a day follow the local clock', () => {
    // 12:00 UTC = 14:00 in Berlin: rain between 11:00 and 14:00, mostly in the fifth part's neighbour (12–15)
    const [day] = forecastDays([step('2026-06-10T12:00:00Z', { rain3h: 2 })], null, now, 'Europe/Berlin')
    expect(day!.rain.map((r) => r.amount)).toEqual([null, null, null, null, 2, null, null, null])
    expect(day!.rain.findIndex((r) => r.now)).toBe(4) // 12:20 in Berlin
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
  it('warnings marked at their hours, as far as the charts reach', () => {
    const s = steps('2026-06-10T12:00:00Z', 4) // to 21:00
    const at = (h: number) => Date.UTC(2026, 5, 10, h) / 1000
    const period = (from: number, to: number) => ({ from: new Date(at(from) * 1000).toISOString(), to: new Date(at(to) * 1000).toISOString() })
    expect(forecastDecoration(s, [period(9, 11), period(11, 13), period(16, 18), period(20, 23)]).marked).toEqual([[at(12), at(13)], [at(16), at(18)], [at(20), at(21)]])
  })
})
