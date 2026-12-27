import type { Holiday, Hours, Schedule, Slot } from './hours.ts'
import { metresApart, type Chamber, type Notice, type Opening, type RegisterObject, type RegisterSource } from './register.ts'

/**
 * Rijkswaterstaat's Fairway Information Services (vaarweginformatie.nl): bridges with their openings, locks with their
 * chambers, their opening times and VHF channels, and the notices to skippers that put one out of service. No key.
 */
export const NETHERLANDS_URL = 'https://www.vaarweginformatie.nl'
const PAGE = 500
const TIMEOUT_MS = 60_000
/** Kinds of openings that do not move: fixed, and covered over. */
const FIXED = new Set(['VST', 'OKW'])
/** A notice is on an opening or bridge this near its place (m). */
const NOTICED_M = 30
/** Not there (yet, or any more). */
const ABSENT = new Set(['RUINED', 'PLANNED_CONSTRUCTION', 'UNDER_CONSTRUCTION', 'REMOVED'])
/** The register's own words, sentence by sentence, for a lock that is no way through; a condition (wind, level) is none. */
const UNUSED = /uitzonderingsgeval|niet meer bediend|buiten gebruik/i
const CONDITION = /\b(bij|vanaf|indien|tijdens|waterstand|windkracht)\b/i
const STANDS_OPEN = /staat .*open/i
/** Gates that are open but in a flood or the like ("in de regel", "in het algemeen"); not open for a while after a locking. */
const NORMALLY_OPEN = /\bsta(at|an)\b.*\b(normaal|permanent|altijd|regel|algemeen)\b.*\bopen\b/i

interface Raw {
  Id: number
  Name?: string
  Geometry?: string
  VinCode?: string
  Condition?: string
  Note?: string
  PhoneNumber?: string
  CanOpen?: boolean
  ParentId?: number
  ParentGeoType?: string
  OperatingTimesId?: number
  VhfChannels?: string[]
  Type?: string
  Width?: number
  GateWidth?: number
  ClearanceHeightClosed?: number
  ClearanceHeightOpened?: number
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits
const text = (v: string | undefined): string | null => v?.replace(/\s+/g, ' ').trim().slice(0, 300) || null
const metres = (v: number | undefined): number | null => (typeof v === 'number' && v > 0 && v < 100 ? round(v, 2) : null)

/** The places of a WKT geometry; of a polygon its first ring. */
function placesOf(wkt: string | undefined): [number, number][] {
  const first = wkt?.split(')')[0] ?? ''
  return [...first.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [round(Number(m[1]), 6), round(Number(m[2]), 6)])
}

function middle(places: [number, number][]): [number, number] | null {
  if (!places.length) return null
  const [w, e] = [Math.min(...places.map((p) => p[0])), Math.max(...places.map((p) => p[0]))]
  const [s, n] = [Math.min(...places.map((p) => p[1])), Math.max(...places.map((p) => p[1]))]
  return [round((w + e) / 2, 6), round((s + n) / 2, 6)]
}

export function isUnused(...notes: (string | undefined)[]): boolean {
  if (notes.some((n) => n && STANDS_OPEN.test(n))) return false
  return notes.some((n) => (n ?? '').split(/\.(?!\d)|\n/).some((sentence) => UNUSED.test(sentence) && !CONDITION.test(sentence)))
}

/** "De Noordersluis is in principe bestemd voor het schutten van kleine schepen" */
export const isForSmall = (note: string | undefined): boolean => /\bbestemd voor\b[^.\n]*\b(kleine (schepen|vaartuigen)|kleine scheepvaart|(plezier|recreatie)vaart)/i.test(note ?? '')

export const isOpen = (note: string | undefined): boolean => (note ?? '').split(/\.(?!\d)|\n/).some((sentence) => NORMALLY_OPEN.test(sentence))

/**
 * The register's lists as this server keeps them. Dutch ones only: the others have no VIN code and few details.
 * `notices`: those under way. While a bridge is out of order the register may say that it cannot open (2026-12-27, the
 * Buitenhuizerbrug, for months): one that is made to move and has a notice of no service opens and is out of service, not fixed.
 */
export function objectsOf(raw: { bridges: Raw[]; openings: Raw[]; locks: Raw[]; chambers: Raw[]; radio?: Raw[] }, notices: Pick<Notice, 'effect' | 'places'>[] = []): RegisterObject[] {
  const idle = notices.filter((n) => n.effect === 'noService').flatMap((n) => n.places)
  const noticed = (at: [number, number]) => idle.some((p) => metresApart(p, at) <= NOTICED_M)
  const byParent = (list: Raw[]) => {
    const found = new Map<number, Raw[]>()
    for (const r of list) if (r.ParentId !== undefined && !ABSENT.has(r.Condition ?? '')) found.set(r.ParentId, [...(found.get(r.ParentId) ?? []), r])
    return found
  }
  const openings = byParent(raw.openings.filter((o) => o.ParentGeoType === 'bridge'))
  const chambers = byParent(raw.chambers)
  const channels = new Map<string, string>((raw.radio ?? []).flatMap((r) => (r.VhfChannels?.length ? [[`${r.ParentGeoType}-${r.ParentId}`, r.VhfChannels.join(', ')] as const] : [])))
  const more = (ref: string, r: Raw) => {
    const vhf = channels.get(ref)
    return { ...(vhf ? { vhf } : {}), ...(r.OperatingTimesId ? { hours: String(r.OperatingTimesId) } : {}) }
  }
  const out: RegisterObject[] = []
  for (const b of raw.bridges) {
    const position = middle(placesOf(b.Geometry))
    if (!b.VinCode || !position || ABSENT.has(b.Condition ?? '')) continue
    const own = openings.get(b.Id) ?? []
    const list: Opening[] = own.map((o) => {
      const at = middle(placesOf(o.Geometry)) ?? position
      return {
        ref: String(o.Id),
        at,
        clearance: metres(o.ClearanceHeightClosed),
        clearanceOpen: metres(o.ClearanceHeightOpened),
        width: metres(o.Width),
        // one that was made to move and is not worked any more is fixed; its kind has to be known where only a notice speaks for it
        opens: !FIXED.has(o.Type ?? '') && (b.CanOpen !== false || (!!o.Type && (noticed(at) || noticed(position)))),
      }
    })
    out.push({
      source: 'nl', ref: `bridge-${b.Id}`, kind: 'bridge', name: text(b.Name), position,
      details: { ...more(`bridge-${b.Id}`, b), phone: text(b.PhoneNumber), note: text([b.Note, ...own.filter((o) => own.length === 1 || !FIXED.has(o.Type ?? '')).map((o) => o.Note)].filter(Boolean).join(' ')), opens: b.CanOpen === true || (b.CanOpen === false && list.some((o) => o.opens)), openings: list },
    })
  }
  for (const l of raw.locks) {
    const position = middle(placesOf(l.Geometry))
    if (!l.VinCode || !position || ABSENT.has(l.Condition ?? '')) continue
    const own = chambers.get(l.Id) ?? []
    const list: Chamber[] = own.flatMap((c) => {
      const ring = placesOf(c.Geometry)
      const at = middle(ring)
      return at ? [{ ref: String(c.Id), at, ring, gateWidth: metres(c.GateWidth), ...(isForSmall(c.Note) ? { small: true } : {}) }] : []
    })
    const open = isOpen(l.Note) || (own.length > 0 && own.every((c) => isOpen(c.Note)))
    const unused = isUnused(l.Note) || (own.length > 0 && own.every((c) => isUnused(c.Note)))
    out.push({
      source: 'nl', ref: `lock-${l.Id}`, kind: 'lock', name: text(l.Name), position,
      details: { ...more(`lock-${l.Id}`, l), phone: text(l.PhoneNumber), note: text([l.Note, ...(own.length === 1 ? [own[0]!.Note] : [])].filter(Boolean).join(' ')), chambers: list, ...(unused ? { unused } : {}), ...(open ? { open } : {}) },
    })
  }
  return out
}

interface RawTimes {
  OperatingTimes?: { FromTime: string; ToTime: string; Recommendation?: string; Note?: string }[]
}
export interface RawSchedule {
  Id: number
  NormalSchedules?: ({ From: string } & { [day in (typeof DAYS)[number]]?: RawTimes })[]
  HolidaySchedules?: (RawTimes & { Holiday: string; OffsetDays?: number })[]
  ExceptionSchedules?: (RawTimes & { ValidOnDay?: string })[]
}
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const HOLIDAYS = new Set<string>(['NEW_YEAR', 'GOOD_FRIDAY', 'EASTER', 'KINGS_DAY', 'LIBERATION_DAY', 'ASCENSION', 'PENTECOST', 'CHRISTMAS'] satisfies Holiday[])
/**
 * What the register's codes mean for a leisure boat, by the words its own page has for them ("Alleen op afroep", "Uitsluitend voor beroepsvaart"
 * …); null: not worked for it. Those for one direction count as worked: which way that is, is not said. Another code: the times are not known.
 */
const HOW: Record<string, Slot[2] | null> = {
  GEEN: null, BERP: null, BVAF: null, BSCH: null,
  VERZ: 'call', FACO: 'call',
  ZELF: 'yes', RECR: 'yes', KONV: 'yes', OPEN: 'yes', ETAA: 'yes',
  KAN: 'yes', ZUID: 'yes', HAR: 'yes', STDU: 'yes', AFVT: 'yes', OPVT: 'yes', AFSC: 'yes', OPSC: 'yes',
}
/** The same said in words. */
const NO_SERVICE = /^geen bediening/i

/** The opening times as this server keeps them; without those that have none, or say something not known here. */
export function schedulesOf(raw: RawSchedule[]): Schedule[] {
  return raw.flatMap((s) => {
    let known = true
    const slots = (t: RawTimes | undefined): Slot[] =>
      (t?.OperatingTimes ?? []).flatMap((o): Slot[] => {
        const how = o.Recommendation === undefined ? 'yes' : HOW[o.Recommendation]
        const [from, to] = [o.FromTime, o.ToTime].map((v) => (/^\d\d:\d\d$/.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : NaN)) as [number, number]
        if (how === undefined || Number.isNaN(from + to)) known = false
        if (!how || NO_SERVICE.test(o.Note ?? '') || from === to) return []
        // "23:59" is the day's end, and an end before the beginning is the next day's
        return [[from, to === 1439 ? 1440 : to < from ? to + 1440 : to, how]]
      })
    const day = (v: string | undefined) => /^(?:--|(\d{4})-)(\d\d-\d\d)$/.exec(v ?? '')?.slice(1).filter(Boolean).join('-')
    const hours: Hours = {
      seasons: (s.NormalSchedules ?? []).flatMap((n) => {
        const from = day(n.From)
        return from ? [{ from, days: DAYS.map((d) => slots(n[d])) }] : []
      }),
      holidays: (s.HolidaySchedules ?? []).flatMap((h) => (HOLIDAYS.has(h.Holiday) && h.OperatingTimes?.length ? [{ day: h.Holiday as Holiday, offset: h.OffsetDays ?? 0, slots: slots(h) }] : [])),
      dates: (s.ExceptionSchedules ?? []).flatMap((e) => {
        const on = day(e.ValidOnDay)
        return on && e.OperatingTimes?.length ? [{ day: on, slots: slots(e) }] : []
      }),
    }
    return known && hours.seasons.length ? [{ ref: String(s.Id), zone: 'Europe/Amsterdam', hours }] : []
  })
}

interface RawNotice {
  limitationCode?: string
  startDate?: number
  endDate?: number
  locationName?: string
  location?: { lat: number; lon: number }[]
}

const EFFECT: Record<string, Notice['effect']> = { NOSERV: 'noService', OBSTRU: 'closed' }

export const noticesOf = (raw: RawNotice[]): Notice[] =>
  raw.flatMap((n) => {
    const effect = EFFECT[n.limitationCode ?? '']
    if (!effect || !n.startDate || !n.location?.length) return []
    return [{ effect, from: new Date(n.startDate), until: n.endDate ? new Date(n.endDate) : null, name: text(n.locationName), places: n.location.map((p): [number, number] => [p.lon, p.lat]) }]
  })

export function netherlands(url = NETHERLANDS_URL, get: typeof fetch = fetch): RegisterSource {
  const json = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
    const limit = AbortSignal.timeout(TIMEOUT_MS)
    const res = await get(`${url}${path}`, { signal: signal ? AbortSignal.any([signal, limit]) : limit, headers: { accept: 'application/json' } })
    if (!res.ok) throw new Error(`waterway register answered ${res.status}`)
    return (await res.json()) as T
  }
  /** All pages of a list, one after the other. */
  const all = async (generation: number, type: string, signal?: AbortSignal): Promise<Raw[]> => {
    const out: Raw[] = []
    for (;;) {
      const page = await json<{ TotalCount: number; Result: Raw[] }>(`/wfswms/dataservice/1.4/${generation}/${type}?offset=${out.length}&count=${PAGE}`, signal)
      out.push(...page.Result)
      if (!page.Result.length || out.length >= page.TotalCount) return out
    }
  }
  const notices = async (from: Date, until: Date, signal?: AbortSignal): Promise<Notice[]> => {
    const query = `ntsTypes=FTM&validFrom=${from.getTime()}&validUntil=${until.getTime()}&limitationGroup=BLOCKED`
    return noticesOf(await json<RawNotice[]>(`/frp/api/messages/nts/summaries?${query}`, signal))
  }
  return {
    id: 'nl',
    bounds: [3.2, 50.7, 7.3, 53.8],
    async objects(signal) {
      const { GeoGeneration: generation } = await json<{ GeoGeneration: number }>('/wfswms/dataservice/1.4/geogeneration', signal)
      const [bridges, openings, locks, chambers, radio] = await Promise.all(['bridge', 'opening', 'lock', 'chamber', 'radiocallinpoint'].map((type) => all(generation, type, signal)))
      const now = new Date()
      // undocumented (docs/layout.md): without it the bridges are as the lists say
      const begun = (await notices(now, new Date(now.getTime() + 86_400_000), signal).catch(() => [])).filter((n) => n.from <= now)
      return objectsOf({ bridges: bridges!, openings: openings!, locks: locks!, chambers: chambers!, radio: radio! }, begun)
    },
    async schedules(signal) {
      const { GeoGeneration: generation } = await json<{ GeoGeneration: number }>('/wfswms/dataservice/1.4/geogeneration', signal)
      return schedulesOf((await all(generation, 'operatingtimes', signal)) as unknown as RawSchedule[])
    },
    notices,
  }
}
