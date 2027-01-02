/** Small inline line icons (24×24, currentColor), so the app needs no icon font or extra requests. */
const PATHS = {
  dashboard: 'M12 3a9 9 0 1 0 9 9M12 12l5-5M12 7v1M7 12h1M16 12h1',
  tracks: 'M5 19c2-5 6-1 8-6s5-6 6-8M5 19a1.5 1.5 0 1 0 0 .01M19 5a1.5 1.5 0 1 0 0 .01',
  routes: 'M12 3v18M9 21h6M12 5h6l2.5 2.5L18 10h-6M12 11H6l-2.5 2.5L6 16h6',
  trips: 'M5 21V4M5 4h11l-2 4 2 4H5',
  stats: 'M4 20h16M7 20v-7M12 20V5M17 20v-10',
  // arrow up onto a base: data going in; `download` (exports) points down, `share` lifts out of an open box
  imports: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4.5-6 8-6s7 2 8 6',
  crew: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5M15.5 4.3a3.5 3.5 0 0 1 0 6.4M17.5 14.8c2.3.6 3.9 2.5 4.5 5.2',
  anchor: 'M12 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM12 8v13M8 11h8M4 14c0 4 3.6 7 8 7s8-3 8-7M4 14l-1.5 2M20 14l1.5 2',
  boat: 'M12 3v13M12 4l-6 11h6M13 6c4 3 5 6 5 9h-5M3 18c3 2.5 15 2.5 18 0',
  // a ship from the side: the others around the boat
  ship: 'M3 14h18l-2.5 6h-13zM6 14V9h9v5M9 9V5h3v4M15 11h3v3',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  thermometer: 'M10 14V5a2 2 0 1 1 4 0v9a4 4 0 1 1-4 0zM12 17v-6',
  wind: 'M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8',
  flow: 'M3 9.5h10V5l8 7-8 7v-4.5H3z',
  waves: 'M3 8c3 2 6-2 9 0s6-2 9 0M3 14c3 2 6-2 9 0s6-2 9 0',
  depth: 'M3 6c3 2 6-2 9 0s6-2 9 0M12 10v10M8 16l4 4 4-4',
  speed: 'M4 17a8 8 0 1 1 16 0M12 17l4-6M7 17h-1M18 17h-1',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z',
  heel: 'M12 3v14M5 20h14M12 4l-6 11h6M6 9l-2 2M20 7l-4 4',
  target: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M2 12h3M19 12h3',
  expand: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  check: 'M5 12l5 5 9-10',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5v14M16 5v14',
  replay: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4M10 9v6l5-3z',
  merge: 'M6 4v5a4 4 0 0 0 4 4h4a4 4 0 0 1 4 4v3M18 4v5a4 4 0 0 1-4 4M6 20v-3',
  chevron: 'M9 6l6 6-6 6',
  swap: 'M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4',
  back: 'M15 6l-6 6 6 6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  // from a place on: where one route ends, the next starts
  onward: 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.5 15.5 19 5M11 5h8v8',
  pencil: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  through: 'M2 12h5M17 12h5M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 12.5v-1',
  again: 'M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4l1.7-2M20 20v-5h-5',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  battery: 'M4 8h14v8H4zM18 11h2v2h-2M7 11v2M10 11v2M13 11v2',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  scissors: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.1 7.9 20 18M8.1 16.1 20 6',
  phone: 'M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM11 18h2',
  key: 'M7 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM10 12l9-9M15 7l3 3M17 5l2 2',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  caret: 'M7 10l5 5 5-5',
  plus: 'M12 5v14M5 12h14',
  share: 'M12 15V3M8 7l4-4 4 4M5 12v7h14v-7',
  file: 'M14 3H6v18h12V7l-4-4zM14 3v4h4',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.5',
  close: 'M6 6l12 12M18 6L6 18',
  warning: 'M12 4 2.5 20h19L12 4zM12 10v5M12 17.5v.5',
  fullscreen: 'M14 4h6v6M20 4l-6 6M10 20H4v-6M4 20l6-6',
  fullscreenExit: 'M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 21h4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  // bridges and locks along a route (0.22): a deck on an arch; a chamber between two gates, the water at two levels
  bridge: 'M2 8h20M4 8v11M20 8v11M4 15a8 6 0 0 1 16 0',
  // a bridge that opens: two piers, both leaves raised (a bascule bridge, open)
  bridgeOpening: 'M2 12h2M20 12h2M4 12v8M20 12v8M4 12l4-7.5M20 12l-4-7.5',
  // a circle with a bar: entry prohibited or restricted
  restricted: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M7 12h10',
  // a red and a green buoy: a fairway
  fairway: 'M3 20h18M5 20V9h5v11M13.5 20 17 9l3.5 11M7.5 9V5M17 9V5',
  // two ways side by side: the lanes of a traffic separation scheme
  lanes: 'M7 20V5M3.5 8.5 7 5l3.5 3.5M17 4v15M13.5 15.5 17 19l3.5-3.5',
  // an island: the line crosses land
  land: 'M2 19h20M4 19c1-4 3-6 5-6s3 1 4 3M11 13l4-7 5 13',
  // blocks of stone on the water
  breakwater: 'M2 20h20M4 16h5v-4H4zM10 16h5v-4h-5zM16 16h5v-4h-5zM7 12V8h5v4M13 12V8h5v4',
  // a rock breaking the water (a mapped rock, wreck or obstruction)
  rock: 'M5 16l4-8 4 2 3-4 4 10M2 20c3-1.5 5 1 7.5 0s5-1 7.5 0 3.5.5 5 0',
  lock: 'M3 5v14h18V5M9 5v14M15 5v14M3 10h6M9 13h6M15 16h6',
  // up and down: a bridge that must open (0.22, on the row's bridge icon)
  opens: 'M12 3v18M7 8l5-5 5 5M7 16l5 5 5-5',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 20, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      className="icon"
    >
      {title ? <title>{title}</title> : null}
      <path d={PATHS[name]} />
    </svg>
  )
}

/** The icon as a DOM element: for map markers, which MapLibre keeps outside React. */
/** An icon's path (24 × 24, stroked), for pictures drawn on the map (seamark badges). */
export const iconPath = (name: IconName): string => PATHS[name]

export function iconElement(name: IconName, size = 20): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon' })) {
    svg.setAttribute(k, String(v))
  }
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', PATHS[name])
  svg.append(path)
  return svg
}
