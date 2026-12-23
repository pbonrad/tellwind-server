import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnTheWay as OnTheWayData, WayCorrection } from '../src/api/schema.gen.ts'
import { OnTheWay, WayDetails, wayItems, wayMarkers, wayStillAhead } from '../src/map/OnTheWay.tsx'

afterEach(cleanup)

const at = (latitude: number, longitude = 5.3) => ({ latitude, longitude })
const way = (): OnTheWayData => ({
  status: 'ready',
  tooLow: 0,
  bridges: [
    {
      id: '1', name: 'Molenbrug', mappedName: 'Molenbrug', position: at(53.1), distance: 10_000, osmId: 1, osmType: 'node', category: 'fixed', opens: false,
      clearance: 1.65, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, verdict: 'unknown',
    },
  ],
  locks: [],
  harbours: [],
  borders: [{ id: '9', from: 'NL', to: 'DE', position: at(53.59, 6.56), distance: 144_000 }],
  removed: [],
})

const show = (data: OnTheWayData, subject: 'route' | 'track' = 'track') =>
  render(
    <MemoryRouter>
      <OnTheWay way={data} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} subject={subject} />
    </MemoryRouter>,
  )

describe('On the way (0.23: tracks and borders)', () => {
  it('a border row with both countries, in order along the line, and a marker', () => {
    expect(wayItems(way()).map((i) => i.kind)).toEqual(['bridge', 'border'])
    const { container } = show(way())
    expect(container.querySelector('.way-border')?.textContent).toBe('Netherlands→Germany')
    expect(container.querySelectorAll('.way-border .flag')).toHaveLength(2)
    expect(screen.getByText('Border')).toBeTruthy()
    const markers = wayMarkers(way())
    expect(markers.find((m) => m.id === '9')).toMatchObject({ icon: 'trips', label: 'Netherlands → Germany: Border' })
  })

  it('across international waters: leaving the one country and entering the other', () => {
    const borders = [
      { id: '7', from: 'NL', to: null, position: at(52.46, 4.2), distance: 24_000 },
      { id: '8', from: null, to: 'GB', position: at(52.46, 2.1), distance: 167_000 },
    ]
    const { container } = show({ ...way(), borders })
    expect([...container.querySelectorAll('.way-border')].map((e) => e.textContent)).toEqual(['Netherlands→International waters', 'International waters→United Kingdom'])
    expect(container.querySelectorAll('.way-border .flag')).toHaveLength(2)
    // on the dashboard, sailed the other way
    const back = wayStillAhead({ ...way(), borders }, { length: 190_000, along: 0, reverse: true })
    expect(wayItems(back).filter((i) => i.kind === 'border')).toMatchObject([{ from: 'GB', to: null, distance: 23_000 }, { from: null, to: 'NL', distance: 166_000 }])
  })

  it('a fixed bridge has the arch, one that opens its own icon', () => {
    expect(wayMarkers(way()).find((m) => m.id === '1')?.icon).toBe('bridge')
    const opening = way()
    opening.bridges[0] = { ...opening.bridges[0]!, category: 'bascule', opens: true }
    expect(wayMarkers(opening).find((m) => m.id === '1')?.icon).toBe('bridgeOpening')
  })

  it('a track: the clearance only, no air height hint; under way and pending say so', () => {
    show(way())
    expect(screen.getByText(/Clearance/)).toBeTruthy()
    expect(screen.queryByText(/Without the air height/)).toBeNull()
    cleanup()
    show(way(), 'route')
    expect(screen.getByText(/Without the air height/)).toBeTruthy()
    cleanup()
    show({ ...way(), status: 'underway' })
    expect(screen.getByText(/once the track has ended/)).toBeTruthy()
    cleanup()
    show({ ...way(), status: 'pending' })
    expect(screen.getByText(/along this track/)).toBeTruthy()
  })

  it('a track with only its harbours has no "nothing" line; with nothing at all it says so', () => {
    const harbour = { id: '5', name: 'Bagenkop Havn', category: 'marina', end: 'start' as const, position: at(54.75, 10.67), distance: 0, osmId: 5, osmType: 'node' as const }
    show({ ...way(), bridges: [], borders: [], harbours: [harbour] })
    expect(screen.getByText('Bagenkop Havn')).toBeTruthy()
    expect(screen.queryByText('Nothing along the track.')).toBeNull()
    cleanup()
    show({ ...way(), bridges: [], borders: [] })
    expect(screen.getByText('Nothing along the track.')).toBeTruthy()
  })
})

describe('renaming and removing bridges and locks (owner\'s decisions 2026-12-18)', () => {
  const lock = { id: '2', name: null, mappedName: null, position: at(53.2), distance: 13_300 }
  const edit = (data: OnTheWayData, onCorrect = vi.fn(async (_id: string, _change: WayCorrection) => {})) => {
    render(
      <MemoryRouter>
        <OnTheWay way={data} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} onCorrect={onCorrect} />
      </MemoryRouter>,
    )
    return onCorrect
  }

  it('a pencil on bridges and locks only; the name becomes the field in its row, Escape puts the row back', async () => {
    const onCorrect = edit({ ...way(), locks: [lock] })
    expect(screen.getAllByRole('button', { name: /^Rename or remove/ })).toHaveLength(2) // not the border
    fireEvent.click(screen.getByRole('button', { name: 'Rename or remove: Molenbrug' }))
    expect(screen.queryByRole('button', { name: /^Molenbrug/ })).toBeNull()
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' })
    expect(screen.queryByLabelText('Name')).toBeNull()
    expect(screen.getByRole('button', { name: /^Molenbrug/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Rename or remove: Lock' }))
    const input = screen.getByLabelText('Name') as HTMLInputElement
    expect(input.placeholder).toBe('Lock')
    fireEvent.change(input, { target: { value: '  Lorentzsluizen ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onCorrect).toHaveBeenCalledWith('2', { name: 'Lorentzsluizen' }))
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull())

    // the mapped name kept as it is: no correction of the name
    fireEvent.click(screen.getByRole('button', { name: 'Rename or remove: Molenbrug' }))
    fireEvent.submit(screen.getByLabelText('Name'))
    await waitFor(() => expect(onCorrect).toHaveBeenLastCalledWith('1', { name: null }))
  })

  it('a renamed one: an empty field goes back to the mapped name; Remove; the pop-up says how it is mapped', async () => {
    const data = { ...way(), locks: [{ ...lock, name: 'Lorentzsluizen', mappedName: 'Grote Lorentzsluis' }] }
    const onCorrect = edit(data)
    fireEvent.click(screen.getByRole('button', { name: 'Rename or remove: Lorentzsluizen' }))
    const input = screen.getByLabelText('Name') as HTMLInputElement
    expect(input.placeholder).toBe('Grote Lorentzsluis')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onCorrect).toHaveBeenCalledWith('2', { name: null }))
    fireEvent.click(screen.getByRole('button', { name: 'Rename or remove: Molenbrug' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(onCorrect).toHaveBeenLastCalledWith('1', { hidden: true }))
    cleanup()
    render(<WayDetails way={data} id="2" />)
    expect(screen.getByText('Mapped as Grote Lorentzsluis')).toBeTruthy()
  })

  it('"1 removed · Show" lists the removed ones, each with Restore; without onCorrect no pencils and no such line', async () => {
    const data = { ...way(), removed: [{ id: '7', kind: 'lock' as const, name: 'Sassluis', distance: 20_000 }] }
    const onCorrect = edit(data)
    expect(screen.queryByText('Sassluis')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(onCorrect).toHaveBeenCalledWith('7', { hidden: false }))
    expect(screen.getByText('Sassluis')).toBeTruthy()
    cleanup()
    show(data)
    expect(screen.queryByRole('button', { name: /Rename or remove/ })).toBeNull()
    expect(screen.queryByText('1 removed')).toBeNull()
  })
})
