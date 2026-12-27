import type { BridgeDetails, Candidate, Found, LockDetails } from '../seamap/features.ts'
import { keyOf, metresApart, Nearby, partsOf, plainName, type RegisterObject } from './register.ts'

/**
 * A register's bridges and locks together with OpenStreetMap's (seamap/features.ts), for "On the way" and for suggested
 * routes: where both have a bridge the register's counts, for it knows the height and whether it opens; OpenStreetMap fills in
 * what the register lacks (VHF channel, opening hours, the object to link to). A lock keeps the map's outline.
 */
/** One bridge in both: this near each other (m), or this near and of the same name. */
const SAME_M = 40
const SAME_NAMED_M = 300
/** A lock of the register at one of the map's: a chamber's middle this near (m). */
const SAME_LOCK_M = 100
/** Spans the line may as well pass under (m); one that opens further beside than `ASIDE_M` is said to be. */
const SPAN_M = 60
const ASIDE_M = 30
/** Bridges of one name but for its brackets, this near each other (m): one for each carriageway of a road. */
const CARRIAGEWAYS_M = 100

const placesOf = (c: unknown): [number, number][] => (Array.isArray(c) ? (typeof c[0] === 'number' ? [c as [number, number]] : c.flatMap(placesOf)) : [])
const geometryPlaces = (g: object) => placesOf((g as { coordinates?: unknown }).coordinates)

/** Places along a line at most `SAME_M` / 2 apart, so that a long one is found by any part of it. */
function along(places: [number, number][]): [number, number][] {
  const out = places.slice(0, 1)
  for (let k = 1; k < places.length; k++) {
    const [a, b] = [places[k - 1]!, places[k]!]
    const parts = Math.min(200, Math.ceil(metresApart(a, b) / (SAME_M / 2)))
    for (let i = 1; i <= parts; i++) out.push([a[0] + ((b[0] - a[0]) * i) / parts, a[1] + ((b[1] - a[1]) * i) / parts])
  }
  return out
}

export class Listed {
  readonly #bridges = new Nearby<RegisterObject>()
  readonly #locks = new Nearby<RegisterObject>()
  readonly objects: RegisterObject[]

  constructor(objects: RegisterObject[]) {
    this.objects = objects
    for (const o of objects) {
      if (o.kind === 'lock') for (const at of [...(o.details.chambers ?? []).map((c) => c.at), o.position]) this.#locks.add(at, o)
      else for (const at of [...(o.details.openings ?? []).map((p) => p.at), o.position]) this.#bridges.add(at, o)
    }
  }

  /** The register's bridge that one of the map's is. */
  bridge(c: Pick<Candidate, 'name' | 'geometry'>): RegisterObject | undefined {
    if (!this.objects.length) return undefined
    const name = c.name ? plainName(c.name) : ''
    let best: { item: RegisterObject; off: number } | undefined
    for (const at of along(geometryPlaces(c.geometry))) {
      for (const f of this.#bridges.near(at, name ? SAME_NAMED_M : SAME_M)) {
        if (f.off > SAME_M && plainName(f.item.name ?? '') !== name) continue
        if (!best || f.off < best.off) best = f
      }
    }
    return best?.item
  }

  lock(at: number[]): RegisterObject | undefined {
    return this.#locks.near(at, SAME_LOCK_M)[0]?.item
  }
}

/** A register's bridge as the map would have it: one for each opening. */
export function bridgeCandidates(o: RegisterObject): (Candidate & { details: BridgeDetails })[] {
  const { openings = [], opens = null, note, phone, vhf = null } = o.details
  const list = openings.length ? openings : [{ ref: '', at: o.position, clearance: null, clearanceOpen: null, width: null, opens }]
  return list.map((p) => ({
    kind: 'bridge',
    osmId: null,
    name: o.name,
    geometry: { type: 'Point', coordinates: p.at },
    details: {
      category: p.opens === false ? 'fixed' : p.opens ? 'opening' : null,
      opens: p.opens,
      clearance: p.clearance,
      clearanceOpen: p.clearanceOpen,
      width: p.width,
      vhf,
      openingHours: null,
      note,
      osmType: null,
      phone,
      register: { source: o.source, ref: o.ref, parts: partsOf(o).length },
    },
  }))
}

/** The map's bridges and locks with the register's in place of those both have. */
export function withRegister(mapped: Candidate[], listed: Listed): Candidate[] {
  if (!listed.objects.length) return mapped
  const twins = new Map<string, Candidate[]>()
  const locks: [number, number][] = []
  const out: Candidate[] = []
  for (const c of mapped) {
    if (c.kind === 'lock') locks.push(...geometryPlaces(c.geometry))
    const o = c.kind === 'bridge' ? listed.bridge(c) : undefined
    if (o) twins.set(keyOf(o), [...(twins.get(keyOf(o)) ?? []), c])
    else out.push(c)
  }
  const mappedLocks = new Nearby<true>()
  for (const at of locks) mappedLocks.add(at, true)
  for (const o of listed.objects) {
    if (o.kind === 'lock') {
      const chambers = o.details.chambers ?? []
      if (chambers.some((c) => mappedLocks.near(c.at, SAME_LOCK_M).length)) continue
      for (const c of chambers) if (c.ring.length > 3) out.push({ kind: 'lock', osmId: null, name: o.name, details: {}, geometry: { type: 'Polygon', coordinates: [c.ring] } })
      continue
    }
    const own = bridgeCandidates(o)
    const known = twins.get(keyOf(o)) ?? []
    const first = <K extends 'vhf' | 'openingHours'>(k: K) => known.map((c) => (c.details as BridgeDetails)[k]).find((v) => v) ?? null
    // a category that fits: "bascule" says more than "opening"
    const kind = known.map((c) => c.details as BridgeDetails).find((d) => d.opens === true && d.category)?.category
    const linked = known.find((c) => c.osmId !== null)
    own.forEach((c, k) => {
      c.details.vhf ??= first('vhf')
      c.details.openingHours = first('openingHours')
      if (c.details.opens && kind) c.details.category = kind
      // once: features of one OpenStreetMap object count as the same
      if (k === 0 && linked) {
        c.osmId = linked.osmId
        c.details.osmType = (linked.details as BridgeDetails).osmType
      }
    })
    out.push(...own)
  }
  return out
}

/**
 * A bridge on the way as a boat takes it: where the line passes a fixed span, the one that opens counts, however far beside, for
 * all of them are one bridge (owner, 2026-12-25: the Schellingwouderbrug opens 65 m beside its wide fixed span); without one
 * the highest fixed span near the line.
 */
export function bridgeFromRegister(found: Found, listed: Listed): Found {
  const d = found.details as BridgeDetails
  const o = d.register && listed.objects.find((b) => b.ref === d.register!.ref && b.source === d.register!.source)
  if (!o) return found
  const here = [found.position.longitude, found.position.latitude]
  const spans = (o.details.openings ?? []).map((p) => ({ ...p, off: metresApart(p.at, here) }))
  const fixed = spans.filter((p) => !p.opens && p.off <= SPAN_M).sort((a, b) => (b.clearance ?? 0) - (a.clearance ?? 0))[0]
  const moves = spans.filter((p) => p.opens).sort((a, b) => a.off - b.off)[0]
  const span = moves ?? fixed
  if (!span) return found
  const category = moves ? (d.category && d.category !== 'fixed' ? d.category : 'opening') : 'fixed'
  return {
    ...found,
    details: {
      ...d, category, opens: span.opens, clearance: span.clearance, clearanceOpen: span.clearanceOpen, width: span.width,
      ...(moves && fixed ? { fixedClearance: fixed.clearance, ...(moves.off > ASIDE_M ? { openingAside: Math.round(moves.off) } : {}) } : {}),
    },
  }
}

/** Each carriageway's bridge may be one of its own in a register: one name but for its brackets, near, and both open or neither does. */
function sameCrossing(a: Found, b: Found): boolean {
  const [d, e] = [a.details as BridgeDetails, b.details as BridgeDetails]
  if (!d.register || d.register.source !== e.register?.source || d.opens !== e.opens) return false
  const name = plainName(a.name ?? '')
  return name !== '' && name === plainName(b.name ?? '') && metresApart([a.position.longitude, a.position.latitude], [b.position.longitude, b.position.latitude]) <= CARRIAGEWAYS_M
}

const withoutBrackets = (name: string) => name.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()

/** The smallest known. */
const least = (values: (number | null | undefined)[]): number | null => values.reduce<number | null>((a, b) => (b == null ? a : a === null ? b : Math.min(a, b)), null)

/**
 * The bridges of a road's carriageways as the one a skipper sees (2026-12-26, "Brug in de A7 Den Oever" and "… (b)" came as two).
 * A boat passes them all, so the lowest and narrowest count, and each can be out of service (`register.others`). The entry
 * is the same one whichever way the line goes (corrections match by its place): the name without brackets, else the first in the register.
 */
export function joinCarriageways(found: Found[]): Found[] {
  const groups: Found[][] = []
  for (const f of found) {
    const group = f.kind === 'bridge' ? groups.find((g) => g.some((m) => m.kind === 'bridge' && sameCrossing(m, f))) : undefined
    if (group) group.push(f)
    else groups.push([f])
  }
  return groups.map((g) => {
    if (g.length === 1) return g[0]!
    const bracketed = (f: Found) => Number(f.name!.includes('('))
    const ref = (f: Found) => (f.details as BridgeDetails).register!
    const [first, ...rest] = [...g].sort((a, b) => bracketed(a) - bracketed(b) || (ref(a).ref < ref(b).ref ? -1 : 1)) as [Found, ...Found[]]
    const all = [first, ...rest].map((f) => f.details as BridgeDetails)
    const known = <K extends keyof BridgeDetails>(k: K) => all.map((d) => d[k]).find((v) => v != null) ?? null
    const { fixedClearance: _, openingAside: __, ...own } = all[0]!
    const linked = [first, ...rest].find((f) => f.osmId !== null)
    const aside = all.flatMap((d) => d.openingAside ?? [])
    return {
      ...first,
      name: withoutBrackets(first.name!) || first.name,
      osmId: linked?.osmId ?? null,
      details: {
        ...own,
        clearance: least(all.map((d) => d.clearance)),
        clearanceOpen: least(all.map((d) => d.clearanceOpen)),
        width: least(all.map((d) => d.width)),
        vhf: known('vhf'), openingHours: known('openingHours'), note: known('note'), phone: known('phone'),
        osmType: linked ? (linked.details as BridgeDetails).osmType : null,
        // no need to wait only where each has a fixed span
        ...(all.every((d) => d.fixedClearance != null) ? { fixedClearance: least(all.map((d) => d.fixedClearance)) } : {}),
        ...(aside.length ? { openingAside: Math.max(...aside) } : {}),
        register: { ...ref(first), others: rest.map(ref) },
      },
    }
  })
}

/** The register's name, phone number and note for a lock on the way. */
export function lockFromRegister(found: Found, listed: Listed): Found {
  if (found.kind !== 'lock') return found
  const { anchor } = found.details as LockDetails
  const o = listed.lock(anchor ?? [found.position.longitude, found.position.latitude])
  if (!o) return found
  const { phone, note, unused, open, vhf } = o.details
  return { ...found, name: o.name ?? found.name, details: { ...found.details, phone, note, ...(vhf ? { vhf } : {}), register: { source: o.source, ref: o.ref, parts: partsOf(o).length }, ...(unused ? { unused } : {}), ...(open ? { open } : {}) } }
}
