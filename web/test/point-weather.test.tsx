import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WeatherNow } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { fromBoatText, PICK_DELAY_MS, PointPick } from '../src/map/PointWeather.tsx'

// jsdom has no WebGL: markers do nothing, a popup shows its content in the page
vi.mock(import('maplibre-gl'), async (importOriginal) => {
  const actual = await importOriginal()
  class Marker {
    setLngLat() {
      return this
    }
    addTo() {
      return this
    }
    remove() {}
  }
  class Popup {
    node?: HTMLElement
    setDOMContent(node: HTMLElement) {
      this.node = node
      return this
    }
    setLngLat() {
      return this
    }
    addTo() {
      if (this.node) document.body.append(this.node)
      return this
    }
    remove() {
      this.node?.remove()
    }
  }
  return { ...actual, Marker, Popup } as unknown as typeof actual
})

const rad = (deg: number) => (deg * Math.PI) / 180

const weather = (): WeatherNow => ({
  position: { latitude: 54.5, longitude: 10.9 },
  current: {
    observedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    temperature: 291.15,
    feelsLike: 290,
    pressure: 101_300,
    humidity: 0.7,
    windSpeed: 7.2,
    windDirection: rad(240),
    windGust: 11,
    clouds: 0.4,
    visibility: 10_000,
    rain1h: 0,
    snow1h: null,
    conditionId: 802,
    condition: 'Clouds',
    description: 'scattered clouds',
    icon: '03d',
    waves: { height: 0.8, direction: rad(250), period: 4, swellHeight: null, swellDirection: null, swellPeriod: null },
    seaTemperature: 288,
    waterCurrent: null,
    seaLevel: null,
  },
  sun: { rise: null, set: null },
  pressureTrend: { change: -100, basis: 'forecast' },
  tide: null,
  source: 'open-meteo',
  forecast: [
    {
      ts: new Date(Date.now() + 3_600_000).toISOString(),
      temperature: 291,
      windSpeed: 7,
      windDirection: rad(240),
      windGust: 11,
      pressure: 101_300,
      humidity: 0.7,
      clouds: 0.4,
      precipitation: 0.6,
      rain3h: 1.2,
      snow3h: null,
      conditionId: 500,
      condition: 'Rain',
      description: 'light rain',
      icon: '10d',
      waveHeight: 0.8, waveDirection: null, wavePeriod: null,
    },
  ],
  earlier: [],
  simulated: false,
})

/** A stand-in map: `click(lat, lon)` like MapLibre's click event. */
function fakeMap(width = 800) {
  const handlers = new Map<string, (e: unknown) => void>()
  const panned: number[] = []
  const map = {
    on: (type: string, h: (e: unknown) => void) => handlers.set(type, h),
    off: (type: string) => handlers.delete(type),
    getContainer: () => ({ clientWidth: width, clientHeight: 450 }),
    // every point lies near the bottom of the map
    project: () => ({ x: 100, y: 400 }),
    panBy: ([, y]: [number, number]) => panned.push(y),
  }
  const click = (lat: number, lng: number, target: Element = document.body, point = { x: 300, y: 200 }) =>
    handlers.get('click')?.({ originalEvent: { target }, point, lngLat: { wrap: () => ({ lat, lng }) } })
  return { map, click, panned, dblclick: () => handlers.get('dblclick')?.({}) }
}

let requests: URL[] = []
let bodies: unknown[] = []

function setup(answer: () => Response, width = 800, setHome = false, skip?: (x: number, y: number) => boolean) {
  requests = []
  bodies = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      requests.push(url)
      if (init?.body) bodies.push(JSON.parse(String(init.body)))
      if (url.pathname.endsWith('/home')) return json({})
      return answer()
    }),
  )
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  const fake = fakeMap(width)
  render(
    <QueryClientProvider client={client}>
      <PointPick map={fake.map as never} boatId="7" from={{ latitude: 54.42, longitude: 10.22 }} {...(setHome ? { setHome } : {})} {...(skip ? { skip } : {})} />
    </QueryClientProvider>,
  )
  return fake
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('weather at a picked point', () => {
  it('distance and bearing from the boat; nothing right at the boat', () => {
    // 1° of latitude north ≈ 60 nm
    expect(fromBoatText({ latitude: 54, longitude: 10 }, { latitude: 55, longitude: 10 })).toBe('60.0 nm · 000° from the boat')
    expect(fromBoatText({ latitude: 54, longitude: 10 }, { latitude: 54.0001, longitude: 10 })).toBeNull()
  })

  it('a click shows the weather there; "More" opens the whole card; × closes it', async () => {
    const user = userEvent.setup()
    const fake = setup(() => json(weather()))
    act(() => fake.click(54.5, 10.9))
    const popup = await screen.findByRole('region', { name: 'Weather at the picked point' })
    expect(within(popup).getByText(/from the boat/)).toBeTruthy()
    await within(popup).findByText('Scattered clouds', { exact: false })
    expect(popup.textContent).toContain('14.0 kn') // wind 7.2 m/s
    // under the wind, sharing its arrow; value and unit kept together (no-break space)
    expect(popup.textContent).toContain('gusts 21.4\u00a0kn')
    expect(popup.textContent).toContain('every 4\u00a0s') // the waves' period
    expect(popup.textContent).toContain('60 %') // chance of rain in the next 3 hours
    expect(popup.textContent).toContain('next 3 hours') // dry now
    expect(popup.querySelectorAll('.wind-arrow')).toHaveLength(2)
    // crew, or a home harbour already set (no `setHome`): nothing about the home harbour
    expect(within(popup).queryByRole('button', { name: /home harbour/ })).toBeNull()
    expect(popup.textContent).toContain('0.8 m') // waves
    expect(requests[0]!.pathname).toBe('/api/v1/boats/7/weather/at')
    expect(requests[0]!.searchParams.get('lat')).toBe('54.5')
    expect(requests[0]!.searchParams.get('lon')).toBe('10.9')

    expect(within(popup).getByRole('link', { name: 'Open in Navily' }).getAttribute('href')).toBe('https://www.navily.com/carte/place/54.500000/10.900000/16')
    await user.click(within(popup).getByRole('button', { name: 'Forecast' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/feels like /i)).toBeTruthy()
    // the source line names the point, not the boat
    expect(dialog.textContent).toContain('At this point,')
    expect(dialog.textContent).not.toContain('At the boat')
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(within(popup).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Weather at the picked point' })).toBeNull()
  })

  it('a narrow map (phone): a sheet at the bottom instead of a popup, the point moved above it', async () => {
    const fake = setup(() => json(weather()), 360)
    act(() => fake.click(54.5, 10.9))
    const sheet = await screen.findByRole('region', { name: 'Weather at the picked point' })
    expect(sheet.closest('.pick-sheet')).toBeTruthy()
    await waitFor(() => expect(fake.panned).toHaveLength(1)) // in an effect, just after the sheet appears
    expect(fake.panned[0]).toBeGreaterThan(0)
  })

  it('Escape closes the popup', async () => {
    const fake = setup(() => json(weather()))
    act(() => fake.click(54.5, 10.9))
    await screen.findByRole('region', { name: 'Weather at the picked point' })
    await userEvent.setup().keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Weather at the picked point' })).toBeNull()
  })

  it('clicks on a marker or the popup and double-clicks pick nothing', () => {
    vi.useFakeTimers()
    const fake = setup(() => json(weather()))
    const pin = document.createElement('div')
    pin.className = 'maplibregl-marker'
    document.body.append(pin)
    act(() => {
      fake.click(54.5, 10.9, pin)
      vi.advanceTimersByTime(PICK_DELAY_MS + 10)
    })
    act(() => {
      fake.click(54.5, 10.9)
      fake.click(54.5, 10.9)
      fake.dblclick()
      vi.advanceTimersByTime(PICK_DELAY_MS + 10)
    })
    expect(screen.queryByRole('region', { name: 'Weather at the picked point' })).toBeNull()
  })

  it('a tap the map takes itself (a route’s level line, 2026-12-18) picks nothing; elsewhere it does', () => {
    vi.useFakeTimers()
    const fake = setup(() => json(weather()), 800, false, (x) => x < 100)
    act(() => {
      fake.click(54.5, 10.9, document.body, { x: 50, y: 200 })
      vi.advanceTimersByTime(PICK_DELAY_MS + 10)
    })
    expect(screen.queryByRole('region', { name: 'Weather at the picked point' })).toBeNull()
    act(() => {
      fake.click(54.5, 10.9, document.body, { x: 300, y: 200 })
      vi.advanceTimersByTime(PICK_DELAY_MS + 10)
    })
    expect(screen.getByRole('region', { name: 'Weather at the picked point' })).toBeTruthy()
  })

  it('says so when the weather is not available or too many were asked', async () => {
    const fake = setup(() => json({ error: 'unavailable', message: 'Weather is not available' }, 503))
    act(() => fake.click(54.5, 10.9))
    await screen.findByText('Weather not available')
    cleanup()
    document.body.innerHTML = ''
    const again = setup(() => json({ error: 'rate_limited', message: 'Too many requests' }, 429))
    act(() => again.click(54.5, 10.9))
    await waitFor(() => expect(screen.getByText('Too many requests. Try again in a minute.')).toBeTruthy())
  })

  it('the owner without a home harbour: a button, confirmed, sends the point', async () => {
    const user = userEvent.setup()
    const fake = setup(() => json(weather()), 800, true)
    act(() => fake.click(54.5, 10.9))
    const popup = await screen.findByRole('region', { name: 'Weather at the picked point' })
    await user.click(within(popup).getByRole('button', { name: 'Set as home harbour' }))
    const dialog = await screen.findByRole('dialog', { name: 'Set the home harbour here?' })
    expect(dialog.textContent).not.toContain('replaces')
    await user.click(within(dialog).getByRole('button', { name: 'Set home harbour' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const put = requests.find((r) => r.pathname === '/api/v1/boats/7/home')!
    expect(put).toBeTruthy()
    expect(bodies.at(-1)).toEqual({ latitude: 54.5, longitude: 10.9 })
  })
})
