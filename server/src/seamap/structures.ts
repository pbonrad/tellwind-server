import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import type { Tile } from '../geo/tiles.ts'
import { landIn } from './land.ts'
import { SEAMAP_ZOOM } from './tiles.ts'

/**
 * What stands in the water without being a mark (0.33, owner, 2026-12-24: off Lemmer a suggestion passed a wind turbine
 * at 7 m and ran between the wind farm and the dyke). `large`: wind turbines and platforms, gone round like rocks, and round
 * all of a farm; else a single pile. Those on land say nothing, nor do a harbour's mooring posts.
 */
export interface Structure {
  large: boolean
  place: [number, number]
}

export function structuresIn(tile: Tile): Structure[] {
  if (!tile.data) return []
  const found: Structure[] = []
  try {
    const layer = new VectorTile(new PbfReader(tile.data)).layers.seamark
    const onLand = landIn([tile])
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i)
      const type = f.properties['seamark:type'] ?? f.properties.type
      const large = type === 'platform' || (type === 'landmark' && (f.properties['seamark:landmark:category'] ?? f.properties.category) === 'windmotor')
      if (f.type !== 1 || (!large && type !== 'pile')) continue
      const { geometry } = f.toGeoJSON(tile.x, tile.y, SEAMAP_ZOOM)
      if (geometry.type !== 'Point') continue
      const place = geometry.coordinates as [number, number]
      if (!onLand(...place)) found.push({ large, place })
    }
  } catch {
    // a tile that cannot be read says nothing
  }
  return found
}
