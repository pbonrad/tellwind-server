import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The service worker's text for a push message, as shown on this device. */
async function shown(data: Record<string, unknown>): Promise<string> {
  const handlers: Record<string, (event: unknown) => void> = {}
  let body = ''
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => (handlers[type] = fn),
    registration: { showNotification: async (_title: string, o: { body: string }) => void (body = o.body) },
  }
  new Function('self', readFileSync('public/sw.js', 'utf8'))(self)
  let done: Promise<unknown> | undefined
  handlers.push!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => (done = p) })
  await done
  return body
}

const time = (at: Date) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at)

beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 5, 1, 12, 0) }))
afterEach(() => void vi.useRealTimers())

it('writes the moments of a message in the device\'s own time, with the day when it is another one', async () => {
  const soon = new Date(2026, 5, 1, 17, 0)
  const night = new Date(2026, 5, 2, 2, 0)
  const far = new Date(2026, 5, 9, 14, 0)
  const clock = `First {${soon.toISOString()}}, then {${night.toISOString()}}, {${far.toISOString()}}.`
  expect(await shown({ title: 'a', body: 'old', clock })).toBe(`First ${time(soon)}, then Tue ${time(night)}, Tue 9 Jun ${time(far)}.`)
})

it('shows a message without moments as it is', async () => {
  expect(await shown({ title: 'a', body: 'Notifications {for} this boat.' })).toBe('Notifications {for} this boat.')
})
