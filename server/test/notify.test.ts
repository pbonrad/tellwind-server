import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { diffAlerts, type AlertSnapshot, type AlertState, type Dispatcher, type NotifyEvent } from '../src/notify/events.ts'
import { messageFor } from '../src/notify/messages.ts'
import { setDestination } from '../src/planned/destination.ts'
import { saveRoutes, updateRoute } from '../src/planned/routes.ts'
import { createShare } from '../src/shares/shares.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { createTrip } from '../src/trips/trips.ts'
import { KNOT } from '../src/tracks/params.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { rec } from './helpers/voyage.ts'

const snap = (over: Partial<AlertSnapshot> = {}): AlertSnapshot => ({
  online: true,
  lastSeenAt: new Date('2026-06-01T10:00:00Z'),
  moving: false,
  underWay: false,
  batteries: {},
  ...over,
})
const state = (over: Partial<AlertState> = {}): AlertState => ({ online: true, moving: false, batteryLow: [], ...over })
const kinds = (r: { events: NotifyEvent[] }) => r.events.map((e) => e.kind)

describe('diffAlerts (pure)', () => {
  it('the first look only records the state', () => {
    expect(diffAlerts(undefined, snap({ online: false, moving: true, batteries: { house: 0.1 } }))).toEqual({
      state: { online: false, moving: true, batteryLow: [] },
      events: [],
    })
    expect(diffAlerts(undefined, snap({ batteries: { house: 0.1, starter: 0.9 } })).state.batteryLow).toEqual(['house'])
  })

  it('offline, then online only after offline was sent', () => {
    const off = diffAlerts(state(), snap({ online: false }))
    expect(kinds(off)).toEqual(['offline'])
    const silent = diffAlerts(state(), snap({ online: false, batteries: { house: 0.7 }, voltages: { house: 12.8, a: 12.6 } })).events[0]
    expect(silent).toMatchObject({
      moored: true,
      batteries: [{ id: 'house', stateOfCharge: 0.7, voltage: 12.8 }, { id: 'a', stateOfCharge: null, voltage: 12.6 }],
    })
    expect(diffAlerts(state({ moving: true }), snap({ online: false, moving: true })).events[0]).toMatchObject({ moored: false })
    expect(off.state.online).toBe(false)
    expect(kinds(diffAlerts(off.state, snap({ online: false })))).toEqual([])
    expect(kinds(diffAlerts(off.state, snap()))).toEqual(['online'])
    expect(kinds(diffAlerts(state(), snap()))).toEqual([])
  })

  it('departed waits for a track under way; arrived when still again, also offline', () => {
    const waiting = diffAlerts(state(), snap({ moving: true }))
    expect(kinds(waiting)).toEqual([])
    expect(waiting.state.moving).toBe(false)
    const off = diffAlerts(waiting.state, snap({ moving: true, underWay: true }))
    expect(off.events).toEqual([{ kind: 'departed', place: null }])
    expect(kinds(diffAlerts(off.state, snap({ moving: true, underWay: true })))).toEqual([])
    const there = diffAlerts(off.state, snap({ moving: false }))
    expect(there.events).toEqual([{ kind: 'arrived', place: null }])
    expect(kinds(diffAlerts(off.state, snap({ online: false, moving: false })))).toEqual(['offline', 'arrived'])
    // silent under way: no arrival
    expect(kinds(diffAlerts(off.state, snap({ online: false, moving: true, underWay: false })))).toEqual(['offline'])
  })

  it('a low battery once, again only after it was charged above 35 %', () => {
    const low = diffAlerts(state(), snap({ batteries: { house: 0.25, starter: 0.9 } }))
    expect(low.events).toEqual([{ kind: 'batteryLow', battery: 'house', stateOfCharge: 0.25 }])
    expect(kinds(diffAlerts(low.state, snap({ batteries: { house: 0.2 } })))).toEqual([])
    const halfway = diffAlerts(low.state, snap({ batteries: { house: 0.32 } }))
    expect(halfway.state.batteryLow).toEqual(['house'])
    const charged = diffAlerts(halfway.state, snap({ batteries: { house: 0.8 } }))
    expect(charged.state.batteryLow).toEqual([])
    expect(kinds(diffAlerts(charged.state, snap({ batteries: { house: 0.29 } })))).toEqual(['batteryLow'])
    // offline: old values, nothing changes
    expect(diffAlerts(state({ online: false }), snap({ online: false, batteries: { house: 0.1 } })).state.batteryLow).toEqual([])
  })

  it('batteryLow without a state of charge: by voltage, 24 V systems doubled (sailor review S14)', () => {
    // the starter reports volts only; the house's state of charge wins over its voltage
    const low = diffAlerts(state(), snap({ batteries: { house: 0.8 }, voltages: { house: 11.5, starter: 11.7 } }))
    expect(low.events).toEqual([{ kind: 'batteryLow', battery: 'starter', stateOfCharge: null, voltage: 11.7 }])
    expect(low.state.batteryLow).toEqual(['starter'])
    expect(kinds(diffAlerts(low.state, snap({ voltages: { starter: 12.1 } })))).toEqual([]) // not charged enough yet
    const charged = diffAlerts(low.state, snap({ voltages: { starter: 12.6 } }))
    expect(charged.state.batteryLow).toEqual([])
    expect(kinds(diffAlerts(state(), snap({ voltages: { house: 24.8 } })))).toEqual([]) // 24 V, fine
    expect(kinds(diffAlerts(state(), snap({ voltages: { house: 23.5 } })))).toEqual(['batteryLow']) // 11.75 V per 12
  })
})

describe('notification step (worker)', () => {
  const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000n1'
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }
  const MIN = 60_000
  const M = 1 / 111_320
  let pool: Pool
  let boatId: string
  let keyId: string
  let sent: Array<{ boat: string; event: NotifyEvent }>
  const capture: Dispatcher = {
    async send(boat, event) {
      sent.push({ boat: boat.name, event })
    },
    async wants() {
      return true
    },
  }
  const failing: Dispatcher = {
    async send() {
      throw new Error('down')
    },
    async wants() {
      return true
    },
  }

  beforeAll(async () => {
    pool = await testPool()
  })
  afterAll(async () => {
    await pool.end()
  })
  beforeEach(async () => {
    await resetData(pool)
    boatId = (await upsertBoat(pool, BOAT)).id
    await pool.query(`UPDATE boats SET name = 'Blue Haven' WHERE id = $1`, [boatId])
    keyId = (await createKey(pool, BOAT)).key.id
    sent = []
  })

  const recent = (minutesAgo: number, metresNorth: number, knots: number, extra: Record<string, unknown> = {}) => {
    const ts = new Date(Date.now() - minutesAgo * MIN)
    ts.setUTCSeconds(0, 0)
    return rec(ts.toISOString(), {
      'navigation.position': { latitude: KIEL.lat + metresNorth * M, longitude: KIEL.lon },
      'navigation.speedOverGround': knots * KNOT,
      ...extra,
    })
  }
  const run = async (records: ReturnType<typeof recent>[], now = new Date()) => {
    if (records.length) await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
    await new BackgroundWorker({ pool, log: quiet, dispatchers: [failing, capture] }).runOnce(now)
    const out = sent.map((s) => s.event.kind)
    sent = []
    return out
  }

  it('moored → departed → arrived → offline → online with a low battery; a failing dispatcher stops nothing', async () => {
    expect(await run([recent(70, 0, 0), recent(65, 0, 0)])).toEqual([])
    // an hour north at 5 kn
    expect(await run(Array.from({ length: 12 }, (_, i) => recent(60 - i * 5, i * 772, 5)))).toEqual(['departed'])
    expect(await run([])).toEqual([])
    expect(await run([recent(2, 8500, 0), recent(1, 8500, 0)])).toEqual(['arrived'])
    expect(await run([], new Date(Date.now() + 20 * MIN))).toEqual(['offline'])
    // the house by its state of charge; the starter reports volts only (sailor review S14)
    const batteries = { 'electrical.batteries.house.capacity.stateOfCharge': 0.2, 'electrical.batteries.house.voltage': 12.2, 'electrical.batteries.starter.voltage': 11.6 }
    expect(await run([recent(0, 8500, 0, batteries)])).toEqual(['online', 'batteryLow', 'batteryLow'])
    const { rows } = await pool.query('SELECT online, moving, battery_low FROM boat_alerts WHERE boat_id = $1', [boatId])
    expect(rows[0]).toEqual({ online: true, moving: false, battery_low: ['house', 'starter'] })
  })

  it('"arrived" knows what was sailed, "online" how long the boat was silent', async () => {
    await run([recent(70, 0, 0), recent(65, 0, 0)])
    await run(Array.from({ length: 12 }, (_, i) => recent(60 - i * 5, i * 772, 5)))
    const step = async (records: ReturnType<typeof recent>[], now = new Date()) => {
      if (records.length) await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
      await new BackgroundWorker({ pool, log: quiet, dispatchers: [capture] }).runOnce(now)
      return sent.splice(0).map((s) => s.event)
    }
    const [arrived] = await step([recent(2, 8500, 0), recent(1, 8500, 0)])
    if (arrived?.kind !== 'arrived') throw new Error('not arrived')
    expect(arrived.sailed!.distance / 1852).toBeCloseTo(4.6, 0)
    expect(arrived.sailed!.ms / MIN).toBeGreaterThan(50)
    // when it got there, not when it was noticed
    expect((Date.now() - arrived.at!.getTime()) / MIN).toBeGreaterThan(0.9)
    expect((Date.now() - arrived.at!.getTime()) / MIN).toBeLessThan(10)
    const since = async () => (await pool.query('SELECT offline_since FROM boat_alerts WHERE boat_id = $1', [boatId])).rows[0].offline_since as Date | null
    expect(await step([], new Date(Date.now() + 20 * MIN))).toMatchObject([{ kind: 'offline', moored: true }])
    const from = await since()
    expect(from).toBeInstanceOf(Date)
    await step([], new Date(Date.now() + 40 * MIN))
    expect(await since()).toEqual(from) // still the same outage
    expect(await step([recent(0, 8500, 0)])).toMatchObject([{ kind: 'online', moored: true, offlineSince: from, at: expect.any(Date) }])
    expect(await since()).toBeNull()
  })

  describe('destination on departure (0.15)', () => {
    const north = (metres: number): [number, number] => [KIEL.lon, KIEL.lat + metres * M]
    const withRoute = async () => {
      const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [north(0), north(9000), north(18_000)] }])
      await updateRoute(pool, boatId, saved!.route.id, { endPlace: { name: 'Laboe', country: 'DE' } })
      return saved!.route.id
    }
    const liveTrip = async () => {
      const tripId = await createTrip(pool, boatId, { title: 'Now', start: new Date(Date.now() - 3 * 3600_000).toISOString(), end: new Date(Date.now() + 3600_000).toISOString() })
      await createShare(pool, boatId, { tripId }, null)
    }
    /** Moored in Kiel, then an hour north at 5 kn: the events of the departure. */
    const capturing = async (moored?: () => Promise<void>) => {
      expect(await run([recent(70, 0, 0), recent(65, 0, 0)])).toEqual([])
      await moored?.()
      const records = Array.from({ length: 12 }, (_, i) => recent(60 - i * 5, i * 772, 5))
      await storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date().toISOString(), records })
      await new BackgroundWorker({ pool, log: quiet, dispatchers: [capture] }).runOnce(new Date())
      return sent.map((s) => s.event)
    }

    it('a reminder to owner and crew when visitors follow a live link and the boat has routes', async () => {
      await withRoute()
      await liveTrip()
      expect((await capturing()).map((e) => e.kind)).toEqual(['departed', 'noDestination'])
    })
    it('no reminder without a live link; "departed" names the destination', async () => {
      const routeId = await withRoute()
      const events = await capturing(() => setDestination(pool, boatId, routeId, false))
      expect(events).toMatchObject([{ kind: 'departed', place: null, destination: { name: 'Laboe', country: 'DE' }, since: expect.any(Date), ahead: { arrive: expect.any(Date) } }])
      // 18 km of route, 8.5 km sailed at 5 kn
      expect(messageFor('Blue Haven', events[0]!, undefined).body).toBe('To Laboe, 5.1 nm to go.')
      expect(messageFor('Blue Haven', events[0]!, undefined, new Date(), true).body).toBe('To Laboe, 5.1 nm, there in about 1 hour.')
    })
    it('no reminder for a boat without routes', async () => {
      await liveTrip()
      expect((await capturing()).map((e) => e.kind)).toEqual(['departed'])
    })
  })

  it('into another country under way: once, then quiet for half an hour; the first look only records it (0.23)', async () => {
    // moored in Kiel: Germany recorded, nothing sent
    expect(await run([recent(70, 0, 0), recent(65, 0, 0)])).toEqual([])
    const country = async () => (await pool.query('SELECT country FROM boat_alerts WHERE boat_id = $1', [boatId])).rows[0].country
    expect(await country()).toBe('DE')
    // as if it had come from Denmark: under way in German waters is a crossing
    await pool.query(`UPDATE boat_alerts SET country = 'DK' WHERE boat_id = $1`, [boatId])
    expect(await run(Array.from({ length: 12 }, (_, i) => recent(60 - i * 5, i * 772, 5)))).toEqual(['departed', 'borderCrossed'])
    expect(await country()).toBe('DE')
    // flipping back and forth on a border river: quiet for a while
    await pool.query(`UPDATE boat_alerts SET country = 'DK' WHERE boat_id = $1`, [boatId])
    expect(await run([recent(0, 9300, 5)])).toEqual([])
    expect(await country()).toBe('DE')
    expect(messageFor('Blue Haven', { kind: 'borderCrossed', from: 'NL', to: 'DE' }, undefined)).toMatchObject({
      title: 'Blue Haven is in Germany 🇩🇪',
      body: 'Coming from the Netherlands.',
    })
  })

  it('a boat that never uploaded live is not looked at', async () => {
    await run([])
    expect((await pool.query('SELECT count(*)::int AS n FROM boat_alerts')).rows[0].n).toBe(0)
  })
})
