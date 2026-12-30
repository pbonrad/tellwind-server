import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig, ConfigError } from '../src/config.ts'
import { parseChannel, splitUrls } from '../src/notify/channels/index.ts'
import type { Pool } from '../src/db.ts'
import type { NotifyEvent } from '../src/notify/events.ts'
import { deviceClock, zoneClock } from '../src/notify/clock.ts'
import { ttlFor } from '../src/notify/push.ts'
import { duration, messageFor } from '../src/notify/messages.ts'
import { RetryQueue } from '../src/notify/retry.ts'
import { dashboardUrl, ServerChannels } from '../src/notify/server-channels.ts'

const message = { title: 'Blue Haven left Kiel-Holtenau', body: 'Under way from Kiel-Holtenau.', priority: 'default' as const, tags: ['sailboat'], url: 'https://boat.example/boats/1' }

describe('server channels against a stub', () => {
  const got: Array<{ url: string; auth: string | undefined; body: any }> = []
  let status = 200
  let host: string
  const server = createServer(async (req: IncomingMessage, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    got.push({ url: req.url!, auth: req.headers.authorization, body: JSON.parse(text) })
    res.statusCode = status
    res.end('{}')
  })
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('ntfy: JSON to the server root, with token or user and password, link as click and action', async () => {
    got.length = 0
    await parseChannel(`ntfy://${host}/boat-alerts?token=tk_secret`).send(message)
    await parseChannel(`ntfy://me:p%40ss@${host}/boat-alerts`).send({ ...message, url: undefined, priority: 'high' })
    expect(got[0]).toEqual({
      url: '/',
      auth: 'Bearer tk_secret',
      body: {
        topic: 'boat-alerts',
        title: message.title,
        message: message.body,
        priority: 3,
        tags: ['sailboat'],
        click: message.url,
        actions: [{ action: 'view', label: 'Open dashboard', url: message.url }],
      },
    })
    expect(got[1]!.auth).toBe(`Basic ${Buffer.from('me:p@ss').toString('base64')}`)
    expect(got[1]!.body).not.toHaveProperty('click')
    expect(got[1]!.body.priority).toBe(4)
  })

  it('Apprise: POST /notify/<key>, the link at the end of the text', async () => {
    got.length = 0
    await parseChannel(`apprise://${host}/tellwind`).send(message)
    expect(got[0]).toEqual({
      url: '/notify/tellwind',
      auth: undefined,
      body: { title: message.title, body: `${message.body}\n${message.url}`, type: 'info', format: 'text' },
    })
  })

  it('errors name scheme and host, never the token', async () => {
    status = 403
    const err = await parseChannel(`ntfy://${host}/t?token=tk_secret`).send(message).catch((e: Error) => e)
    status = 200
    expect((err as Error).message).toBe(`ntfy ${host}: HTTP 403`)
    const down = await parseChannel('ntfy://127.0.0.1:1/t?token=tk_secret').send(message).catch((e: Error) => e)
    expect((down as Error).message).toMatch(/^ntfy 127\.0\.0\.1:1: request failed/)
    expect((down as Error).message).not.toContain('tk_secret')
  })
})

describe('retry', () => {
  it('a waiting warning is dropped once the worst is over; else sent again', async () => {
    const gaveUp: string[] = []
    const queue = new RetryQueue((key) => gaveUp.push(key))
    const now = new Date('2026-06-01T12:00:00Z')
    const at = (min: number) => new Date(now.getTime() + min * 60_000)
    let sent = 0
    const send = async () => ++sent > 0
    const warning = (peak: Date) => ({ kind: 'weather', warning: { kind: 'gusts', from: peak.toISOString(), to: peak.toISOString(), peakAt: peak.toISOString(), gust: 15, direction: null } }) as const
    queue.add('late', 'gusts', warning(at(1)), send, now)
    queue.add('soon', 'gusts', warning(at(60)), send, now)
    await queue.run(at(2))
    expect(sent).toBe(1)
    expect(gaveUp).toEqual(['late gusts'])
    await queue.run(at(10))
    expect(sent).toBe(1)
  })

  it('server channels: only the one that failed; a message for others only leaves it waiting', async () => {
    const pool = { query: async () => ({ rows: [{ e: { passageWorse: true } }] }) } as unknown as Pool
    const got: string[] = []
    let down = true
    const channel = (label: string) => ({
      label,
      async send(m: { title: string }) {
        if (down && label === 'b') throw new Error('b: HTTP 503')
        got.push(`${label} ${m.title}`)
      },
    })
    const channels = new ServerChannels({ pool, channels: [channel('a'), channel('b')], publicUrl: undefined, log: { warn() {} } })
    const boat = { id: '1', name: 'Blue Haven' }
    const peakAt = new Date(Date.now() + 5 * 3600_000).toISOString()
    const event = { kind: 'weather', warning: { kind: 'gusts', from: peakAt, to: peakAt, peakAt, gust: 15, direction: null } } as const
    await channels.send(boat, event)
    await channels.send(boat, { ...event, stronger: true }, { kind: 'passageWorse', on: false })
    down = false
    await channels.retry(new Date(Date.now() + 2 * 60_000))
    expect(got).toEqual(['a Gusts up to 29 kn', 'b Gusts up to 29 kn'])
  })
})

describe('channel URLs', () => {
  it('ntfy:// with only a topic is ntfy.sh; ntfys is HTTPS', () => {
    expect(parseChannel('ntfy://alerts').label).toBe('ntfy ntfy.sh')
    expect(parseChannel('ntfys://ntfy.example.org/alerts').label).toBe('ntfy ntfy.example.org')
    expect(parseChannel('apprises://apprise.example.org:8000/key').label).toBe('apprise apprise.example.org:8000')
  })
  it('refuses other schemes and broken URLs without repeating them', () => {
    expect(() => parseChannel('tgram://123:secret/456')).toThrow('unsupported scheme "tgram"')
    expect(() => parseChannel('nonsense')).toThrow('not a URL')
    expect(() => parseChannel('apprise://host')).toThrow('needs a host and a key')
    expect(() => parseChannel('ntfys://host/a/b')).toThrow('one topic')
  })
  it('NOTIFY_URLS splits on commas, spaces and new lines; PUBLIC_URL is an origin', () => {
    expect(splitUrls(' ntfy://a, apprise://h/k\nntfys://x/y ')).toEqual(['ntfy://a', 'apprise://h/k', 'ntfys://x/y'])
    const env = { DATABASE_URL: 'postgres://x' }
    expect(loadConfig({ ...env, NOTIFY_URLS: 'ntfy://a', PUBLIC_URL: 'https://boat.example/' })).toMatchObject({
      notifyUrls: ['ntfy://a'],
      publicUrl: 'https://boat.example',
    })
    expect(() => loadConfig({ ...env, NOTIFY_URLS: 'ntfy://a tgram://tok@secret' })).toThrow(new ConfigError('NOTIFY_URLS entry 2: unsupported scheme "tgram" (ntfy, ntfys, apprise, apprises; other services through an Apprise API)'))
    expect(() => loadConfig({ ...env, PUBLIC_URL: 'https://boat.example/tellwind' })).toThrow(ConfigError)
    expect(loadConfig(env)).toMatchObject({ notifyUrls: [], publicUrl: undefined })
  })
})

describe('messages', () => {
  const now = new Date('2026-06-01T12:00:00Z')
  it('names the boat and the place, links when there is a URL', () => {
    expect(messageFor('Blue Haven', { kind: 'departed', place: { name: 'Kiel', country: 'DE' } }, 'https://b/boats/1')).toMatchObject({
      title: 'Blue Haven left Kiel',
      url: 'https://b/boats/1',
    })
    expect(messageFor('Blue Haven', { kind: 'arrived', place: null }, undefined)).not.toHaveProperty('url')
    expect(messageFor('Blue Haven', { kind: 'offline', lastSeenAt: new Date('2026-06-01T11:48:00Z') }, undefined, now).body).toBe('Last seen 12 minutes ago.')
    const batteries = [
      { id: 'house', stateOfCharge: 0.714, voltage: 12.81 },
      { id: 'starter', stateOfCharge: null, voltage: 12.7 },
      { id: 'thruster', stateOfCharge: null, voltage: 12.6 },
    ]
    const silent = { kind: 'offline', lastSeenAt: new Date('2026-06-01T11:48:00Z'), moored: true, place: { name: 'Kiel', country: 'DE' }, batteries } as const
    expect(messageFor('Blue Haven', { ...silent, batteries }, undefined, now).body).toBe(
      'Last seen moored in Kiel, 12 minutes ago. House battery 71 % (12.8 V), starter battery 12.7 V.',
    )
    expect(messageFor('Blue Haven', { ...silent, moored: false, batteries: [] }, undefined, now).body).toBe('Last seen under way, 12 minutes ago.')
    expect(messageFor('Blue Haven', { kind: 'batteryLow', battery: 'house', stateOfCharge: 0.243 }, undefined)).toMatchObject({
      title: 'Blue Haven: house battery low',
      body: '24 %.',
      priority: 'high',
    })
    expect(messageFor('Blue Haven', { kind: 'batteryLow', battery: 'starter', stateOfCharge: null, voltage: 11.74 }, undefined).body).toBe('11.7 V.')
    expect(messageFor('Blue Haven', { kind: 'batteryLow', battery: 'house', stateOfCharge: 0.28, voltage: 12.08, moored: true, place: { name: 'Kiel', country: 'DE' } }, undefined).body).toBe('28 %, 12.1 V. Moored in Kiel.')
  })
  it('the destination on departure, and the reminder linking to the picker (0.15)', () => {
    const kiel = { name: 'Kiel', country: 'DE' }
    const left = { kind: 'departed', place: kiel, destination: { name: 'Laboe', country: 'DE' }, since: new Date(now.getTime() - 15 * 60_000) } as const
    const ahead = { distance: 45 * 1852, arrive: new Date(now.getTime() + 9 * 3600_000) }
    const body = (event: NotifyEvent, visitor = false) => messageFor('Blue Haven', event, undefined, now, visitor).body
    expect(body(left)).toBe('To Laboe.') // away from its route
    expect(body({ ...left, ahead })).toBe('To Laboe, 45 nm to go.')
    // visitors get no outlook: they read the arrival here (owner's decision 2026-12-24)
    expect(body({ ...left, ahead }, true)).toBe('To Laboe, 45 nm, there in about 9 hours.')
    expect(body({ ...left, ahead: { ...ahead, arrive: null } }, true)).toBe('To Laboe, 45 nm to go.')
    expect(body({ ...left, destination: null })).toBe('Under way for 15 minutes.')
    expect(body({ ...left, destination: null, place: null })).toBe('Started 15 minutes ago.') // the title says "is under way"
    expect(messageFor('Blue Haven', { kind: 'noDestination' }, undefined)).toMatchObject({ title: 'Blue Haven: no destination set', priority: 'low' })
    expect(dashboardUrl('https://b', '1', 'noDestination')).toBe('https://b/boats/1?destination=1')
    expect(dashboardUrl('https://b', '1', 'weather')).toBe('https://b/boats/1?tab=weather')
    expect(dashboardUrl('https://b', '1', 'departed')).toBe('https://b/boats/1')
  })
  it('the text says what the title does not (2026-12-24)', () => {
    const say = (event: NotifyEvent) => messageFor('Blue Haven', event, undefined, now)
    const place = { name: 'Kiel', country: 'DE' }
    expect(say({ kind: 'arrived', place, sailed: { distance: 46 * 1852, ms: 9 * 3600_000 } })).toMatchObject({ title: 'Blue Haven arrived in Kiel', body: '46 nm in 9 hours.' })
    expect(say({ kind: 'arrived', place }).body).toBe('The boat lies still.')
    expect(say({ kind: 'online', offlineSince: new Date(now.getTime() - 3 * 3600_000), moored: true, place }).body).toBe('Was offline for 3 hours. Moored in Kiel.')
    expect(say({ kind: 'online', offlineSince: null, moored: false }).body).toBe('Data is coming in again. Under way.')
    const border = { kind: 'borderCrossed', from: 'DE', to: 'NL' } as const
    expect(say(border)).toMatchObject({ title: 'Blue Haven is in the Netherlands 🇳🇱', body: 'Coming from Germany.' })
    expect(say({ ...border, destination: { name: 'Delfzijl', country: 'NL' }, ahead: { distance: 12 * 1852, arrive: null } }).body).toBe('12 nm to go to Delfzijl.')
  })
  it('with a clock: the time it happened or is expected, right also when the message comes late (2026-12-30)', () => {
    const place = { name: 'Kiel', country: 'DE' }
    const hours = (h: number) => new Date(now.getTime() + h * 3600_000)
    const say = (event: NotifyEvent, visitor = false) => messageFor('Blue Haven', event, undefined, now, visitor, zoneClock('Europe/Berlin', now)).body
    const left = { kind: 'departed', place, destination: { name: 'Laboe', country: 'DE' }, since: hours(-0.25), ahead: { distance: 45 * 1852, arrive: hours(9.03) } } as const
    expect(say(left)).toBe('At 13:45. To Laboe, 45 nm to go.')
    expect(say(left, true)).toBe('At 13:45. To Laboe, 45 nm, there around 23:00.')
    expect(say({ ...left, ahead: { ...left.ahead, arrive: hours(12) } }, true)).toContain('there around Tue 02:00.')
    expect(say({ kind: 'departed', place: null, since: hours(-0.25) })).toBe('Started at 13:45.')
    expect(say({ kind: 'departed', place, since: hours(-0.25) })).toBe('At 13:45.')
    expect(say({ kind: 'departed', place })).toBe('The boat started moving.')
    expect(say({ kind: 'arrived', place, at: hours(-0.1), sailed: { distance: 46 * 1852, ms: 9 * 3600_000 } })).toBe('At 13:54, 46 nm in 9 hours.')
    expect(say({ kind: 'arrived', place })).toBe('The boat lies still.')
    expect(say({ kind: 'borderCrossed', from: 'DE', to: 'NL', at: now })).toBe('At 14:00, coming from Germany.')
    expect(say({ kind: 'offline', lastSeenAt: hours(-0.2), moored: true, place })).toBe('Last seen moored in Kiel at 13:48.')
    expect(say({ kind: 'offline', lastSeenAt: hours(-24) })).toBe('Last seen at Sun 14:00.')
    expect(say({ kind: 'batteryLow', battery: 'house', stateOfCharge: 0.28, voltage: 12.08, at: now, moored: true, place })).toBe('28 %, 12.1 V at 14:00. Moored in Kiel.')
    const gusts = (h: number): NotifyEvent => ({ kind: 'weather', place, warning: { kind: 'gusts', from: hours(h).toISOString(), to: hours(h + 1).toISOString(), peakAt: hours(h).toISOString(), gust: 15, direction: null } })
    expect(say(gusts(5))).toBe('Blue Haven, Kiel: strongest around 19:00.')
    expect(say(gusts(-0.5))).toBe('Blue Haven, Kiel: strongest around 14:00.') // never a time that is over
    // tried again two hours later: still three hours offline
    expect(messageFor('Blue Haven', { kind: 'online', offlineSince: hours(-3), at: now }, undefined, hours(2)).body).toBe('Was offline for 3 hours.')
    // Web Push: the device writes it
    expect(messageFor('Blue Haven', gusts(5), undefined, now, false, deviceClock).body).toBe('Blue Haven, Kiel: strongest around {2026-06-01T17:00:00.000Z}.')
    // the push service drops a warning once its worst time is over
    expect([5, 20, -1].map((h) => ttlFor(gusts(h), now))).toEqual([5 * 3600, 12 * 3600, 600])
    expect(ttlFor({ kind: 'arrived', place }, now)).toBe(12 * 3600)
  })
  it('the day only when it is another one, the date from six days away', () => {
    const clock = zoneClock('Europe/Berlin', new Date('2026-06-01T21:50:00Z')) // Mon 23:50
    expect(clock(new Date('2026-06-01T21:55:00Z'))).toBe('23:55')
    expect(clock(new Date('2026-06-01T22:05:00Z'))).toBe('Tue 00:05')
    expect(clock(new Date('2026-06-09T12:00:00Z'))).toBe('Tue 9 Jun 14:00')
  })
  it('NOTIFY_TIME_ZONE must be one', () => {
    const env = { DATABASE_URL: 'postgres://x' }
    expect(loadConfig({ ...env, NOTIFY_TIME_ZONE: 'Europe/Berlin' }).notifyTimeZone).toBe('Europe/Berlin')
    expect(loadConfig({ ...env, NOTIFY_TIME_ZONE: '' }).notifyTimeZone).toBeUndefined()
    expect(() => loadConfig({ ...env, NOTIFY_TIME_ZONE: 'Kiel' })).toThrow(ConfigError)
  })
  it('durations', () => {
    expect(duration(60_000)).toBe('1 minute')
    expect(duration(3 * 3600_000)).toBe('3 hours')
    expect(duration(3 * 86400_000)).toBe('3 days')
  })
})
