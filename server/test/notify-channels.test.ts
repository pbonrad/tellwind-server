import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig, ConfigError } from '../src/config.ts'
import { parseChannel, splitUrls } from '../src/notify/channels/index.ts'
import { duration, messageFor } from '../src/notify/messages.ts'
import { dashboardUrl } from '../src/notify/server-channels.ts'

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
    expect(messageFor('Blue Haven', { kind: 'offline', lastSeenAt: new Date('2026-06-01T11:48:00Z') }, undefined, now).body).toBe('Nothing received for 12 minutes.')
    const batteries = [
      { id: 'house', stateOfCharge: 0.714, voltage: 12.81 },
      { id: 'starter', stateOfCharge: null, voltage: 12.7 },
      { id: 'thruster', stateOfCharge: null, voltage: 12.6 },
    ]
    const silent = { kind: 'offline', lastSeenAt: new Date('2026-06-01T11:48:00Z'), moored: true, place: { name: 'Kiel', country: 'DE' }, batteries } as const
    expect(messageFor('Blue Haven', { ...silent, batteries }, undefined, now).body).toBe(
      'Moored in Kiel, nothing received for 12 minutes. Last: house battery 71 % (12.8 V), starter battery 12.7 V.',
    )
    expect(messageFor('Blue Haven', { ...silent, moored: false, batteries: [] }, undefined, now).body).toBe('Nothing received for 12 minutes.')
    expect(messageFor('Blue Haven', { kind: 'batteryLow', battery: 'house', stateOfCharge: 0.243 }, undefined)).toMatchObject({
      title: 'Blue Haven: house battery low',
      body: 'State of charge 24 %.',
      priority: 'high',
    })
    expect(messageFor('Blue Haven', { kind: 'batteryLow', battery: 'starter', stateOfCharge: null, voltage: 11.74 }, undefined).body).toBe('Voltage 11.7 V.')
  })
  it('the destination on departure, and the reminder linking to the picker (0.15)', () => {
    const kiel = { name: 'Kiel', country: 'DE' }
    expect(messageFor('Blue Haven', { kind: 'departed', place: kiel, destination: { name: 'Laboe', country: 'DE' } }, undefined).body).toBe('Under way from Kiel to Laboe.')
    expect(messageFor('Blue Haven', { kind: 'noDestination' }, undefined)).toMatchObject({ title: 'Blue Haven: no destination set', priority: 'low' })
    expect(dashboardUrl('https://b', '1', 'noDestination')).toBe('https://b/boats/1?destination=1')
    expect(dashboardUrl('https://b', '1', 'weather')).toBe('https://b/boats/1?tab=weather')
    expect(dashboardUrl('https://b', '1', 'departed')).toBe('https://b/boats/1')
  })
  it('durations', () => {
    expect(duration(60_000)).toBe('1 minute')
    expect(duration(3 * 3600_000)).toBe('3 hours')
    expect(duration(3 * 86400_000)).toBe('3 days')
  })
})
