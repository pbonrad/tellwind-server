import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { storeBatch } from '../src/ingest/store.ts'
import { createKey, upsertBoat } from '../src/keys.ts'
import { linkQuery, VISITOR_KINDS, type Audience, type Dispatcher, type NotifyEvent, type NotifyKind } from '../src/notify/events.ts'
import { inAbout, messageFor } from '../src/notify/messages.ts'
import { boundNews } from '../src/notify/bound.ts'
import { passageNews, type PassageState } from '../src/notify/passage.ts'
import { WEATHER_CHECK_MS } from '../src/notify/weather-alerts.ts'
import { removeDestination, setDestination } from '../src/planned/destination.ts'
import { saveRoutes, updateRoute } from '../src/planned/routes.ts'
import { RouteForecasts } from '../src/planned/weather.ts'
import { KIEL } from '../src/sim/voyage.ts'
import { KNOT } from '../src/tracks/params.ts'
import type { ForecastStepDto, WeatherNow, WeatherWithHours } from '../src/weather/now.ts'
import type { ForecastHour } from '../src/weather/provider.ts'
import type { RatingDto, RatingWarningDto } from '../src/weather/rating.ts'
import { BackgroundWorker } from '../src/worker.ts'
import { resetData, testPool } from './helpers/db.ts'
import { rec } from './helpers/voyage.ts'
import { weatherValues } from './helpers/weather.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = new Date('2026-06-01T12:00:00Z')
const inHours = (h: number) => new Date(NOW.getTime() + h * HOUR).toISOString()

const warning = (kind: RatingWarningDto['kind'], over: Partial<RatingWarningDto> = {}): RatingWarningDto => ({
  kind, from: inHours(2), to: inHours(3), fromAlong: 0, toAlong: 1, peak: null, peakAt: inHours(3), counts: false, ...over,
})
const rating = (level: number, warnings: RatingWarningDto[] = []): RatingDto & { level: number } => ({
  level, setBy: null, windLevel: null, seaLevel: null, broken: false, coveredUntil: null, warnings,
})

describe('passageNews (pure)', () => {
  const at = (level: number, ...warnings: RatingWarningDto[]) => ({ routeId: '1', reverse: false, rating: rating(level, warnings) })
  const told = (over: Partial<PassageState> = {}): PassageState => ({ routeId: '1', reverse: false, level: 2, kinds: [], ...over })

  it('first the outlook, also for another destination or the other way', () => {
    const first = passageNews(null, at(3, warning('gusts'), warning('upwind')))
    expect(first.news).toMatchObject({ kind: 'outlook', warnings: [{ kind: 'gusts' }, { kind: 'upwind' }] })
    expect(first.state).toEqual({ routeId: '1', reverse: false, level: 3, kinds: ['gusts'], peaks: {} })
    expect(passageNews(told({ routeId: '2' }), at(1)).news?.kind).toBe('outlook')
    expect(passageNews(told({ reverse: true }), at(1)).news?.kind).toBe('outlook')
  })

  it('a higher level is told once; easing and coming back stay quiet', () => {
    const up = passageNews(told({ kinds: ['wind'] }), at(4, warning('wind', { counts: true })))
    expect(up.news).toMatchObject({ kind: 'worse', raised: true, warnings: [{ kind: 'wind' }] })
    const down = passageNews(up.state, at(1))
    expect(down).toEqual({ state: up.state, news: null })
    expect(passageNews(down.state, at(4, warning('wind', { counts: true }))).news).toBeNull()
  })

  it('a new alert at the same level is told once', () => {
    const storm = passageNews(told(), at(2, warning('thunder')))
    expect(storm.news).toMatchObject({ kind: 'worse', raised: false, warnings: [{ kind: 'thunder' }] })
    expect(passageNews(storm.state, at(2, warning('thunder'))).news).toBeNull()
  })

  it('a higher level names what set it before what is new (S1)', () => {
    const gale = { wind: 36 * KNOT, gust: null, waveHeight: null, broken: null }
    const now = at(5, warning('sea', { counts: true, peak: 1.5 }), warning('wind', { counts: true, peak: 36 * KNOT }), warning('darkArrival', { afterDusk: true }))
    const { news } = passageNews(told({ level: 4, kinds: ['wind', 'sea'] }), { ...now, rating: { ...now.rating, setBy: gale } })
    expect(news).toMatchObject({ raised: true, warnings: [{ kind: 'wind' }, { kind: 'darkArrival' }] })
  })

  it('much stronger wind or gusts are told at the same level too, also when they rise little by little', () => {
    const gusts = (kn: number) => at(5, warning('gusts', { counts: true, peak: kn * KNOT }))
    const first = passageNews(null, gusts(27)).state
    expect(first.peaks!.gusts).toBeCloseTo(27 * KNOT)
    const little = passageNews(first, gusts(31))
    expect(little.news).toBeNull()
    expect(passageNews(first, gusts(41)).news).toMatchObject({ kind: 'worse', raised: false, warnings: [{ kind: 'gusts' }] })
    const adds = passageNews(little.state, gusts(35))
    expect(adds.news).toMatchObject({ raised: false, warnings: [{ kind: 'gusts' }] })
    expect(passageNews(adds.state, gusts(41)).news).toBeNull()
    expect(passageNews(passageNews(adds.state, gusts(20)).state, gusts(35)).news).toBeNull() // easing and back
  })

  it('a state stored before the peaks were kept: today counts as told', () => {
    const gusts = (kn: number) => at(2, warning('gusts', { peak: kn * KNOT }))
    const next = passageNews(told({ kinds: ['gusts'] }), gusts(41))
    expect(next.news).toBeNull()
    expect(passageNews(next.state, gusts(49)).news?.kind).toBe('worse')
  })

  it('rain, a beat, little wind and an arrival in the twilight are no news', () => {
    const quiet = at(2, warning('rain'), warning('upwind'), warning('lightWind'), warning('darkArrival', { afterDusk: false }))
    expect(passageNews(told(), quiet).news).toBeNull()
    expect(passageNews(told(), at(2, warning('darkArrival', { afterDusk: true }))).news?.kind).toBe('worse')
  })
})

describe('passage messages', () => {
  const place = { name: 'Sønderborg', country: 'DK' }

  it('the outlook: level, at most three alerts (one per kind), how long to go', () => {
    const warnings = [
      warning('gusts', { peak: 24 * KNOT }), warning('gusts', { peak: 27 * KNOT }),
      warning('upwind', { distance: 4 * 1852 }), warning('upwind', { distance: 2.5 * 1852 }),
      warning('rain', { peak: 5 }), warning('darkArrival'), warning('thunder'),
    ]
    expect(messageFor('Blue Haven', { kind: 'passageOutlook', place, level: 3, warnings, arrive: new Date(inHours(5)) }, undefined, NOW)).toMatchObject({
      title: 'To Sønderborg: Sustained',
      body: 'Blue Haven: gusts up to 27 kn, upwind for 6.5 nm, thunderstorms. There in about 5 hours.',
      priority: 'default',
    })
    expect(messageFor('Blue Haven', { kind: 'passageOutlook', place: null, level: 1, warnings: [], arrive: new Date(inHours(5)) }, undefined, NOW)).toMatchObject({
      title: 'Blue Haven: Easy passage', // no name for the destination: the boat's
      body: 'There in about 5 hours.',
    })
    expect(messageFor('Blue Haven', { kind: 'passageWorse', place: null, level: 4, raised: true, warnings: [warning('thunder')] }, undefined, NOW)).toMatchObject({
      title: 'Blue Haven: now Demanding',
      body: 'Thunderstorms in about 3 hours.',
    })
  })

  it('worse: the new level or the new alert, and when', () => {
    expect(messageFor('Blue Haven', { kind: 'passageWorse', place, level: 4, raised: true, warnings: [warning('wind', { peak: 29 * KNOT })] }, undefined, NOW)).toMatchObject({
      title: 'To Sønderborg: now Demanding',
      body: 'Blue Haven: wind up to 29 kn in about 3 hours.',
      priority: 'high',
    })
    expect(messageFor('Blue Haven', { kind: 'passageWorse', place, level: 2, raised: false, warnings: [warning('thunder')] }, undefined, NOW)).toMatchObject({
      title: 'To Sønderborg: forecast worse',
      body: 'Blue Haven: thunderstorms in about 3 hours.',
    })
    expect(messageFor('Blue Haven', { kind: 'passageWorse', place, level: 3, raised: true, warnings: [] }, undefined, NOW).body).toBe(
      'Blue Haven: the forecast for the rest of the way got worse.',
    )
    expect(messageFor('Blue Haven', { kind: 'passageWorse', place, level: 3, raised: true, warnings: [], arrive: new Date(inHours(4)) }, undefined, NOW).body).toBe('Blue Haven: there in about 4 hours.')
    // one time for all of them is said once
    const say = (...warnings: RatingWarningDto[]) => messageFor('Blue Haven', { kind: 'passageWorse', place, level: 4, raised: true, warnings }, undefined, NOW).body
    const wind = warning('wind', { peak: 26 * KNOT })
    const gusts = warning('gusts', { peak: 33 * KNOT })
    expect(say(wind, warning('darkArrival'), gusts)).toBe('Blue Haven: wind up to 26 kn, gusts up to 33 kn, in about 3 hours, arrival after dark.')
    expect(say(wind, { ...gusts, peakAt: inHours(5) })).toBe('Blue Haven: wind up to 26 kn in about 3 hours, gusts up to 33 kn in about 5 hours.')
  })

  it('thunder keeps its place, gusts come before short chop (S2); the morning twilight; long times in days', () => {
    const outlook = (warnings: RatingWarningDto[], hours: number) =>
      messageFor('Blue Haven', { kind: 'passageOutlook', place, level: 5, warnings, arrive: new Date(inHours(hours)) }, undefined, NOW).body
    const all = [
      warning('wind', { peak: 30 * KNOT, counts: true }), warning('windAgainstTide', { counts: true }), warning('shortChop', { counts: true }),
      warning('thunder'), warning('gusts', { peak: 41 * KNOT }),
    ]
    expect(outlook(all, 61)).toBe('Blue Haven: wind up to 30 kn, wind against tide, thunderstorms. There in about 2½ days.')
    expect(outlook(all.slice(2), 35)).toBe('Blue Haven: gusts up to 41 kn, short chop, thunderstorms. There in about 35 hours.')
    expect(outlook([warning('darkArrival', { afterDusk: false, beforeSunrise: true })], 48)).toBe('Blue Haven: arrival before sunrise. There in about 2 days.')
    expect([0.2, 1, 36].map((h) => inAbout(h * HOUR))).toEqual(['within the hour', 'in about 1 hour', 'in about 1½ days'])
  })

  it('closed on the way for longer than the boat waits (0.37): that instead of an arrival', () => {
    const { body } = messageFor('Blue Haven', { kind: 'passageOutlook', place, level: 2, warnings: [warning('thunder')], arrive: null }, undefined, NOW)
    expect(body).toBe('Blue Haven: thunderstorms. A lock or bridge on the way is closed when you get there.')
  })

  it('both open the Passage tab; never for visitors', () => {
    expect([linkQuery('passageOutlook'), linkQuery('passageWorse')]).toEqual(['?tab=passage', '?tab=passage'])
    expect(VISITOR_KINDS).not.toContain('passageOutlook')
    expect(VISITOR_KINDS).not.toContain('passageWorse')
  })
})

describe('now bound for', () => {
  const end = (name: string | null, latitude: number) => ({ place: name ? { name, country: 'DK' } : null, position: { latitude, longitude: 10 } })
  const ago = (minutes: number) => ({ setAt: new Date(NOW.getTime() - minutes * MIN) })

  it('only another place that has stood for two minutes', () => {
    const a = end('Marstal', 54.85)
    const told = { place: a }
    expect(boundNews(null, { ...a, ...ago(0) }, NOW)).toEqual({ state: told, news: false, waiting: false })
    expect(boundNews(null, null, NOW)).toEqual({ state: { place: null }, news: false, waiting: false })
    expect(boundNews(told, null, NOW)).toEqual({ state: told, news: false, waiting: false })
    expect(boundNews(told, { ...end(null, 54.851), ...ago(9) }, NOW).news).toBe(false)
    const b = end('Ærøskøbing', 54.89)
    expect(boundNews(told, { ...b, ...ago(1) }, NOW)).toEqual({ state: told, news: false, waiting: true })
    expect(boundNews(told, { ...b, ...ago(2) }, NOW)).toEqual({ state: { place: b }, news: true, waiting: false })
    expect(boundNews({ place: null }, { ...b, ...ago(2) }, NOW).news).toBe(true)
  })

  it('says where to, how far and when; with the outlook how demanding instead', () => {
    const text = (over: Partial<Extract<NotifyEvent, { kind: 'boundFor' }>>) => {
      const m = messageFor('Blue Haven', { kind: 'boundFor', place: { name: 'Marstal', country: 'DK' }, ...over }, undefined, NOW)
      return [m.title, m.body]
    }
    const ahead = { distance: 12 * 1852, arrive: new Date(NOW.getTime() + 3 * HOUR) }
    expect(text({ ahead })).toEqual(['Now bound for Marstal', 'Blue Haven: 12 nm to go, there in about 3 hours.'])
    expect(text({ ahead: { ...ahead, arrive: null } })[1]).toBe('Blue Haven: 12 nm to go.')
    expect(text({})[1]).toBe('Blue Haven: the destination was changed.')
    expect(text({ place: null, ahead })).toEqual(['Blue Haven has a new destination', '12 nm to go, there in about 3 hours.'])
    expect(text({ ahead, outlook: { level: 3, warnings: [warning('gusts', { peak: 27 * KNOT })], arrive: ahead.arrive } })).toEqual(['Now bound for Marstal: Sustained', 'Blue Haven: gusts up to 27 kn. There in about 3 hours.'])
  })
})

describe('passage notifications (worker)', () => {
  const BOAT = 'urn:mrn:signalk:uuid:dddddddd-0000-0000-0000-0000000000a1'
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }
  const NM = 1852 / 111_320
  let pool: Pool
  let boatId: string
  let keyId: string
  let worker: BackgroundWorker
  let clock: number
  let fail: boolean
  let along: Partial<ForecastHour>
  let here: Partial<ForecastStepDto>
  /** Two people: one with every kind, one who never chose the passage kinds. */
  let all: NotifyEvent[]
  let old: NotifyEvent[]
  /** And one who wants the outlook but not where to. */
  let outlookOnly: NotifyEvent[]

  const person = (has: (kind: NotifyKind) => boolean, inbox: () => NotifyEvent[]): Dispatcher => ({
    async send(_boat, event, audience?: Audience) {
      if (has(event.kind) && (!audience || has(audience.kind) === audience.on)) inbox().push(event)
    },
    async wants(_boat, kind) {
      return has(kind)
    },
  })
  const service = {
    source: 'simulated' as const,
    async series(points: Array<{ lat: number; lon: number }>, hours: number) {
      if (fail) throw new Error('down')
      const first = Math.floor(clock / HOUR) * HOUR
      const times = Array.from({ length: hours }, (_, i) => new Date(first + i * HOUR))
      const calm = { windSpeed: 9 * KNOT, windDirection: Math.PI / 2, windGust: 11 * KNOT, conditionId: 800, rain1h: 0, visibility: 20_000, waves: null, waterCurrent: null }
      return { times, points: points.map(() => times.map((t): ForecastHour => ({ ...weatherValues(t), precipitation: null, ...calm, ...along }))) }
    },
  }
  const weatherNow = {
    at: async () => ({ hours: [{ ts: new Date(clock + 3 * HOUR).toISOString(), windGust: 5, windDirection: 0, conditionId: 800, ...here }] }) as unknown as WeatherWithHours,
  } as unknown as WeatherNow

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
    clock = Date.now()
    fail = false
    along = {}
    here = {}
    all = []
    old = []
    outlookOnly = []
    worker = new BackgroundWorker({
      pool,
      log: quiet,
      weatherNow,
      // a new forecast every time: the hourly cache is route-weather.test.ts's
      routeForecasts: { forecast: async (points: never) => new RouteForecasts(service, () => clock).forecast(points) } as unknown as RouteForecasts,
      dispatchers: [person(() => true, () => all), person((k) => !k.startsWith('passage'), () => old), person((k) => k === 'passageOutlook', () => outlookOnly)],
    })
  })

  const fix = (ts: number, north: number, knots: number) =>
    rec(new Date(Math.floor(ts / MIN) * MIN).toISOString(), {
      'navigation.position': { latitude: KIEL.lat + north * NM, longitude: KIEL.lon },
      'navigation.speedOverGround': knots * KNOT,
    })
  const store = (records: ReturnType<typeof fix>[]) => storeBatch(pool, { boatId, apiKeyId: keyId, sentAt: new Date(clock).toISOString(), records })
  /** A run at the clock, received then: what each of the two got. */
  const run = async () => {
    await pool.query('UPDATE ingest_batches SET received_at = $1 WHERE received_at > $1 OR id = (SELECT max(id) FROM ingest_batches)', [new Date(clock)])
    await worker.runOnce(new Date(clock))
    const out = { all: all.map((e) => e.kind), old: old.map((e) => e.kind), events: all }
    all = []
    old = []
    return out
  }
  /** Sails on north at 5 kn for half an hour, to the next check. */
  let miles: number
  const sailOn = async () => {
    await store(Array.from({ length: 6 }, (_, i) => fix(clock + (i + 1) * 5 * MIN, miles + ((i + 1) * 5) / 12, 5)))
    miles += 2.5
    clock += WEATHER_CHECK_MS
  }
  const route = async (length = 40) => {
    const at = (nm: number): [number, number] => [KIEL.lon, KIEL.lat + nm * NM]
    const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [at(0), at(length / 2), at(length)] }])
    await updateRoute(pool, boatId, saved!.route.id, { endPlace: { name: 'Sønderborg', country: 'DK' } })
    return saved!.route.id
  }
  /** Moored in Kiel, a destination, then an hour north at 5 kn: the run that says "departed". */
  const depart = async (destination = true) => {
    await store([fix(clock - 70 * MIN, 0, 0), fix(clock - 65 * MIN, 0, 0)])
    expect((await run()).all).toEqual([])
    const id = await route()
    if (destination) await setDestination(pool, boatId, id, false)
    await store(Array.from({ length: 13 }, (_, i) => fix(clock - (60 - i * 5) * MIN, (i * 5) / 12, 5)))
    miles = 5
    return { id, ...(await run()) }
  }
  const state = async () => (await pool.query('SELECT passage FROM boat_alerts WHERE boat_id = $1', [boatId])).rows[0].passage

  it('the outlook with "departed", then only when it gets worse, each once; over on arrival', async () => {
    const left = await depart()
    expect(left.all).toEqual(['departed', 'passageOutlook'])
    expect(left.old).toEqual(['departed'])
    expect(left.events[1]).toMatchObject({ place: { name: 'Sønderborg' }, level: 1 })
    expect((await run()).all).toEqual([]) // looked at a moment ago
    await sailOn()
    expect((await run()).all).toEqual([])
    along = { windSpeed: 24 * KNOT }
    expect((await run()).all).toEqual([]) // not due yet
    await sailOn()
    const worse = await run()
    expect(worse.all).toEqual(['passageWorse'])
    expect(worse.events[0]).toMatchObject({ level: 4, raised: true, warnings: [{ kind: 'wind' }] })
    along = {}
    await sailOn()
    expect((await run()).all).toEqual([]) // easing
    along = { windSpeed: 24 * KNOT }
    await sailOn()
    expect((await run()).all).toEqual([]) // told already
    along = { windSpeed: 24 * KNOT, conditionId: 211 }
    await sailOn()
    const storm = await run()
    expect(storm.all).toEqual(['passageWorse'])
    expect(storm.events[0]).toMatchObject({ raised: false, warnings: [{ kind: 'thunder' }] })

    // stopped short of it: the passage is over, the destination stays
    await store([fix(clock + 5 * MIN, miles, 0), fix(clock + 10 * MIN, miles, 0), fix(clock + 15 * MIN, miles, 0)])
    clock += 15 * MIN
    expect((await run()).all).toEqual(['arrived'])
    expect(await state()).toBeNull()
  })

  it('without a destination nothing; set under way the outlook comes then; removed the state goes', async () => {
    const { id, all: left } = await depart(false)
    expect(left).toEqual(['departed'])
    await setDestination(pool, boatId, id, false)
    expect((await run()).all).toEqual([]) // it may have been a slip
    clock += 3 * MIN
    const set = await run()
    expect(set.all).toEqual(['boundFor'])
    expect(set.events[0]).toMatchObject({ outlook: { level: 1 } })
    await removeDestination(pool, boatId)
    expect((await run()).all).toEqual([])
    expect(await state()).toBeNull()
  })

  it('a destination without a name yet: looked up when sending', async () => {
    await depart(false)
    const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [[KIEL.lon, KIEL.lat], [KIEL.lon, KIEL.lat + 30 * NM]] }])
    await setDestination(pool, boatId, saved!.route.id, false)
    await pool.query(`INSERT INTO geocode_cache (key, result) VALUES ($1, '{"name": "Marstal", "country": "DK"}') ON CONFLICT (key) DO UPDATE SET result = EXCLUDED.result`, [
      `${(KIEL.lat + 30 * NM).toFixed(2)},${KIEL.lon.toFixed(2)}`,
    ])
    clock += 3 * MIN
    expect((await run()).events[0]).toMatchObject({ kind: 'boundFor', place: { name: 'Marstal' } })
    expect(outlookOnly.at(-1)).toMatchObject({ kind: 'passageOutlook', place: { name: 'Marstal' } })
  })

  describe('another destination under way', () => {
    /** East of the boat, named. */
    const other = async (name = 'Marstal', east = 0.4) => {
      const north = KIEL.lat + miles * NM
      const [saved] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [[KIEL.lon, north], [KIEL.lon + east, north + 0.1]] }])
      await updateRoute(pool, boatId, saved!.route.id, { endPlace: { name, country: 'DK' } })
      return saved!.route.id
    }
    const bound = async () => (await pool.query('SELECT bound FROM boat_alerts WHERE boat_id = $1', [boatId])).rows[0].bound
    const told = async () => {
      outlookOnly = []
      const out = await run()
      return { ...out, only: outlookOnly }
    }

    it('told once it has stood for two minutes, with the outlook in the same message for who gets both', async () => {
      await depart()
      await setDestination(pool, boatId, await other(), false)
      expect(await told()).toMatchObject({ all: [], old: [], only: [] })
      clock += 3 * MIN
      const now = await told()
      expect([now.all, now.old, now.only.map((e) => e.kind)]).toEqual([['boundFor'], ['boundFor'], ['passageOutlook']])
      expect(now.events[0]).toMatchObject({ place: { name: 'Marstal' }, outlook: { level: 1 } })
      expect((now.events[0] as any).ahead.distance / 1852).toBeCloseTo(15, 0)
      clock += MIN
      expect(await told()).toMatchObject({ all: [], old: [], only: [] })
    })

    it('a slip corrected at once stays quiet, and so does another route to the same place', async () => {
      const { id } = await depart()
      await setDestination(pool, boatId, await other(), false)
      await run()
      await setDestination(pool, boatId, id, false)
      clock += 3 * MIN
      expect(await told()).toMatchObject({ all: [], old: [], only: [] })
      const [round] = await saveRoutes(pool, boatId, [{ creator: null, externalKey: null, coordinates: [[KIEL.lon, KIEL.lat + miles * NM], [KIEL.lon + 0.1, KIEL.lat + 20 * NM], [KIEL.lon + 0.001, KIEL.lat + 40 * NM]] }])
      await setDestination(pool, boatId, round!.route.id, false)
      clock += 3 * MIN
      expect((await told()).old).toEqual([]) // removed for a while, then set again: no news either
      await removeDestination(pool, boatId)
      await run()
      await setDestination(pool, boatId, id, false)
      clock += 3 * MIN
      expect((await told()).old).toEqual([])
    })

    it('no forecast: told at once without it, the outlook follows by itself', async () => {
      await depart()
      await setDestination(pool, boatId, await other(), false)
      fail = true
      clock += 3 * MIN
      const now = await told()
      expect([now.all, now.old, now.only]).toEqual([['boundFor'], ['boundFor'], []])
      expect(now.events[0]).not.toHaveProperty('outlook')
      fail = false
      clock += 5 * MIN
      expect((await told()).all).toEqual(['passageOutlook'])
    })

    it('an update under way, and the next passage after arriving, begin anew', async () => {
      await depart()
      await pool.query('UPDATE boat_alerts SET bound = NULL')
      expect((await told()).old).toEqual([])
      expect(await bound()).toMatchObject({ place: { place: { name: 'Sønderborg' } } })
      await store([fix(clock + 5 * MIN, miles, 0), fix(clock + 10 * MIN, miles, 0), fix(clock + 15 * MIN, miles, 0)])
      clock += 15 * MIN
      await run()
      expect(await bound()).toBeNull()
      await setDestination(pool, boatId, await other(), false) // moored: the next destination
      clock += 3 * MIN
      expect((await told()).old).toEqual([])
    })
  })

  it('no forecast: tried again after five minutes, not every run', async () => {
    fail = true
    expect((await depart()).all).toEqual(['departed'])
    fail = false
    expect((await run()).all).toEqual([])
    clock += 5 * MIN
    expect((await run()).all).toEqual(['passageOutlook'])
  })

  it('the weather warning at the boat is held back only from those who get "worse", while the passage is watched', async () => {
    await depart()
    here = { windGust: 30 * KNOT }
    await sailOn()
    expect(await run()).toMatchObject({ all: [], old: ['weather'] })
    // offline the passage is not watched: a warning that still stands reaches the other one too, once
    clock += WEATHER_CHECK_MS
    await worker.runOnce(new Date(clock))
    expect([all.map((e) => e.kind), old.map((e) => e.kind)]).toEqual([['offline', 'weather'], ['offline']])
    all = []
    old = []
    clock += WEATHER_CHECK_MS
    await worker.runOnce(new Date(clock))
    expect([all, old]).toEqual([[], []])
  })

  it('a gale over the harbour that came up under way is told after arriving', async () => {
    await depart()
    here = { windGust: 35 * KNOT }
    await sailOn()
    expect(await run()).toMatchObject({ all: [], old: ['weather'] })
    await store([fix(clock + 5 * MIN, miles, 0), fix(clock + 15 * MIN, miles, 0), fix(clock + 30 * MIN, miles, 0)])
    clock += WEATHER_CHECK_MS
    expect(await run()).toMatchObject({ all: ['arrived', 'weather'], old: ['arrived'] })
  })

  it('without a destination both get the weather warning', async () => {
    await depart(false)
    here = { windGust: 30 * KNOT }
    await sailOn()
    expect(await run()).toMatchObject({ all: ['weather'], old: ['weather'] })
  })
})
