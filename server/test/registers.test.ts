import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from '../src/db.ts'
import { upsertBoat } from '../src/keys.ts'
import { bridgeFromRegister, joinCarriageways, withRegister, Listed } from '../src/registers/merge.ts'
import { isForSmall, isOpen, isUnused, netherlands, noticesOf, objectsOf } from '../src/registers/netherlands.ts'
import { closureOf, closuresOf, listingsIn, objectsIn, placeNotices, storeClosures, storeObjects, WaterwayRegisters, type Opening } from '../src/registers/register.ts'
import { Passages } from '../src/routing/passages.ts'
import { groupFound, type BridgeDetails, type Candidate, type Found } from '../src/seamap/features.ts'
import { perDegree } from '../src/geo/line.ts'
import type { Plane } from '../src/seamap/waterways.ts'
import { resetData, testPool } from './helpers/db.ts'

const plane = (lon0: number, lat0: number, unit = 46): Plane => {
  const [latM, lonM] = perDegree(lat0)
  return { unit, at: (lon, lat) => ({ x: ((lon - lon0) * lonM) / unit, y: ((lat0 - lat) * latM) / unit }), place: (x, y) => [lon0 + (x * unit) / lonM, lat0 - (y * unit) / latM] }
}

/** Shaped as vaarweginformatie.nl answers; made-up bridges and locks. */
const point = (lon: number, lat: number) => `POINT (${lon} ${lat})`
const square = (lon: number, lat: number) => `POLYGON ((${lon - 0.0002} ${lat - 0.0001}, ${lon + 0.0002} ${lat - 0.0001}, ${lon + 0.0002} ${lat + 0.0001}, ${lon - 0.0002} ${lat + 0.0001}, ${lon - 0.0002} ${lat - 0.0001}))`
const bridges = [
  { Id: 1, VinCode: 'x', Name: 'Dorpsbrug (Brug 12)', Geometry: point(5.5, 53), CanOpen: true, OperatingTimesId: 700, PhoneNumber: '0900 1', Condition: 'CONSTRUCTED' },
  { Id: 2, VinCode: 'x', Name: 'Hoge brug', Geometry: point(5.51, 53), CanOpen: false },
  { Id: 3, VinCode: 'x', Name: 'Oude brug', Geometry: point(5.52, 53), CanOpen: true, Condition: 'RUINED' },
  { Id: 4, Name: 'Brücke im Ausland', Geometry: point(7, 53), CanOpen: false },
]
const openings = [
  { Id: 11, ParentId: 1, ParentGeoType: 'bridge', Type: 'OPH', Geometry: point(5.5, 53), ClearanceHeightClosed: 1.25, Width: 8 },
  { Id: 12, ParentId: 1, ParentGeoType: 'bridge', Type: 'VST', Geometry: point(5.5002, 53), ClearanceHeightClosed: 2.5 },
  { Id: 13, ParentId: 2, ParentGeoType: 'bridge', Type: 'VST', Geometry: point(5.51, 53), ClearanceHeightClosed: 0 },
]
const locks = [
  { Id: 5, VinCode: 'x', Name: 'Oude sluis', Geometry: square(5.53, 53) },
  { Id: 6, VinCode: 'x', Name: 'Nieuwe sluis', Geometry: square(5.54, 53) },
]
const chambers = [
  { Id: 51, ParentId: 5, Geometry: square(5.53, 53), GateWidth: 6, Note: 'Puntdeuren.\nDe sluis wordt slechts in uitzonderingsgevallen bediend.' },
  { Id: 61, ParentId: 6, Geometry: square(5.54, 53), GateWidth: 9 },
  { Id: 62, ParentId: 6, Geometry: square(5.54, 53.0005), GateWidth: 9 },
]
const objects = objectsOf({ bridges, openings, locks, chambers })
const NOW = new Date('2026-12-25T12:00:00Z')
const at = (iso: string) => new Date(iso).getTime()
const notices = [
  { limitationCode: 'NOSERV', startDate: at('2026-08-11'), locationName: 'Dorpsbrug (in de N1) (Brug 12)', location: [{ lon: 5.5, lat: 53 }] },
  { limitationCode: 'OBSTRU', startDate: at('2026-12-01'), endDate: at('2027-03-01'), locationName: 'Noordkolk Nieuwe sluis', location: [{ lon: 5.54, lat: 53.0005 }] },
  { limitationCode: 'DELAY', startDate: at('2026-12-01'), locationName: 'Hoge brug', location: [{ lon: 5.51, lat: 53 }] },
]

describe('the Dutch register', () => {
  it('bridges with their openings: heights above the water, a height of 0 is none, no ruins and none from abroad', () => {
    expect(objects.map((o) => o.name)).toEqual(['Dorpsbrug (Brug 12)', 'Hoge brug', 'Oude sluis', 'Nieuwe sluis'])
    expect(objects[0]!.details).toMatchObject({ phone: '0900 1', opens: true, openings: [{ clearance: 1.25, opens: true, width: 8 }, { clearance: 2.5, opens: false }] })
    expect(objects[1]!.details.openings![0]!.clearance).toBeNull()
  })

  it('a bridge out of order stays one that opens, whatever the register says of it meanwhile (2026-12-27, Buitenhuizerbrug)', () => {
    const bridge = { Id: 7, VinCode: 'x', Name: 'Kapotte brug', Geometry: point(5.55, 53), CanOpen: false }
    const spans = [
      { Id: 71, ParentId: 7, ParentGeoType: 'bridge', Type: 'BC', Geometry: point(5.551, 53), ClearanceHeightClosed: 6.82 },
      { Id: 72, ParentId: 7, ParentGeoType: 'bridge', Type: 'VST', Geometry: point(5.5505, 53), ClearanceHeightClosed: 6.21 },
    ]
    const notice = { limitationCode: 'NOSERV', startDate: at('2026-02-05'), locationName: 'Doorvaartopening 1 (beweegbaar) Kapotte brug', location: [{ lon: 5.551, lat: 53 }] }
    const read = (raw: object[], list = spans) => objectsOf({ bridges: [bridge], openings: list, locks: [], chambers: [] }, noticesOf(raw))
    const [broken] = read([notice])
    expect(broken!.details).toMatchObject({ opens: true, openings: [{ ref: '71', opens: true }, { ref: '72', opens: false }] })
    // and the notice is told
    expect(placeNotices(noticesOf([notice]), [broken!])).toMatchObject([{ ref: 'bridge-7', part: '', effect: 'noService' }])
    // not worked any more, a notice of something else or elsewhere, a fixed one, one of unknown kind: fixed
    for (const raw of [[], [{ ...notice, limitationCode: 'OBSTRU' }], [{ ...notice, location: [{ lon: 5.56, lat: 53 }] }]]) expect(read(raw)[0]!.details.opens).toBe(false)
    expect(read([notice], [{ ...spans[1]!, Geometry: point(5.551, 53) }])[0]!.details.opens).toBe(false)
    expect(read([notice], [{ ...spans[0]!, Type: undefined as unknown as string }])[0]!.details.opens).toBe(false)
  })

  it('a chamber for small vessels, in the register\'s words', () => {
    expect(isForSmall('Puntdeuren. De Noordersluis is in principe bestemd voor het schutten van kleine schepen.')).toBe(true)
    expect(isForSmall('Na elke uitvaart staat de sluis bij aanbod van pleziervaart max 30 minuten open.')).toBe(false)
    expect(isForSmall(undefined)).toBe(false)
  })

  it('a lock not worked for passing boats, in the register\'s words; not one that only stops at a low level or in wind', () => {
    expect(objects.filter((o) => o.details.unused).map((o) => o.name)).toEqual(['Oude sluis'])
    expect(isUnused('Sluis wordt niet meer bediend')).toBe(true)
    expect(isUnused('Bij een waterstand van +0.45 m NAP en lager, wordt de sluis niet meer bediend.')).toBe(false)
    expect(isUnused('Draaideuren. Sluis staat altijd open. Buiten gebruik.')).toBe(false)
  })

  it('a lock that normally stands open, in the register\'s words', () => {
    for (const note of ['De sluis heeft geen schutfunctie meer en staat in de regel open.', 'Sluis staat (in het algemeen) open', 'Draaideuren.\nSluis staat altijd open.', 'Puntdeuren staan in de regel open']) expect(isOpen(note)).toBe(true)
    for (const note of [undefined, 'Schutlengte bij geopende brug: 80,0m', 'Na elke uitvaart staat de sluis bij aanbod van pleziervaart max 30 minuten open', 'Niet toegestaan om te schutten met open brug']) expect(isOpen(note)).toBe(false)
  })

  it('notices belong to the bridge, or to one chamber of a lock; a delay is no closure', () => {
    const rows = placeNotices(noticesOf(notices), objects)
    expect(rows.map(({ ref, part, effect }) => ({ ref, part, effect }))).toEqual([
      { ref: 'bridge-1', part: '', effect: 'noService' },
      { ref: 'lock-6', part: '62', effect: 'closed' },
    ])
    expect(closureOf([rows[0]!], 1, NOW)).toMatchObject({ effect: 'noService', until: null })
    // the other chamber is open; with both closed the lock is, until the first opens again
    expect(closureOf([rows[1]!], 2, NOW)).toBeNull()
    const other = { ...rows[1]!, part: '61', until: new Date('2027-01-10') }
    expect(closureOf([rows[1]!, other], 2, NOW)).toMatchObject({ until: new Date('2027-01-10') })
  })
})

describe('together with the map', () => {
  const mapped = (lon: number, lat: number, name: string | null, details: Partial<BridgeDetails> = {}): Candidate => ({
    kind: 'bridge', osmId: 77, name, geometry: { type: 'Point', coordinates: [lon, lat] },
    details: { category: 'bascule', opens: true, clearance: 9, clearanceOpen: null, width: null, vhf: '18', openingHours: null, note: null, osmType: 'node', ...details },
  })

  it('a bridge in both is one: the register\'s height, the map\'s VHF channel and object', () => {
    const all = withRegister([mapped(5.5001, 53, 'Dorpsbrug'), mapped(5.6, 53, 'Elders')], new Listed(objects))
    const own = all.filter((c) => c.name?.startsWith('Dorpsbrug'))
    expect(own).toHaveLength(2)
    expect(own[0]).toMatchObject({ osmId: 77, details: { clearance: 1.25, opens: true, vhf: '18', category: 'bascule', osmType: 'node', phone: '0900 1' } })
    expect(own[1]!.osmId).toBeNull()
    expect(all.some((c) => c.name === 'Elders')).toBe(true)
    // locks the map does not have
    expect(all.filter((c) => c.kind === 'lock').map((c) => c.name)).toEqual(['Oude sluis', 'Nieuwe sluis', 'Nieuwe sluis'])
  })

  it('two bridges of the register side by side stay two, openings of one are one', () => {
    const found = (ref: string, along: number, opens: boolean, clearance: number): Found => ({
      kind: 'bridge', osmId: null, name: ref, geometry: {}, off: 5, along, position: { latitude: 53 + along / 111_320, longitude: 5.5 },
      details: { category: null, opens, clearance, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, osmType: null, register: { source: 'nl', ref, parts: 1 } },
    })
    expect(groupFound([found('a', 0, true, 2), found('a', 15, false, 3), found('b', 25, true, 2)]).map((f) => f.name)).toEqual(['a', 'b'])
  })

  it('a road\'s two carriageways are one bridge, the lower one counts, whichever way the line goes (2026-12-26, Den Oever)', () => {
    const found = (ref: string, name: string, along: number, opens: boolean, clearance: number, osmId: number | null = null): Found => ({
      kind: 'bridge', osmId, name, geometry: {}, off: 5, along, position: { latitude: 53 + along / 111_320, longitude: 5.5 },
      details: { category: null, opens, clearance, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, osmType: osmId ? 'way' : null, register: { source: 'nl', ref, parts: 2 } },
    })
    const a = found('a', 'Brug in de A7 Den Oever', 54, true, 1.4)
    const b = found('b', 'Brug in de A7 Den Oever (b)', 0, true, 1.3, 77)
    for (const list of [[a, b], [b, a]]) {
      const [one, ...none] = joinCarriageways(list)
      expect(none).toEqual([])
      expect(one).toMatchObject({ name: 'Brug in de A7 Den Oever', osmId: 77, along: 54, details: { clearance: 1.3, osmType: 'way', register: { ref: 'a', parts: 2, others: [{ ref: 'b', parts: 2 }] } } })
    }
    expect(joinCarriageways([found('n', 'A6 (noord)', 0, false, 5), found('z', 'A6 (zuid)', 30, false, 5)]).map((f) => f.name)).toEqual(['A6'])
    // another name, one that opens beside a fixed one, too far apart
    expect(joinCarriageways([a, found('c', 'Metrobrug', 60, true, 1)])).toHaveLength(2)
    expect(joinCarriageways([a, found('c', 'Brug in de A7 Den Oever (c)', 60, false, 1)])).toHaveLength(2)
    expect(joinCarriageways([a, found('c', 'Brug in de A7 Den Oever (c)', 254, true, 1)])).toHaveLength(2)
  })

  it('the line passes a fixed span: the one that opens counts, and how far beside it is; else the highest near the line', () => {
    const wide = (openings: object[]) => new Listed([{ ...objects[0]!, details: { ...objects[0]!.details, openings: openings as Opening[] } }])
    const span = (lon: number, opens: boolean, clearance: number) => ({ ref: String(lon), at: [lon, 53], opens, clearance, clearanceOpen: null, width: 18 })
    const under = (openings: object[]) =>
      bridgeFromRegister(
        { kind: 'bridge', osmId: null, name: 'Dorpsbrug', geometry: {}, off: 3, along: 0, position: { latitude: 53, longitude: 5.5 }, details: { category: 'fixed', opens: false, clearance: 7, clearanceOpen: null, width: 97, vhf: null, openingHours: null, note: null, osmType: null, register: { source: 'nl', ref: 'bridge-1', parts: 1 } } },
        wide(openings),
      ).details
    // 0.00149° are about 100 m
    expect(under([span(5.5, false, 8.9), span(5.50149, true, 8.1)])).toMatchObject({ opens: true, category: 'opening', clearance: 8.1, fixedClearance: 8.9, openingAside: 100 })
    expect(under([span(5.5, false, 7), span(5.5005, false, 9), span(5.502, false, 12)])).toMatchObject({ opens: false, clearance: 9 })
  })

  it('without a register nothing changes', () => {
    const own = [mapped(5.5, 53, 'Dorpsbrug')]
    expect(withRegister(own, new Listed([]))).toBe(own)
  })
})

describe('the server\'s copy', () => {
  let pool: Pool
  beforeAll(async () => {
    pool = await testPool()
  })
  beforeEach(async () => {
    await resetData(pool)
  })
  afterAll(async () => {
    await pool.end()
  })

  const radio = [{ Id: 90, ParentId: 1, ParentGeoType: 'bridge', VhfChannels: ['20'] }, { Id: 91, ParentId: 1, ParentGeoType: 'berth', VhfChannels: ['9'] }]
  const day = { OperatingTimes: [{ FromTime: '06:00', ToTime: '22:00' }] }
  const times = [{ Id: 700, NormalSchedules: [{ From: '--01-01', Mon: day, Tue: day, Wed: day, Thu: day, Fri: day, Sat: day, Sun: day }], HolidaySchedules: [], ExceptionSchedules: [] }]
  const asked: string[] = []
  const get = (async (url: string) => {
    asked.push(url)
    const list = { bridge: bridges, opening: openings, lock: locks, chamber: chambers, radiocallinpoint: radio, operatingtimes: times }[/\/(\w+)\?/.exec(url)?.[1] ?? '']
    const body = url.endsWith('geogeneration') ? { GeoGeneration: 7 } : url.includes('/nts/') ? notices : { TotalCount: list!.length, Result: list }
    return new Response(JSON.stringify(body))
  }) as unknown as typeof fetch
  const route = async (lon: number) => {
    const boat = await upsertBoat(pool, 'urn:mrn:signalk:uuid:c0d79334-4e25-4245-8892-54e8ccc8021d')
    await pool.query(
      `INSERT INTO planned_routes (boat_id, geom, point_count, distance_m, start_position, end_position, source, geom_hash, features_checked_at)
       SELECT $1, g, 2, 1000, ST_StartPoint(g::geometry), ST_EndPoint(g::geometry), 'file', md5($2), now() FROM (SELECT ST_GeogFromText($2) AS g) x`,
      [boat.id, `LINESTRING(${lon} 53, ${lon + 0.05} 53)`],
    )
  }
  const checked = async () => (await pool.query('SELECT 1 FROM planned_routes WHERE features_checked_at IS NOT NULL')).rowCount

  it('is fetched only for a country with a route, the closures every hour, the bridges once a week', async () => {
    const registers = new WaterwayRegisters(pool, [netherlands('http://register', get)])
    const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000)
    await route(12)
    await registers.refresh(NOW)
    expect(asked).toEqual([])
    await route(5.48)
    await registers.refresh(NOW)
    expect(await objectsIn(pool, [5, 52, 6, 54])).toHaveLength(4)
    expect((await objectsIn(pool, [5, 52, 6, 54])).map((o) => [o.ref, o.details.vhf, o.details.hours])).toContainEqual(['bridge-1', '20', '700'])
    expect((await pool.query('SELECT ref, zone FROM waterway_schedules')).rows).toEqual([{ ref: '700', zone: 'Europe/Amsterdam' }])
    // the route past the new bridges is looked at again, the other is not
    expect(await checked()).toBe(1)
    const first = asked.length
    await registers.refresh(hours(0.5))
    expect(asked).toHaveLength(first)
    await registers.refresh(hours(1))
    expect(asked.slice(first).every((u) => u.includes('/nts/'))).toBe(true)
    await registers.refresh(hours(24 * 7))
    expect(asked.some((u, i) => i > first && u.endsWith('geogeneration'))).toBe(true)
    // as migration 0072 sets it: read again at once
    await pool.query("UPDATE waterway_sources SET objects_at = 'epoch'")
    const again = asked.length
    await registers.refresh(hours(24 * 7 + 0.1))
    expect(asked.slice(again).some((u) => u.endsWith('geogeneration'))).toBe(true)

    const closures = await closuresOf(pool, [{ source: 'nl', ref: 'bridge-1' }], hours(24 * 7))
    expect(closures.get('nl:bridge-1')).toMatchObject([{ effect: 'noService', until: null }])
    // not renewed for days: says nothing any more
    expect((await closuresOf(pool, [{ source: 'nl', ref: 'bridge-1' }], hours(24 * 12))).size).toBe(0)
  })

  it('a register that suddenly has hardly any bridges is not believed', async () => {
    await storeObjects(pool, 'nl', objects, NOW)
    await expect(storeObjects(pool, 'nl', objects.slice(0, 1), NOW)).rejects.toThrow('only 1 objects')
    expect(await objectsIn(pool, [5, 52, 6, 54])).toHaveLength(4)
  })

  it('for a suggested route: what is out of service now, unless it is back before the boat can be there (0.37)', async () => {
    await storeObjects(pool, 'nl', objects, NOW)
    const closed = (ref: string, from: string, until: string | null) => ({ source: 'nl', ref, part: '', effect: 'noService' as const, from: new Date(from), until: until ? new Date(until) : null })
    await storeClosures(pool, 'nl', [closed('bridge-1', '2026-08-11', null), closed('bridge-2', '2026-12-26', null), closed('lock-6', '2026-12-25', '2026-12-25T15:00:00Z')], NOW)
    const out = async (lon: number) => (await listingsIn(pool, [5, 52, 6, 54], [lon, 53], 2.5, NOW)).filter((o) => o.closure).map((o) => o.name)
    expect(await out(5.5)).toEqual(['Dorpsbrug (Brug 12)', 'Nieuwe sluis'])
    // 36 km from the lock: four hours, and it is worked again in three
    expect(await out(5)).toEqual(['Dorpsbrug (Brug 12)'])
  })
})

describe('in the search for a route', () => {
  it('a lock that normally stands open costs nothing and is not counted, also where the map draws it', () => {
    const on = plane(5.54, 53)
    const drawn: Candidate = { kind: 'lock', osmId: null, name: null, details: {}, geometry: { type: 'Polygon', coordinates: [objects[3]!.details.chambers![0]!.ring] } }
    const lockAt = (open: boolean, mapped: boolean) => {
      const passages = new Passages(on, 17, { register: [{ ...objects[3]!, details: { ...objects[3]!.details, open } }] })
      if (mapped) passages.add([drawn], 14)
      const { x, y } = on.at(5.54, 53)
      return passages.lockAt(x, y)?.open
    }
    expect([lockAt(true, false), lockAt(true, true), lockAt(false, true)]).toEqual([true, true, false])
  })

  it('knows the register\'s bridges, not the map\'s of the same place, and leaves out a lock not worked', () => {
    const passages = new Passages(plane(5.5, 53), 17, { register: objects, beam: 3.8 })
    passages.add([{ kind: 'bridge', osmId: 1, name: null, geometry: { type: 'Point', coordinates: [5.5, 53] }, details: { opens: false, clearance: 1 } as BridgeDetails }], 14)
    expect(passages.bridges.map((b) => [b.name, b.verdict])).toEqual([
      ['Dorpsbrug (Brug 12)', 'mustOpen'],
      ['Dorpsbrug (Brug 12)', 'tooLow'],
      ['Hoge brug', 'unknown'],
    ])
  })
})
