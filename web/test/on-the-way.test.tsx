import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnTheWay as OnTheWayData, WayCorrection } from '../src/api/schema.gen.ts'
import { closureText, badStretches, OnTheWay, WayDetails, wayItems, wayMarkers, wayStillAhead, WayWarning } from '../src/map/OnTheWay.tsx'

afterEach(cleanup)

const at = (latitude: number, longitude = 5.3) => ({ latitude, longitude })
const way = (): OnTheWayData => ({
  status: 'ready',
  tooLow: 0,
  bridges: [
    {
      id: '1', name: 'Molenbrug', mappedName: 'Molenbrug', position: at(53.1), distance: 10_000, osmId: 1, osmType: 'node', category: 'fixed', opens: false,
      clearance: 1.65, clearanceOpen: null, width: null, vhf: null, openingHours: null, note: null, phone: null, openingAside: null, closure: null, verdict: 'unknown',
    },
  ],
  locks: [],
  harbours: [],
  borders: [{ id: '9', from: 'NL', to: 'DE', position: at(53.59, 6.56), distance: 144_000 }],
  removed: [],
})

const show = (data: OnTheWayData, subject: 'route' | 'track' | 'drawing' = 'track') =>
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
    show({ ...way(), status: 'underway', bridges: [], locks: [], harbours: [], borders: [] })
    expect(screen.getByText(/once the track has ended/)).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
    cleanup()
    // the harbour it started in is there from the beginning
    show({ ...way(), status: 'underway', bridges: [], locks: [], borders: [], harbours: [{ id: '5', name: 'Bagenkop Havn', category: 'marina', end: 'start', position: at(54.75, 10.67), distance: 0, osmId: 5, osmType: 'node' }] })
    expect(screen.getByText('Bagenkop Havn')).toBeTruthy()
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

describe('from an official register (0.34)', () => {
  const NOW = new Date('2026-12-25T12:00:00Z')
  const closed = { effect: 'noService' as const, from: '2026-08-11T06:00:00Z', until: null }

  it('out of service: until when, or until further notice', () => {
    expect(closureText(closed, NOW)).toMatch(/^Out of service until further notice, since .*11/)
    expect(closureText({ effect: 'closed', from: '2026-12-18T06:00:00Z', until: '2027-03-12T12:00:00Z' }, NOW)).toMatch(/^Closed to boats until .*12.* 2027$/)
    expect(closureText({ effect: 'closed', from: '2027-01-04T06:00:00Z', until: '2027-01-08T12:00:00Z' }, NOW)).toMatch(/^Closed to boats .*4.* 2027 to .*8.* 2027$/)
  })

  it('a bridge that has to open and does not is marked, with its phone number; one the boat fits under is not', () => {
    const bridge = { ...way().bridges[0]!, opens: true, category: 'opening', phone: '0900 9394', closure: closed }
    show({ ...way(), bridges: [{ ...bridge, verdict: 'mustOpen' }] }, 'route')
    expect(screen.getByText(/^Out of service until further notice/)).toBeTruthy()
    expect(screen.getByText('Phone 0900 9394')).toBeTruthy()
    expect(wayMarkers({ ...way(), bridges: [{ ...bridge, verdict: 'mustOpen' }] })[0]!.tone).toBe('alert')
    expect(wayMarkers({ ...way(), bridges: [{ ...bridge, verdict: 'fits' }] })[0]!.tone).toBe('plain')
  })

  it('a lock that normally stands open says so, and does not mind being out of service', () => {
    const lock = { id: '2', name: 'Westerkanaalschutsluis', mappedName: null, position: at(53.2), distance: 13_300, phone: null, vhf: null, note: null, unused: false, open: true, closure: closed }
    show({ ...way(), locks: [lock] }, 'route')
    expect(screen.getByText('Lock, normally open')).toBeTruthy()
    expect(screen.queryByText(/^Out of service/)).toBeNull()
  })

  it('a lock not worked for passing boats says so', () => {
    show({ ...way(), locks: [{ id: '2', name: 'Oude Zeesluis', mappedName: 'Oude Zeesluis', position: at(53.2), distance: 13_300, phone: null, vhf: null, note: null, unused: true, open: false, closure: null }] }, 'route')
    expect(screen.getByText('Not worked for boats passing through')).toBeTruthy()
  })
})

describe('renaming and removing bridges and locks (owner\'s decisions 2026-12-18)', () => {
  const lock = { id: '2', name: null, mappedName: null, position: at(53.2), distance: 13_300, phone: null, vhf: null, note: null, unused: false, open: false, closure: null }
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

describe('depths and rocks along a planned route (0.33)', () => {
  type Depth = NonNullable<OnTheWayData['depths']>['stretches'][number]
  const stretch = (id: string, kind: Depth['kind'], distance: number, length: number, depth: number, usual = depth): Depth => ({
    id, kind, distance, length, depth, usual, position: at(53.05), line: [[5.3, 53], [5.4, 53.1]],
  })
  const shoals = (stretches: Depth[], more: Partial<NonNullable<OnTheWayData['depths']>> = {}): OnTheWayData => ({
    ...way(),
    borders: [],
    depths: { status: 'ready', stretches, noDepth: 0, tooShallow: stretches.reduce((n, s) => (s.kind === 'shallow' ? n + s.length : n), 0), ...more },
  })
  const rock = { id: '20', types: ['rock' as const], count: 1, name: null, off: 40, position: at(53.2), distance: 12_000, depth: 1.5 }
  const text = () => document.body.textContent!

  it('rows in the order of the line with the least depth, rounded down, not for how long (owner, 2026-12-27)', () => {
    show({ ...shoals([stretch('a', 'shallow', 2000, 1852, 1.86), stretch('b', 'tight', 20_000, 926, 2.1), stretch('c', 'shallow', 30_000, 1852, -0.4)]), rocks: [rock] }, 'route')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Too shallowDown to 1.8 m1.1 nm',
      expect.stringContaining('Molenbrug'),
      'Rock40 m from the line · mapped at 1.5 m6.5 nm',
      'TightDown to 2.1 m10.8 nm',
      'Too shallowFalls dry16.2 nm',
    ])
    expect(text()).toContain('Depths approximate, check them on a chart.')
    expect(text()).not.toContain('Open Waters')
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(text()).toContain('No entry does not mean safe')
    expect(text()).toContain('Open Waters: Seascape')
  })

  it('unsure in a harbour: orange and a row, no warning (owner, 2026-12-27)', () => {
    const data = shoals([stretch('a', 'unsure', 57_096, 25, 1.36)])
    show(data, 'route')
    expect(text()).toContain('Depth in the harbour uncertainCheck it on a chart')
    expect(wayMarkers(data).find((m) => m.id === 'a')!.tone).toBe('open')
    cleanup()
    render(<WayWarning way={{ ...data, tooLow: 0 }} onShow={() => {}} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a line being drawn (owner, 2026-12-27): how much tide it needs, without alarm or mark on the map; red only where high water is not enough', () => {
    const tide = { ...stretch('a', 'tide', 2000, 3704, 0.4), tide: 1.5 }
    const quiet = shoals([tide], { tide: 1.5 })
    show(quiet, 'drawing')
    expect(text()).toContain('Needs tide1.5 m')
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(text()).toContain('Judged at the highest water of the coming week')
    expect(wayMarkers(quiet).find((m) => m.id === 'a')).toMatchObject({ tone: 'plain', marker: false })
    expect(badStretches(quiet)).toEqual([])
    cleanup()
    const red = shoals([tide, { ...stretch('b', 'shallow', 9000, 1852, 0.7), highWater: true }], { tide: 1.5 })
    show(red, 'drawing')
    expect(text()).toContain('Too shallow0.7 m at high water')
    expect(badStretches(red)).toHaveLength(1)
    cleanup()
    render(<WayWarning way={red} onShow={() => {}} />)
    expect(screen.getByRole('alert').textContent).toContain('Too shallow, even at high water.')
    cleanup()
    // a lake
    render(<WayWarning way={shoals([stretch('b', 'shallow', 9000, 1852, 0.7)], { tide: null })} onShow={() => {}} />)
    expect(screen.getByRole('alert').textContent).toContain('Too shallow for the boat.')
  })

  it('restricted areas: prohibited red with a warning, restricted amber with a hint; on the line too', () => {
    const area = { id: '30', name: 'Doove Balg', entry: 'limited' as const, categories: ['seal_sanctuary'], distance: 4000, length: 926, position: at(53.1), line: [[5.3, 53], [5.31, 53]] }
    const closed = { ...area, id: '31', name: null, entry: 'closed' as const, categories: ['something_new'], distance: 9000 }
    const data = { ...shoals([]), areas: [area, closed] }
    show(data, 'route')
    expect(text()).toContain('Restricted entryDoove Balg, seal sanctuary, for 0.50 nm')
    expect(text()).toContain('Entry prohibitedFor 0.50 nm')
    expect(wayMarkers(data).filter((m) => m.id.startsWith('3')).map((m) => [m.id, m.tone])).toEqual([['30', 'open'], ['31', 'alert']])
    expect(badStretches(data)!.map((s) => s.kind)).toEqual(['tight', 'shallow'])
    cleanup()
    render(<WayDetails way={data} id="30" />)
    expect(screen.getByText(/only with permission/)).toBeTruthy()
    cleanup()
    render(<WayWarning way={data} onShow={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent('0.50 nm of this route lies in an area where entry is prohibited.')
  })

  it("a harbour's pop-up links to Navily at its position, a lock's does not", () => {
    const harbour = { id: '5', name: 'Bagenkop Havn', category: 'marina', end: 'start' as const, position: at(54.75, 10.67), distance: 0, osmId: 5, osmType: 'node' as const }
    render(<WayDetails way={{ ...way(), harbours: [harbour] }} id="5" />)
    expect(screen.getByRole('link', { name: 'Open in Navily' }).getAttribute('href')).toBe('https://www.navily.com/carte/place/54.750000/10.670000/16')
    cleanup()
    render(<WayDetails way={way()} id="2" />)
    expect(screen.queryByRole('link', { name: 'Open in Navily' })).toBeNull()
  })

  it('swimming areas and marine farms by their name, no word of permission (0.38)', () => {
    const farm = { id: '32', name: null, entry: 'limited' as const, categories: ['marine_farm'], distance: 4000, length: 926, position: at(53.1), line: [[5.3, 53], [5.31, 53]] }
    const data = { ...shoals([]), areas: [farm, { ...farm, id: '33', categories: ['swimming_area'], distance: 6000 }] }
    show(data, 'route')
    expect(text()).toContain('Marine farmFor 0.50 nm')
    expect(text()).toContain('Swimming areaFor 0.50 nm')
    cleanup()
    render(<WayDetails way={data} id="32" />)
    expect(screen.queryByText(/only with permission/)).toBeNull()
  })

  const lanes = (type: 'scheme' | 'shipping' | 'deep' | null, name: string | null = null, id = '40') => ({ id, distance: 8000, length: 18520, position: at(53.1), line: [[5.3, 53], [5.31, 53]] as [number, number][], type, name })
  it('traffic lanes: how long, nothing more; not beside the weather, nor under way', () => {
    const data = { ...shoals([]), lanes: [lanes(null)] }
    show(data, 'route')
    expect(text()).toContain('Traffic lanesFor 10.0 nm')
    expect(wayMarkers(data).find((m) => m.id === '40')).toMatchObject({ icon: 'lanes', tone: 'plain' })
    expect(wayMarkers(data, undefined, true).some((m) => m.id === '40')).toBe(false)
    expect(wayStillAhead(data, { length: 40_000, along: 0, reverse: false }).lanes).toBeUndefined()
  })

  it('ships\' routes by what they are, a scheme by its name where it is sure', () => {
    show({ ...shoals([]), lanes: [lanes('shipping', null, '41'), lanes('deep', null, '42'), lanes('scheme', 'Off Texel', '43'), lanes('scheme', null, '44'), lanes(null, null, '47'), lanes('shipping', 'near IJmuiden', '45'), lanes('deep', 'Brown Ridge', '46')] }, 'route')
    for (const title of ['Shipping route', 'Deep-water route', 'Traffic separation schemeOff Texel', 'Traffic separation scheme', 'Traffic lanes', 'Shipping routeNear IJmuiden', 'Deep-water routeBrown Ridge']) expect(text()).toContain(`${title}For 10.0 nm`)
  })

  it('a fairway by its name and how long; no marker on the map, not beside the weather, nor under way', () => {
    const data = { ...shoals([]), fairways: [{ id: '50', distance: 8000, length: 11853, position: at(53.1), line: [[5.3, 53], [5.31, 53]] as [number, number][], name: 'Boontjes' }] }
    show(data, 'route')
    expect(text()).toContain('BoontjesFairway · 6.4 nm')
    expect(wayMarkers(data).find((m) => m.id === '50')).toMatchObject({ icon: 'fairway', tone: 'plain', marker: false })
    expect(wayMarkers(data, undefined, true).some((m) => m.id === '50')).toBe(false)
    expect(wayStillAhead(data, { length: 40_000, along: 0, reverse: false }).fairways).toBeUndefined()
  })

  it('several rocks are one row with the nearest; one without a mapped depth says none', () => {
    show({ ...shoals([]), rocks: [{ ...rock, count: 4, depth: null }, { ...rock, id: '21', count: 2, types: ['rock', 'wreck'], depth: 0 }] }, 'route')
    expect(text()).toContain('4 rocksThe nearest 40 m from the line6.5 nm')
    expect(text()).toContain('2 rocks and wrecksThe nearest 40 m from the line · mapped as falling dry')
  })

  it('the short tight edge of a shoal is no row of its own, a long one is', () => {
    const items = (tight: Depth) => wayItems(shoals([stretch('a', 'shallow', 2000, 1000, 1), tight])).filter((i) => i.kind === 'depth').map((i) => i.id)
    expect(items(stretch('b', 'tight', 3000, 300, 2))).toEqual(['a'])
    expect(items(stretch('b', 'tight', 1700, 300, 2))).toEqual(['a'])
    expect(items(stretch('b', 'tight', 3000, 800, 2))).toEqual(['a', 'b'])
    expect(items(stretch('b', 'tight', 5000, 300, 2))).toEqual(['a', 'b'])
  })

  it('markers: red and amber; beside the weather only the too shallow ones', () => {
    const data = { ...shoals([stretch('a', 'shallow', 2000, 1000, 1), stretch('b', 'tight', 9000, 800, 2)]), rocks: [rock] }
    expect(wayMarkers(data).map((m) => [m.id, m.tone])).toEqual([['a', 'alert'], ['b', 'open'], ['1', 'plain'], ['20', 'open']])
    expect(wayMarkers(data, undefined, true).map((m) => m.id)).toEqual(['a', '1'])
  })

  it('the depths at the departure (0.36.0), no switch to the lowest tide (2026-12-27); no box where the water by departure is known', () => {
    const data = shoals([stretch('a', 'shallow', 2000, 1000, 1)])
    render(<MemoryRouter><OnTheWay way={data} airHeight={null} owner highlighted={null} onHighlight={() => {}} onOpen={() => {}} passing /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(text()).toContain('Depths when you pass')
    expect(screen.queryByRole('button', { name: 'Lowest tide' })).toBeNull()
    cleanup()
    render(<WayWarning way={data} shallows={false} onShow={() => {}} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the warning leads to the first such stretch', () => {
    const onShow = vi.fn()
    const { rerender, container } = render(<WayWarning way={shoals([stretch('t', 'tight', 0, 600, 2), stretch('a', 'shallow', 2000, 1852, 1)])} onShow={onShow} />)
    expect(screen.getByRole('alert').textContent).toContain('Too shallow for the boat at lowest tide.')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(onShow).toHaveBeenCalledWith('a')
    rerender(<WayWarning way={shoals([stretch('t', 'tight', 0, 600, 2)])} onShow={onShow} />)
    expect(container.textContent).toBe('')
  })

  it('nothing found: one line, the rest on request (owner, 2026-12-27); without depths only bridges and locks are spoken of', () => {
    const none = { ...shoals([]), bridges: [], locks: [], harbours: [] }
    show(none, 'route')
    expect(text()).toBe('Nothing found on this route. Check it on a chart. Details')
    cleanup()
    show({ ...none, borders: way().borders }, 'route')
    expect(text()).toContain('Nothing else found on this route. Check it on a chart.')
    cleanup()
    const { depths: _, ...without } = none
    show(without, 'route')
    expect(text()).toBe('No bridges or locks found. Check it on a chart. Details')
    cleanup()
    // still being looked up: nothing is said to be missing
    show({ ...none, status: 'pending' }, 'route')
    expect(text()).not.toContain('found')
  })

  it('says what is not known: no draft, no depth, depths or bridges not there yet, bridges switched off', () => {
    show(shoals([], { status: 'no_draft', noDepth: 3704 }), 'route')
    expect(text()).toContain('Without the boat’s draft, depths are not checked.')
    expect(screen.getAllByRole('link').some((a) => a.getAttribute('href') === '/settings')).toBe(true)
    expect(text()).toContain('Depth unknown for 2.0 nm.')
    cleanup()
    show(shoals([], { status: 'pending' }), 'route')
    expect(text()).toContain('Looking up the depths')
    cleanup()
    show({ ...shoals([stretch('a', 'shallow', 2000, 1852, 1)]), status: 'pending', bridges: [] }, 'route')
    expect(text()).toContain('Looking for bridges and locks')
    expect(text()).toContain('Too shallow')
    cleanup()
    show({ ...shoals([]), status: 'off', bridges: [] }, 'route')
    expect(text()).toContain('switched off on this server')
    expect(text()).not.toContain('From OpenStreetMap (')
  })

  it('land: the first warning, also without a draft, with its row and marker beside the weather too', () => {
    const land = { id: 'l', distance: 5000, length: 2600, position: at(53.07), line: [[5.3, 53.1], [5.3, 53.05]] }
    const data = { ...shoals([stretch('a', 'shallow', 2000, 1852, 1)]), land: [land, { ...land, id: 'm', distance: 9000, length: 178 }] }
    const onShow = vi.fn()
    render(<WayWarning way={data} onShow={onShow} />)
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([expect.stringContaining('1.5 nm of this route crosses land.'), expect.stringContaining('Too shallow')])
    fireEvent.click(screen.getAllByRole('button', { name: 'Show' })[0]!)
    expect(onShow).toHaveBeenCalledWith('l')
    cleanup()
    show({ ...data, depths: { ...data.depths!, status: 'no_draft', stretches: [] } }, 'route')
    expect(text()).toContain('Crosses landFor 1.4 nm2.7 nm')
    expect(wayMarkers(data, undefined, true).filter((m) => m.tone === 'alert').map((m) => m.id)).toEqual(['a', 'l', 'm'])
    expect(badStretches(data)!.map((s) => s.kind)).toEqual(['shallow', 'shallow', 'shallow'])
    expect(wayStillAhead(data, { length: 50_000, along: 0, reverse: false })).not.toHaveProperty('land')
  })

  it('breakwaters: a warning, a row and a marker, not under way', () => {
    const wall = { id: 'w', name: null, distance: 5000, position: at(53.07) }
    const data = { ...shoals([]), breakwaters: [wall] }
    const onShow = vi.fn()
    render(<WayWarning way={data} onShow={onShow} />)
    expect(screen.getByRole('alert').textContent).toContain('This route crosses a breakwater.')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(onShow).toHaveBeenCalledWith('w')
    cleanup()
    show(data, 'route')
    expect(text()).toContain('Crosses a breakwater')
    expect(wayMarkers(data, undefined, true).find((m) => m.id === 'w')).toMatchObject({ tone: 'alert', icon: 'breakwater' })
    expect(wayStillAhead(data, { length: 50_000, along: 0, reverse: false })).not.toHaveProperty('breakwaters')
  })

  it('not under way: the dashboard shows neither', () => {
    const ahead = wayStillAhead({ ...shoals([stretch('a', 'shallow', 2000, 1000, 1)]), rocks: [rock] }, { length: 50_000, along: 0, reverse: false })
    expect(ahead).not.toHaveProperty('depths')
    expect(ahead).not.toHaveProperty('rocks')
  })
})
