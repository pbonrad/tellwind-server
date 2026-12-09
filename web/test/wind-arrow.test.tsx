import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { WindArrow } from '../src/components/WindArrow.tsx'

const rad = (deg: number) => (deg * Math.PI) / 180

describe('WindArrow', () => {
  it('points where the wind blows to: drawn pointing south, turned by the direction it comes from', () => {
    // the shape points down (south): a wind from the north needs no turn
    const { container, rerender } = render(<WindArrow from={0} />)
    expect(container.querySelector('path')).toHaveAttribute('d', expect.stringContaining('6 10'))
    expect(container.querySelector('svg')).toHaveStyle({ transform: 'rotate(0deg)' })
    // a westerly (from 270°) blows to the east: south turned 270° clockwise = east
    rerender(<WindArrow from={rad(270)} />)
    expect(container.querySelector('svg')).toHaveStyle({ transform: 'rotate(270deg)' })
  })

  it('nothing without a direction', () => {
    const { container } = render(<WindArrow from={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
