import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { CourseOnBoard } from '../src/planned/Course.tsx'

const target = { routeId: '5', reverse: false }
const following: NonNullable<Course['following']> = {
  source: 'signalk',
  routeId: '5',
  reverse: false,
  point: 4,
  pointTotal: 12,
  name: null,
  position: { latitude: 54.4, longitude: 10.2 },
  distance: 1852 * 1.8,
  timeToGo: 21 * 60,
  asOf: '2026-06-01T09:35:00Z',
}
const course = (over: Partial<Course> = {}): Course => ({ control: true, reachable: true, pilotInTrackMode: false, pilotModeUnknown: false, following: null, pending: null, problem: null, ...over })

const calls: Array<{ method: string; url: string; body: unknown }> = []
function show(c: Course | null, props: { compact?: boolean; to?: typeof target | null } = {}) {
  calls.length = 0
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(JSON.stringify({}), { status: 202, headers: { 'content-type': 'application/json' } })
  })
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <CourseOnBoard boatId="7" course={c} target={props.to === undefined ? target : props.to} compact={props.compact ?? false} />
    </QueryClientProvider>,
  )
}
const send = () => screen.queryByRole('button', { name: 'Send to instruments' })
const stop = () => screen.queryByRole('button', { name: 'Stop' })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the course on the instruments', () => {
  it('following the destination: the next waypoint, its distance and time, and Stop', async () => {
    show(course({ following }))
    expect(screen.getByRole('status').textContent).toBe('Active')
    expect(screen.getByText('Next waypoint 4 of 12 · 1.8 nm · 21 min')).toBeTruthy()
    expect(send()).toBeNull()
    await userEvent.click(stop()!)
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stop' }))
    expect(calls).toMatchObject([{ method: 'DELETE', url: '/api/v1/boats/7/course' }])
  })

  it('an old report: no numbers', () => {
    show(course({ following: { ...following, distance: null, timeToGo: null, position: null } }))
    expect(screen.getByText('Next waypoint 4 of 12')).toBeTruthy()
  })

  it('nothing active: sends the destination, after a dialog that says what happens with the pilot', async () => {
    show(course())
    await userEvent.click(send()!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/The pilot is not switched on/)).toBeTruthy()
    expect(within(dialog).getByText(/Not for navigation/)).toBeTruthy()
    expect(within(dialog).queryByText(/replaces/)).toBeNull()
    expect(calls).toEqual([])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send to instruments' }))
    expect(calls).toMatchObject([{ method: 'POST', url: '/api/v1/boats/7/course', body: { routeId: '5', reverse: false, replace: false } }])
  })

  it('another Signal K course, or the route the other way: says it will be replaced', async () => {
    show(course({ following: { ...following, reverse: true } }))
    expect(screen.getByRole('status').textContent).toBe('Other route')
    await userEvent.click(send()!)
    expect(screen.getByText('It replaces the course active now.')).toBeTruthy()
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send to instruments' }))
    expect(calls[0]!.body).toMatchObject({ replace: true })
  })

  it("the plotter's course: shown, never touched", () => {
    show(course({ following: { ...following, source: 'plotter', routeId: null, point: null, pointTotal: null } }))
    expect(screen.getByRole('status').textContent).toBe("Plotter's course")
    expect(screen.getByText(/^Next waypoint · 1.8 nm/)).toBeTruthy()
    expect(send()).toBeNull()
    expect(stop()).toBeNull()
  })

  it('the time of the numbers only when the boat no longer answers', () => {
    show(course({ following }))
    expect(screen.getByText(/^Next waypoint/)).toBeTruthy()
    expect(screen.queryByText(/^as of/)).toBeNull()
    cleanup()
    show(course({ following, reachable: false }))
    expect(screen.getByText(/^as of \d/)).toBeTruthy()
  })

  it('nothing known of the next waypoint: the badge only', () => {
    show(course({ following: { ...following, source: 'plotter', routeId: null, point: null, pointTotal: null, distance: null, timeToGo: null } }))
    expect(screen.queryByText(/Next waypoint|as of/)).toBeNull()
  })

  it('pilot in Track mode: neither start nor stop', () => {
    show(course({ pilotInTrackMode: true }))
    expect((send() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/put it in standby first/)).toBeTruthy()
    cleanup()
    show(course({ pilotInTrackMode: true, following }))
    expect((stop() as HTMLButtonElement).disabled).toBe(true)
  })

  it("the pilot's mode unknown: says so and what to do, no start; stopping stays possible", () => {
    show(course({ pilotModeUnknown: true, problem: 'pilot_mode_unknown' }))
    expect((send() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/mode unknown: switch the pilot on/)).toBeTruthy()
    expect(screen.queryByText(/^Not sent/)).toBeNull()
    cleanup()
    show(course({ pilotModeUnknown: true, following }))
    expect(screen.getByText(/mode unknown on the boat/)).toBeTruthy()
    expect((stop() as HTMLButtonElement).disabled).toBe(false)
  })

  it('control off, boat unreachable, no destination or no plugin that knows it: no button', () => {
    for (const c of [course({ control: false }), course({ reachable: false }), null]) {
      expect(show(c).container.textContent).toBe('')
      cleanup()
    }
    expect(show(course(), { to: null }).container.textContent).toBe('')
  })

  it('under way and refused: says so', () => {
    show(course({ pending: 'start' }))
    expect(screen.getByRole('status').textContent).toBe('Sending…')
    expect(send()).toBeNull()
    cleanup()
    show(course({ problem: 'expired' }))
    expect(screen.getByText('Not sent: the boat did not answer in time.')).toBeTruthy()
    expect(send()).toBeTruthy()
  })

  it('route page: the state without the waypoint', () => {
    show(course({ following }), { compact: true })
    expect(screen.queryByText(/Next waypoint/)).toBeNull()
    expect(stop()).toBeNull()
  })

  describe('after another destination was chosen', () => {
    const other = { ...following, routeId: '4', reverse: true }
    function notice(c: Course, to: typeof target | null = target) {
      vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
        const end = (name: string) => ({ place: { name, country: 'DE' }, position: { latitude: 54, longitude: 10 }, placeEdited: false, home: false })
        return new Response(JSON.stringify(String(url).includes('/routes/4') ? { id: '4', start: end('Marstal'), end: end('Kiel') } : {}), { status: 200, headers: { 'content-type': 'application/json' } })
      })
      calls.length = 0
      return render(
        <QueryClientProvider client={createQueryClient()}>
          <CourseOnBoard boatId="7" course={c} target={to} notice />
        </QueryClientProvider>,
      )
    }

    it('says where the instruments still lead, and sends the new one', async () => {
      notice(course({ following: other }))
      expect(await screen.findByText('The instruments still lead to Marstal.')).toBeTruthy()
      expect(screen.queryByText(/Next waypoint/)).toBeNull()
      expect(stop()).toBeNull()
      await userEvent.click(send()!)
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send to instruments' }))
      expect(calls.find((c) => c.method !== 'GET')?.body).toMatchObject({ routeId: '5', reverse: false, replace: true })
    })

    it('nothing once they follow it, without a course, and for a course of their own', () => {
      for (const f of [following, null, { ...other, routeId: null }, { ...other, source: 'plotter' as const }]) {
        const { container, unmount } = notice(course({ following: f }))
        expect(container.textContent).toBe('')
        unmount()
      }
      expect(notice(course({ following: other }), null).container.textContent).toBe('')
    })

    it('the section on the tab leaves the sending to it, and can still stop', () => {
      render(
        <QueryClientProvider client={createQueryClient()}>
          <CourseOnBoard boatId="7" course={course({ following: other })} target={target} noticed />
        </QueryClientProvider>,
      )
      expect(send()).toBeNull()
      expect(stop()).toBeTruthy()
    })
  })
})
