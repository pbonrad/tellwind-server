import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { mercatorX, mercatorY, type Tile } from '../geo/tiles.ts'
import type { Grid } from '../routing/grid.ts'
import { areaOf, inside } from './land.ts'

/**
 * The cells of the grid inside a fairway mapped as an area (0.38, owner, 2026-12-28: "fairways are even marked on the maps"): its edges also where the buoys are far apart or missing.
 * Mostly mapped in the Netherlands. Those of the whole search area: the tiles at zoom 11 have all of them.
 */
export function fairwayCells(tiles: Tile[], zoom: number, grid: Grid): Set<number> {
  const found = new Set<number>()
  const world = 2 ** zoom
  const [lon, lat] = grid.placeAt(0, 0)
  const [lonEnd, latEnd] = grid.placeAt(grid.width, grid.height)
  /** The grid's corner in tiles, and a cell's size there. */
  const [west, north] = [mercatorX(lon, world), mercatorY(lat, world)]
  const cell = { x: (mercatorX(lonEnd, world) - west) / grid.width, y: (mercatorY(latEnd, world) - north) / grid.height }
  for (const t of tiles) {
    if (!t.data) continue
    try {
      const layer = new VectorTile(new PbfReader(t.data)).layers.seamark
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i)
        if (f.type !== 3 || (f.properties['seamark:type'] ?? f.properties.type) !== 'fairway') continue
        const area = areaOf(f)
        const across = (v: number) => (t.x + v / layer.extent - west) / cell.x
        const down = (v: number) => (t.y + v / layer.extent - north) / cell.y
        // no further than the tile: its neighbour has the rest
        const within = (v: number) => Math.max(0, Math.min(layer.extent, v))
        for (let y = Math.max(0, Math.floor(down(within(area.box[1])))); y < Math.min(grid.height, down(within(area.box[3]))); y++) {
          for (let x = Math.max(0, Math.floor(across(within(area.box[0])))); x < Math.min(grid.width, across(within(area.box[2]))); x++) {
            const at = [(west + (x + 0.5) * cell.x - t.x) * layer.extent, (north + (y + 0.5) * cell.y - t.y) * layer.extent] as const
            if (inside(area, ...at)) found.add(y * grid.width + x)
          }
        }
      }
    } catch {
      // a tile that cannot be read says nothing
    }
  }
  return found
}
