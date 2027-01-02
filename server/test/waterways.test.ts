import { readFileSync, readdirSync } from 'node:fs'
import { PbfWriter } from 'pbf'
import { describe, expect, it } from 'vitest'
import { perDegree } from '../src/geo/line.ts'
import { mercatorX, mercatorY, type Tile } from '../src/geo/tiles.ts'
import { Passages } from '../src/routing/passages.ts'
import { TOLL } from '../src/routing/rules.ts'
import { decodeTile, type BridgeDetails, type Candidate } from '../src/seamap/features.ts'
import { landIn } from '../src/seamap/land.ts'
import { barriersIn, Waterways, type Plane } from '../src/seamap/waterways.ts'

/** Canals as a network (0.34): made-up tiles, and Kornwerderzand's real ones. */
const [X, Y] = [8440, 5344]
const N = 2 ** 14
/** A place in the first made-up tile and those beside it, in metres from its corner. */
const lonLat = (x: number, y: number): [number, number] => {
  const west = (X / N) * 360 - 180
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / N))) * 180) / Math.PI
  const [latM, lonM] = perDegree(north)
  return [west + x / lonM, north - y / latM]
}
const plane = (lon0: number, lat0: number, unit = 46): Plane => {
  const [latM, lonM] = perDegree(lat0)
  return { unit, at: (lon, lat) => ({ x: ((lon - lon0) * lonM) / unit, y: ((lat0 - lat) * latM) / unit }), place: (x, y) => [lon0 + (x * unit) / lonM, lat0 - (y * unit) / latM] }
}
const here = plane(...lonLat(0, 0))

interface Line {
  kind: string
  /** m from the corner */
  points: [number, number][]
}
/** Two tiles side by side with these lines, each running 64 units over the edge as real ones do. */
const tilesWith = (lines: Line[]): Tile[] =>
  [0, 1].map((dx) => {
    const zig = (v: number) => (v << 1) ^ (v >> 31)
    const kinds = [...new Set(lines.map((l) => l.kind))]
    const pbf = new PbfWriter()
    pbf.writeMessage(3, (_: null, layer: PbfWriter) => {
      layer.writeVarintField(15, 2)
      layer.writeStringField(1, 'waterway')
      for (const l of lines) {
        const at = l.points.map((p) => {
          const [lon, lat] = lonLat(...p)
          return [Math.round((mercatorX(lon, N) - X - dx) * 4096), Math.round((mercatorY(lat, N) - Y) * 4096)] as const
        })
        layer.writeMessage(2, (_f: null, f: PbfWriter) => {
          f.writePackedVarint(2, [0, kinds.indexOf(l.kind)])
          f.writeVarintField(3, 2)
          f.writePackedVarint(4, [9, zig(at[0]![0]), zig(at[0]![1]), ((at.length - 1) << 3) | 2, ...at.slice(1).flatMap((p, k) => [zig(p[0] - at[k]![0]), zig(p[1] - at[k]![1])])])
        }, null)
      }
      layer.writeStringField(3, 'category')
      for (const k of kinds) layer.writeMessage(4, (_v: null, v: PbfWriter) => v.writeStringField(1, k), null)
      layer.writeVarintField(5, 4096)
    }, null)
    return { x: X + dx, y: Y, data: pbf.finish() }
  })

/** How far it is from the point nearest one place to that nearest another over open ways (m); null: not connected. */
const between = (net: Waterways, on: Plane, from: [number, number], to: [number, number]): number | null => {
  const nearest = (p: [number, number]) => {
    const { x, y } = on.at(...p)
    return net.x.reduce((best, _, i) => (Math.hypot(net.x[i]! - x, net.y[i]! - y) < Math.hypot(net.x[best]! - x, net.y[best]! - y) ? i : best), 0)
  }
  const [start, end] = [nearest(from), nearest(to)]
  const far = new Map([[start, 0]])
  const open = new Set([start])
  while (open.size) {
    const at = [...open].reduce((a, b) => (far.get(b)! < far.get(a)! ? b : a))
    if (at === end) return far.get(at)!
    open.delete(at)
    for (const k of net.at[at]!) {
      const w = net.ways[k]!
      if (w.land) continue
      const next = w.a === at ? w.b : w.a
      const length = far.get(at)! + w.length
      if (length < (far.get(next) ?? Infinity)) {
        far.set(next, length)
        open.add(next)
      }
    }
  }
  return null
}

describe('canals as a network (0.34)', () => {
  const never = () => false

  it('a canal goes on over the edge of a tile; ditches and weirs are none', () => {
    const net = new Waterways(tilesWith([{ kind: 'canal', points: [[200, 700], [2600, 700]] }]), 14, here)
    expect(between(net, here, lonLat(200, 700), lonLat(2600, 700))).toBeCloseTo(2400, -1.5)
    expect(new Waterways(tilesWith([{ kind: 'ditch', points: [[200, 700], [900, 700]] }]), 14, here).ways).toEqual([])
  })

  it('joins loose ends over a missing piece, not over a wide gap; a branch joins the middle of a line', () => {
    const gap = (m: number): Line[] => [{ kind: 'canal', points: [[200, 500], [600, 500]] }, { kind: 'canal', points: [[600 + m, 500], [1200, 500]] }]
    expect(between(new Waterways(tilesWith(gap(120)), 14, here), here, lonLat(200, 500), lonLat(1200, 500))).toBeCloseTo(1000, -1.5)
    expect(between(new Waterways(tilesWith(gap(200)), 14, here), here, lonLat(200, 500), lonLat(1200, 500))).toBeNull()
    const branch = new Waterways(tilesWith([{ kind: 'canal', points: [[200, 500], [1200, 500]] }, { kind: 'river', points: [[700, 1000], [700, 540]] }]), 14, here)
    expect(between(branch, here, lonLat(700, 1000), lonLat(1200, 500))).toBeCloseTo(1000, -2)
  })

  it('a join or a culvert over land is closed, a lock is not; where the map says nothing it stays open', () => {
    const lines: Line[] = [{ kind: 'canal', points: [[200, 500], [1200, 500]] }]
    const land = (from: number, to: number) => (lon: number, lat: number) => {
      const { x } = here.at(lon, lat)
      return x * 46 > from && x * 46 < to
    }
    const way = (onLand: Parameters<Waterways['check']>[0], inLock: Parameters<Waterways['check']>[1] = never) => {
      const net = new Waterways(tilesWith(lines), 14, here)
      net.check(onLand, inLock, net.ways.map((_, i) => i))
      return between(net, here, lonLat(200, 500), lonLat(1200, 500))
    }
    expect(way(land(600, 640))).toBeNull()
    // the width of a gate or a narrow bridge
    expect(way(land(600, 615))).not.toBeNull()
    expect(way(land(600, 640), land(500, 700))).not.toBeNull()
    expect(way(() => null)).not.toBeNull()
    const joined = new Waterways(tilesWith([{ kind: 'canal', points: [[200, 500], [600, 500]] }, { kind: 'canal', points: [[700, 500], [1200, 500]] }]), 14, here)
    joined.check(land(620, 680), never)
    expect(between(joined, here, lonLat(200, 500), lonLat(1200, 500))).toBeNull()
  })

  it('out of a sea lock to open water only where no bank lies between, though land in a lock is a gate elsewhere (Corpach, owner, 2027-01-02)', () => {
    // the canal ends at x 600; water all round from x 640 on, and south of it behind a headland
    const water = ({ x, y }: { x: number; y: number }) => x * 46 > 640 || y * 46 > 560
    const ways = (opening?: Parameters<Waterways['check']>[3]) => {
      const net = new Waterways(tilesWith([{ kind: 'canal', points: [[200, 500], [600, 500]] }]), 14, here, water)
      const headland = (lon: number, lat: number) => {
        const { y } = here.at(lon, lat)
        return y * 46 > 515 && y * 46 < 550
      }
      net.check(headland, () => true, net.ways.map((_, i) => i), opening)
      return net.ways.filter((w) => w.toWater).map((w) => ({ south: net.y[w.b]! * 46 > 550, land: w.land }))
    }
    expect(ways().some((w) => w.south)).toBe(true)
    expect(ways().filter((w) => w.south).every((w) => w.land)).toBe(true)
    expect(ways().filter((w) => !w.south).some((w) => !w.land)).toBe(true)
    // right beside a canal drawn as a flow line only (Loch Oich)
    expect(ways(() => 'lead').some((w) => w.south && !w.land)).toBe(true)
  })

  it('barriers apart from the network', () => {
    const tiles = tilesWith([{ kind: 'security_lock', points: [[300, 200], [300, 900]] }, { kind: 'canal', points: [[200, 500], [1200, 500]] }])
    expect(barriersIn(tiles, 14)).toHaveLength(1)
    const net = new Waterways(tiles, 14, here)
    // the canal alone: nothing off its line
    expect(net.ways.length).toBeGreaterThan(20)
    expect(net.y.every((y) => Math.abs(y * 46 - 500) < 5)).toBe(true)
  })

  const canal = () => new Waterways(tilesWith([{ kind: 'canal', points: [[200, 500], [1200, 500]] }]), 14, here)
  const bridge = (osmId: number, x: number, y: number, details: Partial<BridgeDetails>, name: string | null = null): Candidate => ({
    kind: 'bridge',
    osmId,
    name,
    details: { category: null, opens: null, clearance: null, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, osmType: 'node', ...details },
    geometry: { type: 'Point', coordinates: lonLat(x, y) },
  })
  const tollOf = (found: Candidate[], airHeight: number | null = 17) => {
    const passages = new Passages(here, airHeight)
    passages.add(found, 14)
    return passages.tolls(canal()).extra.reduce((a, b) => a + b, 0)
  }

  it('bridges: too low closes the canal, one to open or of unknown height makes it dearer, once', () => {
    expect(tollOf([bridge(1, 600, 505, { opens: false, clearance: 5 })])).toBe(Infinity)
    expect(tollOf([bridge(1, 600, 505, { opens: false, clearance: 5 })], 2.5)).toBe(0)
    expect(tollOf([bridge(1, 600, 505, { opens: true, clearance: 5 })])).toBe(TOLL.opens)
    expect(tollOf([bridge(1, 600, 505, { opens: false })])).toBe(TOLL.unknown)
    expect(tollOf([bridge(1, 600, 505, { opens: true })])).toBe(TOLL.opens)
    // of the canal next door; and without the boat's air height
    expect(tollOf([bridge(1, 600, 560, { opens: false, clearance: 5 })])).toBe(0)
    expect(tollOf([bridge(1, 600, 505, { opens: false, clearance: 5 })], null)).toBe(0)
  })

  it('a low fixed span beside one that opens is one bridge (Gouda)', () => {
    const [low, opens] = [bridge(1, 600, 505, { opens: false, clearance: 2.5 }), bridge(2, 640, 505, { opens: true, clearance: 2.5 })]
    expect(tollOf([low, opens])).toBe(TOLL.opens)
    // only the fixed one lies on the canal's line (Alphen)
    expect(tollOf([low, bridge(2, 610, 545, { opens: true, clearance: 2.5 })])).toBe(TOLL.opens)
    expect(tollOf([low, bridge(2, 900, 505, { opens: true, clearance: 2.5 })])).toBe(Infinity)
  })

  it('a join does not lead past a bridge', () => {
    const net = new Waterways(tilesWith([{ kind: 'canal', points: [[200, 500], [600, 500]] }, { kind: 'canal', points: [[720, 500], [1200, 500]] }]), 14, here)
    const passages = new Passages(here, 17)
    passages.add([bridge(1, 660, 505, { opens: false, clearance: 2.44 })], 14)
    const { extra } = passages.tolls(net)
    const joins = net.ways.flatMap((w, k) => (w.line < 0 ? [extra[k]] : []))
    expect(joins.length).toBeGreaterThan(0)
    expect(joins.every((v) => v === Infinity)).toBe(true)
  })

  it('a finer tile corrects a coarser one', () => {
    const passages = new Passages(here, 17)
    passages.add([bridge(1, 600, 505, { opens: true, clearance: 5 })], 14)
    passages.add([bridge(1, 600, 505, { opens: false })], 11)
    expect(passages.tolls(canal()).extra.reduce((a, b) => a + b, 0)).toBe(TOLL.opens)
  })

  it('a lock costs once, however long', () => {
    const [w, n] = lonLat(500, 480)
    const [e, s] = lonLat(800, 520)
    const lock: Candidate = { kind: 'lock', osmId: null, name: null, details: {}, geometry: { type: 'Polygon', coordinates: [[[w, n], [e, n], [e, s], [w, s], [w, n]]] } }
    expect(tollOf([lock])).toBe(TOLL.lock)
  })

  it('Kornwerderzand: from the Wadden Sea through the lock to the IJsselmeer', () => {
    const root = new URL('./fixtures/seamap/14/', import.meta.url)
    const tiles: Tile[] = ['8434', '8435'].flatMap((x) => readdirSync(new URL(`${x}/`, root)).map((f) => ({ x: Number(x), y: parseInt(f), data: new Uint8Array(readFileSync(new URL(`${x}/${f}`, root))) })))
    const on = plane(5.3, 53.1)
    const net = new Waterways(tiles, 14, on)
    net.check(landIn(tiles), never)
    const found = between(net, on, [5.333, 53.079], [5.3369, 53.0693])
    expect(found).toBeGreaterThan(1000)
    expect(found).toBeLessThan(1800)

    // the bridge in the A7 opens (5.15 m closed), the Lorentzsluizen are a lock
    const passages = new Passages(on, 17)
    for (const t of tiles) if (t.data) passages.add(decodeTile(t.data, t.x, t.y), 14)
    const { extra, bridges } = passages.tolls(net)
    expect([...bridges.values()].flat().some((b) => b.verdict === 'mustOpen' && /Kornwerderzand/.test(b.name ?? ''))).toBe(true)
    expect(extra.some((v) => v === TOLL.lock / 2)).toBe(true)
  })
})
