import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoatWithStatus } from '../src/api/schema.gen.ts'
import { createQueryClient } from '../src/app/session.ts'
import { shipFeatures, ShipDetails } from '../src/map/Ships.tsx'
import { onBoardAddress, parseAddress } from '../src/onboard/address.ts'
import { openLink, type OnBoard } from '../src/onboard/link.ts'
import { OnBoardCard } from '../src/onboard/OnBoardCard.tsx'
import { isLive, newStream, ownLatest, receive, shipsOf, type Ship } from '../src/onboard/signalk.ts'
import { NO_DETAILS } from './boat.ts'

const KN = 1852 / 3600
const ID = 'urn:mrn:signalk:uuid:7'
const T = Date.parse('2027-06-01T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const delta = (context: string, ts: number, values: Record<string, unknown>) => ({ context, updates: [{ timestamp: iso(ts), values: Object.entries(values).map(([path, value]) => ({ path, value })) }] })
const POSITION = { latitude: 54.4, longitude: 10.2 }
const ferry = 'vessels.urn:mrn:imo:mmsi:200000001'

/** A boat whose clock is an hour behind this device's. */
const BOAT = T - 3_600_000
function sailing() {
  const s = newStream()
  receive(s, { self: `vessels.${ID}`, version: '2' }, T)
  receive(s, delta(`vessels.${ID}`, BOAT, { 'navigation.position': POSITION, 'navigation.speedOverGround': 5 * KN, 'environment.wind.angleApparent': 0, 'environment.wind.speedApparent': 15 * KN, 'electrical.batteries.house.voltage': 12.8 }), T)
  return s
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.cookie = 'tellwind_on_board=; Max-Age=0'
})

describe('the boat from its own Signal K', () => {
  it('as a record of this second, the true wind worked out', () => {
    const latest = ownLatest(sailing(), T + 1000)
    expect(latest.position).toEqual({ ...POSITION, ts: iso(T + 1000) })
    expect(latest.values['environment.wind.angleApparent']).toEqual({ mean: 0, spread: 0, n: 1 })
    expect((latest.values['environment.wind.speedTrue'] as { avg: number }).avg / KN).toBeCloseTo(10)
    expect(latest.values['electrical.batteries.house.voltage']).toMatchObject({ avg: 12.8 })
  })
  it('an instrument gone silent shows nothing, and then it is not live', () => {
    const s = sailing()
    receive(s, delta('vessels.self', BOAT + 12_000, { 'navigation.speedOverGround': 4 * KN }), T + 12_000)
    const latest = ownLatest(s, T + 12_000)
    expect(latest.position).toBeNull()
    expect(latest.values['environment.wind.speedApparent']).toBeUndefined()
    expect(latest.values['navigation.speedOverGround']).toMatchObject({ avg: 4 * KN })
    expect([isLive(s, T + 12_000), isLive(s, T + 18_000)]).toEqual([true, false])
    // a battery alone is not "live"
    receive(s, delta('vessels.self', BOAT + 30_000, { 'electrical.batteries.house.voltage': 12.7 }), T + 30_000)
    expect(isLive(s, T + 30_000)).toBe(false)
  })
  it('nonsense is left out', () => {
    const s = sailing()
    for (const m of [null, 7, {}, { updates: 1 }, { context: ferry, updates: [null, { values: [null, { path: 3 }] }] }, delta(ferry, BOAT, { 'navigation.position': { latitude: 'x' } })]) receive(s, m, T)
    expect(shipsOf(s, T)).toEqual([])
  })
})

describe('the ships around it', () => {
  it('with name, type, course and the age of the position on the boat’s clock', () => {
    const s = sailing()
    receive(s, delta(ferry, BOAT - 20_000, { '': { name: 'TEST FERRY' }, 'design.aisShipType': { id: 60, name: 'Passenger ship' }, 'navigation.position': { latitude: 54.41, longitude: 10.2 }, 'navigation.speedOverGround': 17 * KN, 'navigation.courseOverGroundTrue': Math.PI }), T)
    receive(s, delta(ferry, BOAT - 20_000, { '': { mmsi: '200000001' } }), T)
    const [ship] = shipsOf(s, T + 2000)
    expect(ship).toMatchObject({ name: 'TEST FERRY', type: 'Passenger ship', direction: Math.PI, lying: null, age: 22_000 })
    render(<ShipDetails ship={ship!} from={POSITION} />)
    expect(screen.getByRole('group')).toHaveTextContent('TEST FERRYPassenger ship · 0.60 nm away17.0 kn · course 180°Position 22 s old')
  })
  it('without a name by MMSI; at anchor without a course; forgotten after 10 minutes', () => {
    const s = sailing()
    receive(s, delta(ferry, BOAT, { 'navigation.position': POSITION, 'navigation.speedOverGround': 0.1, 'navigation.courseOverGroundTrue': 1, 'navigation.state': 'anchored' }), T)
    expect(shipsOf(s, T)[0]).toMatchObject({ name: '200000001', direction: null, course: null, lying: 'anchored' })
    expect(shipsOf(s, T + 11 * 60_000)).toEqual([])
    expect(s.vessels.has(ferry)).toBe(false)
  })
  it('on the map: a line as far as it gets in six minutes, berths apart, old ones faded', () => {
    const ship: Ship = { id: 'a', name: 'A', type: null, position: { latitude: 0, longitude: 10 }, direction: 0, course: 0, speed: 10 * KN, lying: null, age: 0 }
    const { features } = shipFeatures([ship, { ...ship, id: 'b', direction: null, course: null, speed: 0, lying: 'moored', age: 7 * 60_000 }])
    expect(features).toHaveLength(3)
    expect((features[1]!.geometry.coordinates as number[][])[1]![1]! * 60).toBeCloseTo(1, 2) // 10 kn: a mile
    expect(features[2]!.properties).toMatchObject({ icon: 'ship-round', berth: true, old: true })
  })
})

class FakeSocket {
  static all: FakeSocket[] = []
  sent: string[] = []
  closed = false
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: () => void
  url: string
  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }
  send(m: string) {
    this.sent.push(m)
  }
  close() {
    this.closed = true
  }
  say(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
}

describe('the connection', () => {
  let said: OnBoard[]
  let end: () => void
  const last = () => said.at(-1)
  beforeEach(() => {
    vi.useFakeTimers({ now: T })
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.all = []
    said = []
    end = openLink('https://boat.local:3443', ID, (o) => said.push(o))
  })
  afterEach(() => end())

  it('live once the instruments send; gone within seconds when they stop', () => {
    const [ws] = FakeSocket.all
    expect(ws!.url).toBe('wss://boat.local:3443/signalk/v1/stream?subscribe=none')
    ws!.onopen!()
    ws!.say({ self: `vessels.${ID}` })
    expect(ws!.sent.map((m) => JSON.parse(m).context)).toEqual(['vessels.self', 'vessels.*'])
    ws!.say(delta('vessels.self', T, { 'navigation.position': POSITION }))
    vi.advanceTimersByTime(1000)
    expect(last()).toMatchObject({ state: 'live', live: { latest: { position: POSITION }, ships: [] } })
    vi.advanceTimersByTime(6000)
    expect(last()).toEqual({ state: 'quiet', live: null })
  })
  it('another boat is never shown as this one', () => {
    const [ws] = FakeSocket.all
    ws!.onopen!()
    ws!.say({ self: 'vessels.urn:mrn:signalk:uuid:8' })
    ws!.say(delta('vessels.self', T, { 'navigation.position': POSITION }))
    vi.advanceTimersByTime(5000)
    expect(ws!.sent).toEqual([])
    expect(said.every((s) => s.live === null)).toBe(true)
    expect(last()!.state).toBe('other')
  })
  it('ashore it is given up and tried again ever more rarely; at once when the app is opened again', () => {
    vi.advanceTimersByTime(8000)
    expect(last()!.state).toBe('unreachable')
    expect(FakeSocket.all[0]!.closed).toBe(true)
    vi.advanceTimersByTime(2000)
    expect(FakeSocket.all).toHaveLength(2)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(FakeSocket.all).toHaveLength(3)
    vi.advanceTimersByTime(5 * 60_000)
    expect(FakeSocket.all.length).toBeLessThan(14)
  })
  it('a lost Wi-Fi closes nothing: a silent connection is made anew', () => {
    FakeSocket.all[0]!.onopen!()
    FakeSocket.all[0]!.say({ self: `vessels.${ID}` })
    vi.advanceTimersByTime(34_000)
    expect(FakeSocket.all).toHaveLength(2)
  })
})

describe('Settings', () => {
  it.each([
    ['boat.local', 'https://boat.local:3443'],
    [' 192.168.1.5:3444 ', 'https://192.168.1.5:3444'],
    ['https://boat.example.com/admin/', 'https://boat.example.com'],
    ['http://boat.local:3000', undefined],
    ['', undefined],
    ['not an address', undefined],
  ])('takes %s', (typed, address) => expect(parseAddress(typed)).toBe(address))

  it('saves the address and loads the page anew; says when nothing answers', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.all = []
    const fetch = vi.fn(async (..._: Parameters<typeof globalThis.fetch>) => new Response(JSON.stringify({ address: 'https://boat.local:3443' }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const reload = vi.fn()
    const boat = { id: '7', name: 'Blue Haven', signalkId: ID, source: 'signalk', role: 'owner', owner: 'me', engine: null, ...NO_DETAILS } as unknown as BoatWithStatus
    const show = () => render(<QueryClientProvider client={createQueryClient()}><OnBoardCard boat={boat} reload={reload} /></QueryClientProvider>)
    show()
    expect(FakeSocket.all).toHaveLength(0) // no address, no search
    await userEvent.type(screen.getByLabelText(/Signal K on board/), 'boat.local')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual({ address: 'https://boat.local:3443' })
    await vi.waitFor(() => expect(reload).toHaveBeenCalled())
    cleanup()
    document.cookie = `tellwind_on_board=${encodeURIComponent('https://boat.local:3443')}`
    expect(onBoardAddress()).toBe('https://boat.local:3443')
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Looking for the boat…')
    act(() => FakeSocket.all[0]!.onclose!())
    expect(screen.getByRole('status')).toHaveTextContent('Not reachable now')
  })
})
