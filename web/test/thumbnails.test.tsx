import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TrackThumb } from '../src/tracks/TrackThumb.tsx'
import { canDrawThumbnails, thumbnailSignature } from '../src/tracks/thumbnails.ts'

const line = { type: 'LineString' as const, coordinates: [[10.15, 54.33], [10.2, 54.4]] }

describe('track thumbnails', () => {
  it('a track under way gets a live map; its outline shows until the map is there', () => {
    const { container } = render(<TrackThumb trackId="1" geometry={line} ended={false} />)
    expect(container.querySelector('.live-thumb .track-outline polyline')).not.toBeNull()
    expect(container.querySelector('.live-thumb-map')).not.toBeNull()
    expect(container.querySelector('img')).toBeNull() // never a stored picture
  })

  it('a finished track shows its outline until (or where) no map can be drawn', () => {
    expect(canDrawThumbnails()).toBe(false) // jsdom has no WebGL
    const { container } = render(<TrackThumb trackId="1" geometry={line} ended />)
    expect(container.querySelector('.track-outline polyline')).not.toBeNull()
  })

  it('the signature changes with the line, so a changed track is drawn again', () => {
    const a = thumbnailSignature(line)
    expect(thumbnailSignature({ ...line, coordinates: [...line.coordinates] })).toBe(a)
    expect(thumbnailSignature({ ...line, coordinates: [...line.coordinates, [10.3, 54.5]] })).not.toBe(a)
  })
})
