import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Task, ThreadData } from '../src/routing/suggester.ts'

const FROM: [number, number] = [7.893, 54.174]
const TO: [number, number] = [8.425, 55.465]
const SPOT: [number, number] = [8.135, 54.883]
/** Near enough for one search at first. */
const NEAR: [number, number] = [8.1, 54.6]
const tasks: Task[] = []
const now = { spots: [SPOT], bend: [] as [number, number][], locks: [] as object[], prohibited: false, forced: false, whole: true }

/** Threads that answer at once; the search of the whole passage only with `whole`. */
vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    constructor(_: URL, { workerData: { task, job } }: { workerData: ThreadData }) {
      super()
      tasks.push(task)
      const whole = task.kind === 'search' && task.depths
      if (whole && !now.whole) return
      const line = task.kind === 'search' ? [task.from, task.to] : []
      const route = { kind: 'recommended', line, length: 1000, clearOfRocks: 100, prohibited: now.prohibited, forced: now.forced, passed: { locks: now.locks, bridges: [], closedLocks: [] } }
      const found =
        task.kind === 'plan' ? { spots: now.spots, line: [job.from, ...now.bend, ...now.spots, job.to] } : task.kind === 'depths' ? 'depths' : { found: { status: 'ok', routes: [route], moved: [0, 0] }, samples: whole ? ['whole'] : [] }
      setTimeout(() => this.emit('message', { found }), 1)
    }
    terminate() {}
  },
}))
const { Suggester } = await import('../src/routing/suggester.ts')

/** What was worked out, in order: `whole`, `plan`, `part` … */
const ask = async (to = TO) => {
  const suggester = new Suggester({ databaseUrl: '', seascapeUrl: '', seamapUrl: null, wholeMs: 20 })
  try {
    for (;;) {
      const found = await suggester.ask({ from: FROM, to, draft: 1.8, airHeight: 17, beam: 3.8, speed: 2.5 }, 1000)
      if (found === 'busy') throw new Error('busy')
      if (!('pending' in found)) return found
    }
  } finally {
    suggester.close()
  }
}
const did = () => tasks.map((t) => (t.kind === 'search' ? (t.depths ? 'whole' : 'part') : t.kind))
beforeEach(() => {
  tasks.length = 0
  Object.assign(now, { spots: [SPOT], bend: [], locks: [], prohibited: false, forced: false, whole: true })
})

it('a large area is worked out in parts from the start (Helgoland to Esbjerg; owner, 2027-01-01)', async () => {
  const found = await ask()
  expect(found).toMatchObject({ status: 'ok', routes: [{ samples: 'depths' }] })
  expect([found.routes[0]!.line[0], found.routes[0]!.line.at(-1)]).toEqual([FROM, TO])
  expect(did().slice(0, 3)).toEqual(['plan', 'part', 'part'])
  expect(did()).not.toContain('whole')
})

it('as a whole where there is nowhere to split it, or the way is far from straight', async () => {
  now.spots = []
  expect(await ask()).toMatchObject({ routes: [{ samples: 'whole' }] })
  expect(did()).toEqual(['plan', 'whole'])
  tasks.length = 0
  Object.assign(now, { spots: [SPOT], bend: [[7, 54.5]] })
  expect(await ask()).toMatchObject({ routes: [{ samples: 'whole' }] })
  expect(did()).toEqual(['plan', 'whole'])
})

it('with a lock on the way as a whole; the parts stay the answer when that takes too long', async () => {
  now.locks = [{ name: 'Lock', at: SPOT }]
  expect(await ask()).toMatchObject({ routes: [{ samples: 'whole' }] })
  expect(did().at(-1)).toBe('whole')
  now.whole = false
  expect(await ask()).toMatchObject({ routes: [{ samples: 'depths' }] })
})

it('from a harbour in a prohibited area in parts; as a whole where it leads through one for want of another way', async () => {
  now.prohibited = true
  expect(await ask()).toMatchObject({ routes: [{ samples: 'depths' }] })
  now.forced = true
  expect(await ask()).toMatchObject({ routes: [{ samples: 'whole' }] })
})

it('a small one as a whole; in parts only when that takes too long, and where it can be split', async () => {
  expect(await ask(NEAR)).toMatchObject({ routes: [{ samples: 'whole' }] })
  expect(did()).toEqual(['whole'])
  now.whole = false
  now.spots = [[8, 54.4]]
  expect(await ask(NEAR)).toMatchObject({ routes: [{ samples: 'depths' }] })
  now.spots = []
  await expect(ask(NEAR)).rejects.toThrow('took too long')
})
