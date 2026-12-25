import { PbfWriter } from 'pbf'
import { mercatorX, mercatorY, type Tile } from '../../src/geo/tiles.ts'

/** Something on a map tile; its points as the test counts them ([lon, lat] for `vectorTile`). */
export interface Shape {
  layer: 'waterway' | 'seamark' | 'water' | 'land'
  type: 1 | 2 | 3
  points: [number, number][]
  properties: Record<string, string | number>
}

/** A Seamap tile with these shapes. */
export function vectorTile(shapes: Shape[], zoom: number, x: number, y: number): Tile {
  const zig = (v: number) => (v << 1) ^ (v >> 31)
  const pbf = new PbfWriter()
  for (const name of new Set(shapes.map((s) => s.layer))) {
    pbf.writeMessage(3, (_: null, layer: PbfWriter) => {
      const own = shapes.filter((s) => s.layer === name)
      const keys: string[] = []
      const values: (string | number)[] = []
      layer.writeVarintField(15, 2)
      layer.writeStringField(1, name)
      for (const s of own) {
        const at = s.points.map(([lon, lat]) => {
          return [Math.round((mercatorX(lon, 2 ** zoom) - x) * 4096), Math.round((mercatorY(lat, 2 ** zoom) - y) * 4096)] as const
        })
        const tags = Object.entries(s.properties).flatMap(([k, v]) => [keys.includes(k) ? keys.indexOf(k) : keys.push(k) - 1, values.push(v) - 1])
        layer.writeMessage(2, (_f: null, f: PbfWriter) => {
          f.writePackedVarint(2, tags)
          f.writeVarintField(3, s.type)
          const lines = at.slice(1).flatMap((p, k) => [zig(p[0] - at[k]![0]), zig(p[1] - at[k]![1])])
          f.writePackedVarint(4, [9, zig(at[0]![0]), zig(at[0]![1]), ...(s.type === 1 ? [] : [((at.length - 1) << 3) | 2, ...lines]), ...(s.type === 3 ? [15] : [])])
        }, null)
      }
      for (const k of keys) layer.writeStringField(3, k)
      for (const v of values) layer.writeMessage(4, (_v: null, w: PbfWriter) => (typeof v === 'string' ? w.writeStringField(1, v) : w.writeDoubleField(3, v)), null)
      layer.writeVarintField(5, 4096)
    }, null)
  }
  return { x, y, data: pbf.finish() }
}
