import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatBoatLength, formatSpeed } from '../src/format/units.ts'
import { SeamarkPick } from '../src/map/SeamarkPick.tsx'
import { LOADING_DELAY_MS, SeamarkStatus } from '../src/map/SeamarkStatus.tsx'
import { clickable, isTileCut, lightText, seamarkHitLayers, seamarkInfo, seamarksAt, type SeamarkProps } from '../src/map/seamarks.ts'

// jsdom has no WebGL: a popup shows its content in the page
vi.mock(import('maplibre-gl'), async (importOriginal) => {
  const actual = await importOriginal()
  class Popup {
    node?: HTMLElement
    el = document.createElement('div')
    setDOMContent(node: HTMLElement) {
      this.node = node
      return this
    }
    setLngLat() {
      return this
    }
    addTo() {
      if (this.node) document.body.append(this.node)
      return this
    }
    getElement() {
      return this.el
    }
    on() {
      return this
    }
    remove() {
      this.node?.remove()
    }
  }
  return { ...actual, Popup } as unknown as typeof actual
})

// property sets as the Seamap tiles carry them (server/test/fixtures/seamap, a zoom 12 tile of the same waters)
const CARDINAL: SeamarkProps = {
  osm_id: 4349883491, 'seamark:topmark:shape': '2 cones up', color: 'black_yellow', shape: 'spar', 'seamark:buoy_cardinal:colour_pattern': 'horizontal',
  type: 'buoy_cardinal', 'seamark:type': 'buoy_cardinal', topmark_color: 'black', topmark_shape: '2_cones_up', 'seamark:buoy_cardinal:category': 'north',
  color_pattern: 'horizontal', name: 'SPUI-N', category: 'north', family: 'major_aid',
}
const SOUTH_LIT: SeamarkProps = {
  'seamark:light:character': 'VQ+LFl', 'seamark:topmark:shape': '2 cones down', color: 'yellow_black', type: 'buoy_cardinal', topmark_shape: '2_cones_down',
  'seamark:light:period': '10', color_pattern: 'horizontal', light_range: 9, osm_id: 1333824982, 'seamark:light:colour': 'white', shape: 'pillar',
  topmark_color: 'black', category: 'south', light: 'VQ(6)+LFl.10s', name: 'BO 2-VVG 1', 'seamark:light:group': '6',
}
const BEACON: SeamarkProps = {
  osm_id: 3964722484, 'seamark:light:character': 'LFl', 'seamark:light:colour': 'green', color: 'green', shape: 'pile', type: 'beacon_special_purpose',
  topmark_color: 'green', topmark_shape: 'cone_point_up', 'seamark:light:height': '8', 'seamark:light:period': '10', light: 'LFl.G.10s', light_range: 9,
  name: 'OL SPUIHAVEN-N KOP W HAVENDAM', 'seamark:information': 'operational when draining',
}
const SECTORED: SeamarkProps = {
  osm_id: 672518983, 'seamark:light:1:sector_start': '80', shape: 'lattice', 'seamark:light:1:character': 'F', 'seamark:light:1:colour': 'red',
  type: 'beacon_lateral', light: 'F.R', light_range: 9, category: 'harbour_right',
}
const NOTICE: SeamarkProps = {
  osm_id: 7989289171, type: 'notice', 'seamark:notice:information': '12', 'seamark:type': 'notice', category: 'make_radio_contact', 'seamark:notice:system': 'cevni',
}
const WATER_SKI: SeamarkProps = {
  osm_id: 923916199, maxspeed: '20', category: 'water_skiing', type: 'restricted_area', 'seamark:information': 'by daylight speeds higher than 20 km/h allowed',
}
const BRIDGE: SeamarkProps = {
  osm_id: 7989296449, 'seamark:bridge:clearance_width': '7.5', vhf: '12', name: 'Wilhelminabrug', 'seamark:bridge:clearance_height_closed': '2',
  category: 'opening', type: 'bridge', 'seamark:bridge:category': 'opening',
}
const SEASONAL: SeamarkProps = {
  osm_id: 1333848893, color: 'yellow', shape: 'spar', 'seamark:period_end': '--1001', type: 'buoy_special_purpose', 'seamark:period_start': '--0401',
  name: 'W-SKI 10', category: 'recreation_zone',
}
const MOORING: SeamarkProps = { osm_id: 1576842537, type: 'mooring', category: 'dolphin' }

describe('seamark details', () => {
  it('a cardinal buoy: kind, shape and colours, topmark, a link to OpenStreetMap', () => {
    expect(seamarkInfo(CARDINAL, 'Point')).toEqual({
      key: 'buoy_cardinal:4349883491',
      title: 'SPUI-N',
      kind: 'Cardinal buoy, north',
      lines: ['Spar, black, yellow (horizontal bands)', 'Topmark: 2 cones up, black'],
      osm: { type: 'node', id: 4349883491 },
      position: null,
    })
  })

  it('lights as charts write them; height and range in the user’s units', () => {
    expect(lightText(SOUTH_LIT)).toEqual([{ character: 'VQ(6)+LFl 10s', height: null, range: null }])
    expect(seamarkInfo(SOUTH_LIT, 'Point').lines).toContain('Light VQ(6)+LFl 10s')
    const beacon = seamarkInfo(BEACON, 'Point')
    expect(beacon.kind).toBe('Special mark (beacon)')
    expect(beacon.lines).toEqual(['Pile, green', 'Topmark: cone point up, green', `Light LFl G 10s · height ${formatBoatLength(8)}`, 'operational when draining'])
    // a sector light (seamark:light:1:…), and the sectors of one light together
    expect(seamarkInfo(SECTORED, 'Point').lines).toContain('Light F R')
    expect(lightText({ 'seamark:light:1:character': 'Iso', 'seamark:light:1:colour': 'white', 'seamark:light:1:period': '4', 'seamark:light:2:character': 'Iso', 'seamark:light:2:colour': 'red', 'seamark:light:2:period': '4', 'seamark:light:3:character': 'Iso', 'seamark:light:3:colour': 'green', 'seamark:light:3:period': '4' }).map((l) => l.character)).toEqual(['Iso WRG 4s'])
    expect(lightText({ 'seamark:light:character': 'Fl', 'seamark:light:group': '2', 'seamark:light:colour': 'green', 'seamark:light:period': '6', 'seamark:light:range': '4' })).toEqual([{ character: 'Fl(2) G 6s', height: null, range: 4 }])
    // only Seamap's summary: its dots as spaces, decimals kept
    expect(lightText({ light: 'Iso.G.6.5s' })).toEqual([{ character: 'Iso G 6.5s', height: null, range: null }])
    expect(seamarkInfo(SECTORED, 'Point').title).toBe('Lateral beacon, starboard side of the harbour entrance')
  })

  it('notices, restricted areas, bridges, seasonal buoys, locks', () => {
    const notice = seamarkInfo(NOTICE, 'Point')
    expect(notice.title).toBe('Notice: Make radio contact')
    expect(notice.kind).toBeNull()
    expect(notice.lines).toEqual(['VHF 12'])
    const area = seamarkInfo(WATER_SKI, 'Polygon')
    expect(area.title).toBe('Restricted area, water-skiing')
    expect(area.lines).toEqual([`Speed limit ${formatSpeed(20 / 3.6)}`, 'by daylight speeds higher than 20 km/h allowed'])
    expect(area.osm).toEqual({ type: 'way', id: 923916199 })
    expect(seamarkInfo(BRIDGE, 'Point').lines).toEqual([`Clearance ${formatBoatLength(2)} closed`, `Width ${formatBoatLength(7.5)}`, 'VHF 12'])
    expect(seamarkInfo(SEASONAL, 'Point').lines).toContain('In place April to October')
    expect(seamarkInfo({ osm_id: 207185631, wikipedia: 'nl:Lorentzsluizen', type: 'lock_basin' }, 'Polygon').title).toBe('Lorentzsluizen')
    // a value without a text of ours: OpenStreetMap's words
    expect(seamarkInfo({ type: 'buoy_special_purpose', category: 'something_new' }, 'Point').title).toBe('Special mark (buoy), something new')
  })
})

/** A map at `zoom` whose seamark layer holds `features`, every one drawn where the click is. */
function fakeMap(zoom: number, features: Array<{ properties: SeamarkProps; geometry: object }>) {
  const handlers = new Map<string, (e: unknown) => void>()
  const canvas = document.createElement('canvas')
  // the highlight's layers: which OpenStreetMap object each shows
  const filters = new Map<string, unknown>()
  const map = {
    getLayer: (id: string) => (id.startsWith('seamark-hover-') ? { metadata: {} } : undefined),
    setFilter: (id: string, filter: unknown) => filters.set(id, filter),
    on: (type: string, h: (e: unknown) => void) => handlers.set(type, h),
    off: (type: string) => handlers.delete(type),
    getZoom: () => zoom,
    getStyle: () => ({ layers: [{ id: 'background', type: 'background' }, { id: 'buoys', type: 'symbol', source: 'seamap', 'source-layer': 'seamark' }] }),
    queryRenderedFeatures: () => features,
    project: () => ({ x: 300, y: 200 }),
    getCanvas: () => canvas,
  }
  const event = (target: Element = document.body) => ({ originalEvent: { target }, point: { x: 300, y: 200 }, lngLat: { wrap: () => ({ lat: 53.07, lng: 5.33 }) } })
  const shown = () => JSON.stringify(filters.get('seamark-hover-ring') ?? null).match(/\"osm_id\"\],(-?\d+)/)?.[1] ?? null
  return { map, canvas, shown, out: () => handlers.get('mouseout')?.({}), click: () => handlers.get('click')?.(event()), move: () => handlers.get('mousemove')?.(event()) }
}

const point = { type: 'Point', coordinates: [5.33, 53.07] }

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('seamark pop-ups on the map', () => {
  it('a click on a seamark opens its details; the pointer turns into a hand; Escape closes', () => {
    const fake = fakeMap(14, [{ properties: CARDINAL, geometry: point }, { properties: CARDINAL, geometry: point }, { properties: MOORING, geometry: point }])
    render(<SeamarkPick map={fake.map as never} />)
    act(() => fake.move())
    expect(fake.canvas.style.cursor).toBe('pointer')
    // outlined while pointed at, and while its pop-up is open
    expect(fake.shown()).toBe('4349883491')
    act(() => fake.out())
    expect(fake.shown()).toBe('-1')
    act(() => fake.click())
    const popup = screen.getByRole('group', { name: 'Seamark' })
    // the same buoy once, the mooring not at all
    expect(popup.querySelectorAll('.seamark-entry')).toHaveLength(1)
    expect(popup.textContent).toContain('SPUI-N')
    // no source note in pop-ups (owner's decision)
    expect(popup.textContent).not.toContain('OpenStreetMap contributors')
    expect(screen.queryByRole('link')).toBeNull() // no link to OpenStreetMap (owner's wish 2026-12-18)
    expect(fake.shown()).toBe('4349883491')
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(screen.queryByRole('group', { name: 'Seamark' })).toBeNull()
    expect(fake.shown()).toBe('-1')
  })

  it('a harbour links to Navily where it lies, not on share pages', () => {
    const fake = fakeMap(14, [{ properties: { osm_id: 5, type: 'harbour', category: 'marina', name: 'Compagnieshaven' }, geometry: point }])
    render(<SeamarkPick map={fake.map as never} />)
    act(() => fake.click())
    const [lng, lat] = point.coordinates as [number, number]
    expect(screen.getByRole('link', { name: 'Open in Navily' }).getAttribute('href')).toBe(`https://www.navily.com/carte/place/${lat.toFixed(6)}/${lng.toFixed(6)}/16`)
    cleanup()
    window.history.replaceState(null, '', '/share/abc')
    render(<SeamarkPick map={fake.map as never} />)
    act(() => fake.click())
    expect(screen.getByRole('group', { name: 'Seamark' }).textContent).toContain('Compagnieshaven')
    expect(screen.queryByRole('link')).toBeNull()
    window.history.replaceState(null, '', '/')
  })

  it('an anchorage links to Navily too, a buoy does not', () => {
    expect(seamarkInfo({ osm_id: 6, type: 'anchorage' }, 'Polygon').navily).toBe(true)
    expect(seamarkInfo(CARDINAL, 'Point').navily).toBeUndefined()
  })

  it('nothing when zoomed out, on moorings or fairways only, or where the map takes the click itself', () => {
    const out = fakeMap(8.9, [{ properties: CARDINAL, geometry: point }])
    expect(seamarksAt(out.map as never, 300, 200, 8)).toEqual([])
    const moorings = fakeMap(14, [{ properties: MOORING, geometry: point }])
    expect(seamarksAt(moorings.map as never, 300, 200, 8)).toEqual([])
    // nor fairways: their outlines run everywhere (owner's decision)
    const fairway = fakeMap(14, [{ properties: { osm_id: 11482748, type: 'fairway', name: 'Kornwerderzand, Buitenhaven' }, geometry: { type: 'LineString', coordinates: [[5.33, 53.07], [5.34, 53.08]] } }])
    expect(seamarksAt(fairway.map as never, 300, 200, 8)).toEqual([])
    const skipped = fakeMap(14, [{ properties: CARDINAL, geometry: point }])
    render(<SeamarkPick map={skipped.map as never} skip={() => true} />)
    act(() => skipped.click())
    expect(screen.queryByRole('group', { name: 'Seamark' })).toBeNull()
  })

  it('inside a large area is not on it: only its outline counts', () => {
    // the area's outline runs far from the click (the fake map projects every corner to the click: a degenerate ring)
    const area = { properties: { ...WATER_SKI, 'seamark:restricted_area:restriction': 'no_entry' }, geometry: { type: 'Polygon', coordinates: [[[5, 53], [5.1, 53], [5.1, 53.1], [5, 53]]] } }
    const near = fakeMap(14, [area])
    expect(seamarksAt(near.map as never, 300, 200, 8)).toHaveLength(1)
    const far = { ...fakeMap(14, [area]).map, project: ([lng]: [number, number]) => ({ x: lng * 1000, y: 0 }) }
    expect(seamarksAt(far as never, 300, 200, 8)).toEqual([])
  })

  it('a large area cut by the tiles: the cut is not its outline (the IJsselmeer is a nature reserve wall to wall)', () => {
    // tile 14/8433/5348 as Seamap sends it: the reserve is the tile's square, 64 units outside each edge
    const lon = (u: number) => ((8433 + u / 4096) / 2 ** 14) * 360 - 180
    const lat = (u: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (5348 + u / 4096)) / 2 ** 14))) * 180) / Math.PI
    const square = [[lon(-64), lat(-64)], [lon(4160), lat(-64)], [lon(4160), lat(4160)], [lon(-64), lat(4160)], [lon(-64), lat(-64)]]
    for (let i = 0; i < 4; i++) expect(isTileCut(square[i]!, square[i + 1]!)).toBe(true)
    const ijsselmeer = { properties: { osm_id: 1, name: 'IJsselmeer', type: 'restricted_area', category: 'nature_reserve', 'seamark:restricted_area:restriction': 'no_entry' }, geometry: { type: 'Polygon', coordinates: [square] } }
    expect(seamarksAt(fakeMap(14, [ijsselmeer]).map as never, 300, 200, 8)).toEqual([])
    // its real outline, slanting, still counts
    expect(isTileCut([5.3, 52.7], [5.31, 52.71])).toBe(false)
    const shore = { ...ijsselmeer, geometry: { type: 'Polygon', coordinates: [[[5.3, 52.7], [5.31, 52.71], [5.3, 52.72], [5.3, 52.7]]] } }
    expect(seamarksAt(fakeMap(14, [shore]).map as never, 300, 200, 8)).toHaveLength(1)
  })

  it('between zoom 9 and 12 the points the map draws and the badges, no lines or areas (0.23)', () => {
    const badge = { properties: { osm_id: 7989296449, type: 'bridge', name: 'Wilhelminabrug', badge: 'bridge', badge_key: 'bridge:7989296449' }, geometry: point, layer: { id: 'seamark-badges' } }
    const buoy = { properties: CARDINAL, geometry: point, layer: { id: 'buoys' } }
    const line = { properties: { osm_id: 5, type: 'recommended_track', name: 'Veer' }, geometry: { type: 'LineString', coordinates: [[5.33, 53.07], [5.34, 53.08]] }, layer: { id: 'buoys' } }
    const map = (zoom: number) => ({
      ...fakeMap(zoom, []).map,
      getStyle: () => ({ layers: [{ id: 'buoys', type: 'symbol', source: 'seamap', 'source-layer': 'seamark' }, { id: 'seamark-badges', type: 'symbol', source: 'seamark-badges' }] }),
      // MapLibre answers for the layers asked
      queryRenderedFeatures: (_box: unknown, opts: { layers: string[] }) => [badge, buoy, line].filter((f) => opts.layers.includes(f.layer.id)),
    })
    expect(seamarksAt(map(9.5) as never, 300, 200, 8).map((e) => e.title).sort()).toEqual(['SPUI-N', 'Wilhelminabrug'])
    expect(seamarksAt(map(12) as never, 300, 200, 8).map((e) => e.title).sort()).toEqual(['SPUI-N', 'Veer', 'Wilhelminabrug'])
    expect(seamarksAt(map(8.9) as never, 300, 200, 8)).toEqual([])
  })

  it('restricted areas only where entry is prohibited; nature reserves not (owner, 0.23)', () => {
    expect(clickable(WATER_SKI)).toBe(false)
    expect(clickable({ type: 'restricted_area', category: 'nature_reserve' })).toBe(false)
    expect(clickable({ type: 'restricted_area', category: 'nature_reserve', 'seamark:restricted_area:restriction': 'no_entry' })).toBe(true)
    expect(clickable({ type: 'restricted_area', 'seamark:restricted_area:restriction': 'no_anchoring;entry_prohibited' })).toBe(true)
    expect(clickable({ type: 'restricted_area', 'seamark:restricted_area:restriction': 'entry_restricted' })).toBe(false)
    expect(clickable(CARDINAL)).toBe(true)
    expect(clickable(MOORING)).toBe(false)
    expect(clickable({ type: 'ferry_route', name: 'Veer' })).toBe(false) // owner, 2026-12-19
    expect(clickable({ type: 'recommended_track' })).toBe(true)
    const reserve = fakeMap(14, [{ properties: { type: 'restricted_area', category: 'nature_reserve', name: 'Waddenzee' }, geometry: { type: 'Polygon', coordinates: [[[5.3, 52.7], [5.31, 52.71], [5.3, 52.72], [5.3, 52.7]]] } }])
    expect(seamarksAt(reserve.map as never, 300, 200, 8)).toEqual([])
    // Nautical's invisible layers: points from 9 as the chart draws them, lines and areas from 12
    const [points, lines] = seamarkHitLayers()
    expect(points!.minzoom).toBe(9)
    expect(lines!.minzoom).toBe(12)
    expect(JSON.stringify((points as { filter?: unknown }).filter)).toContain('cell_rank')
    expect(JSON.stringify((lines as { filter?: unknown }).filter)).toContain('no_entry')
  })

})


describe('seamark loading pill (0.23)', () => {
  function statusMap(zoom = 13) {
    const handlers = new Map<string, (e: unknown) => void>()
    let loaded = true
    const map = {
      getSource: (id: string) => (id === 'seamap' ? {} : undefined),
      isSourceLoaded: () => loaded,
      getZoom: () => zoom,
      on: (type: string, h: (e: unknown) => void) => handlers.set(type, h),
      off: (type: string) => handlers.delete(type),
    }
    const fire = (type: string, e: object) => act(() => handlers.get(type)?.(e))
    return { map, fire, setLoaded: (v: boolean) => (loaded = v) }
  }

  it('shows while the seamark tiles load, says when they failed, goes once a tile came', () => {
    vi.useFakeTimers()
    try {
      const fake = statusMap()
      render(<SeamarkStatus map={fake.map as never} />)
      fake.setLoaded(false)
      fake.fire('dataloading', { sourceId: 'seamap' })
      // a quick tile: no pill
      expect(screen.queryByRole('status')).toBeNull()
      act(() => void vi.advanceTimersByTime(LOADING_DELAY_MS))
      expect(screen.getByRole('status').textContent).toBe('Loading seamarks…')
      // other sources do not count
      fake.setLoaded(true)
      fake.fire('sourcedata', { sourceId: 'openmaptiles', tile: {} })
      expect(screen.getByRole('status')).toBeTruthy()
      fake.fire('sourcedata', { sourceId: 'seamap', tile: {} })
      expect(screen.queryByRole('status')).toBeNull()
      fake.fire('error', { sourceId: 'seamap', error: new Error('503') })
      expect(screen.getByRole('status').textContent).toBe('Seamarks could not be loaded')
      fake.fire('sourcedata', { sourceId: 'seamap', tile: {} })
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('nothing further out than seamarks are clickable', () => {
    const fake = statusMap(8)
    render(<SeamarkStatus map={fake.map as never} />)
    fake.fire('error', { sourceId: 'seamap', error: new Error('503') })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
