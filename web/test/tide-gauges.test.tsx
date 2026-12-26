import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TideCurve, TideGauge } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { GaugePanel } from '../src/map/TideGauges.tsx'
import { axisTicks, daysLater, heightAt, midnight, nextTurn, placeSymbols } from '../src/map/tideCurve.ts'

const HOUR = 3_600_000
const gauge: TideGauge = { id: 'ticon/here', name: 'Harlingen', position: { latitude: 53.175, longitude: 5.41 }, level: 0.5, trend: 'rising' }
/** From 1 m at midnight up to 3 m at 06:00, down again, and so on. */
const curveFrom = (from: number, wind = true): TideCurve => {
  const start = from - 600_000
  const at = (t: number) => 2 - Math.cos((2 * Math.PI * (t - from)) / (12 * HOUR))
  return {
    id: gauge.id,
    name: gauge.name,
    position: gauge.position,
    start: new Date(start).toISOString(),
    stepSeconds: 600,
    heights: Array.from({ length: 147 }, (_, i) => at(start + i * 600_000)),
    turns: Array.from({ length: 6 }, (_, i) => ({ kind: i % 2 ? ('low' as const) : ('high' as const), ts: new Date(from + (6 + 6 * i) * HOUR).toISOString(), height: i % 2 ? 1 : 3 })),
    wind,
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('a tide gauge’s curve', () => {
  const from = midnight(Date.now())
  const curve = curveFrom(from)

  it('reads heights between the values, none outside; the next turn', () => {
    expect(heightAt(curve, from)).toBeCloseTo(1, 3)
    expect(heightAt(curve, from + 3 * HOUR + 300_000)).toBeCloseTo(2.04, 2)
    expect(heightAt(curve, from - HOUR)).toBeNull()
    expect(heightAt(curve, from + 30 * HOUR)).toBeNull()
    expect(nextTurn(curve, from + 7 * HOUR)).toMatchObject({ kind: 'low' })
  })

  it('lines from 0, or below a level under the lowest tide', () => {
    expect(axisTicks(0.6, 3.4)).toEqual([0, 1, 2, 3, 4])
    expect(axisTicks(-0.3, 1.4)).toEqual([-0.5, 0, 0.5, 1, 1.5])
    expect(axisTicks(1, 12.8)).toEqual([0, 5, 10, 15])
  })

  it('symbols beside a pin, not over each other', () => {
    const at = placeSymbols(
      [
        { id: 'a', x: 100, y: 100 },
        { id: 'b', x: 110, y: 105 },
        { id: 'pin', x: 300, y: 296 },
      ],
      [{ x: 302, y: 300 }],
    )
    expect(at.get('a')).toEqual([0, 0])
    expect(at.get('b')).toBeNull()
    expect(at.get('pin')).toEqual([-28, -10])
    // the one whose panel is open is never left out
    expect(placeSymbols([{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 110, y: 105 }], [], 'b').get('b')).toEqual([0, 0])
  })

  it('symbols keep off the wind badges', () => {
    const g = [{ id: 'g', x: 362, y: 867 }]
    // Kornwerderzand: the badge under the route's end pin lies on the gauge: beside the pin instead
    const badge = { x0: 284, y0: 850, x1: 428, y1: 885 }
    expect(placeSymbols(g, [{ x: 356, y: 840 }], null, [badge]).get('g')).toEqual([-36, -41])
    // no pin near: a little aside, clear of the badge
    expect(placeSymbols(g, [], null, [badge]).get('g')).toEqual([0, -36])
    // at a pin with the badge on its left: on its right
    expect(placeSymbols([{ id: 'g', x: 356, y: 840 }], [{ x: 356, y: 840 }], null, [{ x0: 200, y0: 805, x1: 340, y1: 845 }]).get('g')).toEqual([30, -14])
    // no room: left out, but never the one whose panel is open
    const all = { x0: 200, y0: 700, x1: 500, y1: 1000 }
    expect(placeSymbols(g, [], null, [all]).get('g')).toBeNull()
    expect(placeSymbols(g, [], 'g', [all]).get('g')).toEqual([0, 0])
  })
})

describe('the gauge panel', () => {
  const noon = midnight(Date.now()) + 9 * HOUR
  const show = (over: { isNow?: boolean; status?: number; wind?: boolean } = {}) => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost')
      asked.push(url.searchParams.get('from')!)
      if (over.status) return new Response(JSON.stringify({ error: 'unavailable', message: '' }), { status: over.status, headers: { 'content-type': 'application/json' } })
      return Response.json(curveFrom(Date.parse(url.searchParams.get('from')!), over.wind))
    })
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <GaugePanel boatId="1" gauge={gauge} at={noon} isNow={over.isNow ?? false} onClose={onClose} />
      </QueryClientProvider>,
    )
    return { asked, onClose }
  }

  it('the height at the moment, which way, the next turn; another day at the same time', async () => {
    const { asked } = show()
    const panel = screen.getByRole('region', { name: 'Tide at Harlingen' })
    await waitFor(() => expect(panel).toHaveTextContent('2.0 m falling, low water'))
    expect(panel).toHaveTextContent('By the tide and wind forecast, not for navigation.')
    await userEvent.click(screen.getByRole('button', { name: 'The next day' }))
    await waitFor(() => expect(asked).toHaveLength(2))
    expect(Date.parse(asked[1]!)).toBe(midnight(noon, 1))
    await waitFor(() => expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', String((daysLater(noon, 1) - midnight(noon, 1)) / 60_000)))
  })

  it('the arrow keys read the curve', async () => {
    show({ isNow: true })
    const slider = await screen.findByRole('slider', { name: 'Time of day' })
    expect(screen.getByText('Tide gauge · now')).toBeInTheDocument()
    fireEvent.keyDown(slider, { key: 'Home' })
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('1.0 m, rising, high water'))
    fireEvent.keyDown(slider, { key: 'PageUp' })
    expect(slider).toHaveAttribute('aria-valuenow', '60')
    expect(screen.queryByText('Tide gauge · now')).toBeNull()
  })

  it('says when it is the tide alone, and when there is none', async () => {
    show({ wind: false })
    await screen.findByText(/By the tide alone, without the wind/)
    cleanup()
    show({ status: 503 })
    await screen.findByText('The tide is not available.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})
